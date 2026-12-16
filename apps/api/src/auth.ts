import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { BookStore } from "./store.js";

/**
 * Sign-in for the app. One account per copy of the app, created on first visit.
 * Passwords are never stored: only a salted scrypt hash, in a file next to the books.
 * Sessions live in memory, so restarting the app signs everyone out.
 */
interface UserRecord {
  name: string;
  salt: string;
  hash: string;
  createdAt: string;
}
const UserFile = z.object({
  version: z.literal(1),
  users: z.array(z.object({ name: z.string().min(1), salt: z.string().min(16), hash: z.string().min(64), createdAt: z.string() })),
});

const SESSION_MS = 12 * 60 * 60 * 1000;
const MAX_FAILS = 5;
const LOCK_MS = 30_000;
export const COOKIE = "cl_session";

const hashOf = (password: string, salt: string) => scryptSync(password, salt, 64).toString("hex");

export class Auth {
  private users: UserRecord[] = [];
  private sessions = new Map<string, { name: string; expires: number }>();
  private fails = 0;
  private lockedUntil = 0;

  constructor(readonly file?: string) {
    if (file && existsSync(file)) {
      const parsed = UserFile.safeParse(JSON.parse(readFileSync(file, "utf8")));
      if (!parsed.success) throw new Error(`The sign-in file ${file} is damaged. Move it away to create a new sign-in.`);
      this.users = parsed.data.users;
    }
  }

  get needsSetup() {
    return this.users.length === 0;
  }

  private save() {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, users: this.users }, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  setup(name: string, password: string) {
    if (!this.needsSetup) throw Object.assign(new Error("A sign-in already exists. Sign in with it."), { statusCode: 409 });
    const salt = randomBytes(16).toString("hex");
    this.users.push({ name, salt, hash: hashOf(password, salt), createdAt: new Date().toISOString() });
    this.save();
    return this.startSession(name);
  }

  signIn(name: string, password: string) {
    const now = Date.now();
    if (now < this.lockedUntil)
      throw Object.assign(new Error(`Too many wrong tries. Wait ${Math.ceil((this.lockedUntil - now) / 1000)} seconds and try again.`), { statusCode: 429 });
    const u = this.users.find((x) => x.name.toLowerCase() === name.toLowerCase());
    // Hash even for an unknown name, so the answer takes the same time either way.
    const got = Buffer.from(hashOf(password, u?.salt ?? "0".repeat(32)), "hex");
    const ok = !!u && timingSafeEqual(got, Buffer.from(u.hash, "hex"));
    if (!ok) {
      if (++this.fails >= MAX_FAILS) {
        this.fails = 0;
        this.lockedUntil = now + LOCK_MS;
      }
      throw Object.assign(new Error("That name and password don't match."), { statusCode: 401 });
    }
    this.fails = 0;
    return this.startSession(u.name);
  }

  changePassword(name: string, current: string, next: string) {
    const u = this.users.find((x) => x.name === name);
    if (!u || !timingSafeEqual(Buffer.from(hashOf(current, u.salt), "hex"), Buffer.from(u.hash, "hex")))
      throw Object.assign(new Error("The current password is wrong."), { statusCode: 401 });
    u.salt = randomBytes(16).toString("hex");
    u.hash = hashOf(next, u.salt);
    this.save();
    // Sign out every other session.
    for (const [t, s] of this.sessions) if (s.name === name) this.sessions.delete(t);
    return this.startSession(name);
  }

  private startSession(name: string) {
    const token = randomBytes(32).toString("base64url");
    this.sessions.set(token, { name, expires: Date.now() + SESSION_MS });
    return { token, name };
  }

  who(token: string | undefined): string | null {
    if (!token) return null;
    const s = this.sessions.get(token);
    if (!s) return null;
    if (s.expires < Date.now()) {
      this.sessions.delete(token);
      return null;
    }
    return s.name;
  }

  end(token: string | undefined) {
    if (token) this.sessions.delete(token);
  }
}

export function readCookie(req: FastifyRequest, name = COOKIE): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}
const setCookie = (reply: FastifyReply, token: string) =>
  reply.header("set-cookie", `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`);
const clearCookie = (reply: FastifyReply) => reply.header("set-cookie", `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);

const Name = z.string().trim().min(1, "Enter a name").max(40, "Use at most 40 characters");
const Password = z.string().min(8, "Use at least 8 characters for the password").max(200);

/** Paths anyone may open: the Home page (which holds the sign-in panel) and what it needs. */
const OPEN = new Set(["/", "/signin", "/signin.js", "/theme.css", "/health", "/api/auth/status", "/api/auth/setup", "/api/auth/signin"]);
const PAGES = new Set(["/app", "/classic", "/wallets"]);

export function registerAuth(app: FastifyInstance, auth: Auth, store: BookStore, signinJs: string) {
  app.addHook("onRequest", async (req, reply) => {
    const path = req.url.split("?")[0]!;
    if (OPEN.has(path)) return;
    const name = auth.who(readCookie(req));
    if (name) {
      store.actor = name;
      return;
    }
    if (req.method === "GET" && PAGES.has(path)) return reply.redirect("/#signin");
    return reply.status(401).send({ error: "Please sign in again", signIn: true });
  });

  // The sign-in form is a panel on the Home page; old links to /signin go there.
  app.get("/signin", async (_req, reply) => reply.redirect("/#signin"));
  app.get("/signin.js", async (_req, reply) => reply.type("text/javascript; charset=utf-8").send(signinJs));
  app.get("/api/auth/status", async (req) => ({ setup: auth.needsSetup, user: auth.who(readCookie(req)) }));

  app.post("/api/auth/setup", async (req, reply) => {
    const b = z.object({ name: Name, password: Password }).parse(req.body);
    const s = auth.setup(b.name, b.password);
    store.actor = s.name;
    store.audit("create", "sign-in", `Created the sign-in for ${s.name}`);
    store.save();
    setCookie(reply, s.token);
    return { user: s.name };
  });
  app.post("/api/auth/signin", async (req, reply) => {
    const b = z.object({ name: Name, password: z.string().max(200) }).parse(req.body);
    const s = auth.signIn(b.name, b.password);
    store.actor = s.name;
    store.audit("sign in", "sign-in", `${s.name} signed in`);
    store.save();
    setCookie(reply, s.token);
    return { user: s.name };
  });
  app.post("/api/auth/signout", async (req, reply) => {
    const token = readCookie(req);
    const name = auth.who(token);
    auth.end(token);
    if (name) {
      store.audit("sign out", "sign-in", `${name} signed out`);
      store.save();
    }
    clearCookie(reply);
    return { ok: true };
  });
  app.post("/api/auth/password", async (req, reply) => {
    const b = z.object({ current: z.string().max(200), next: Password }).parse(req.body);
    const name = auth.who(readCookie(req))!;
    const s = auth.changePassword(name, b.current, b.next);
    store.audit("update", "sign-in", `${name} changed their password`);
    store.save();
    setCookie(reply, s.token);
    return { ok: true };
  });
}
