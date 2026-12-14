import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";

const setupApp = () => {
  const dir = mkdtempSync(join(tmpdir(), "cl-auth-"));
  const usersFile = join(dir, "users.json");
  return { app: buildApp({ dataFile: join(dir, "books.json"), usersFile }), usersFile, dir };
};
const cookieOf = (r: { headers: Record<string, unknown> }) => String(r.headers["set-cookie"]).split(";")[0]!;

describe("Sign-in", () => {
  it("asks for sign-in before any page or data, and creates the sign-in once", async () => {
    const { app, usersFile } = setupApp();
    // Pages redirect to the sign-in page; data answers 401.
    for (const url of ["/", "/app", "/classic"]) {
      const r = await app.inject({ url });
      expect(r.statusCode).toBe(302);
      expect(r.headers.location).toBe("/signin");
    }
    for (const [method, url] of [["GET", "/api/state"], ["GET", "/api/home"], ["POST", "/api/sample"], ["GET", "/reports/summary"], ["GET", "/app.js"]] as const)
      expect((await app.inject({ method, url })).statusCode).toBe(401);
    expect((await app.inject({ url: "/signin" })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/auth/status" })).json()).toEqual({ setup: true, user: null });

    expect((await app.inject({ method: "POST", url: "/api/auth/setup", payload: { name: "Ambreen", password: "short" } })).statusCode).toBe(400);
    const made = await app.inject({ method: "POST", url: "/api/auth/setup", payload: { name: "Ambreen", password: "correct horse" } });
    expect(made.statusCode).toBe(200);
    expect(String(made.headers["set-cookie"])).toMatch(/HttpOnly; SameSite=Strict/);
    const cookie = cookieOf(made);

    // The file holds a hash, never the password.
    const file = readFileSync(usersFile, "utf8");
    expect(file).not.toContain("correct horse");
    expect(JSON.parse(file).users[0].hash).toMatch(/^[0-9a-f]{128}$/);

    // A second sign-in can't be created.
    expect((await app.inject({ method: "POST", url: "/api/auth/setup", payload: { name: "Someone", password: "another one" } })).statusCode).toBe(409);

    // Signed in: pages and data open, and the audit trail names the person.
    expect((await app.inject({ url: "/", headers: { cookie } })).body).toContain("Crypto accounting");
    expect((await app.inject({ url: "/app", headers: { cookie } })).body).toContain("Digital Asset Subledger");
    await app.inject({ method: "POST", url: "/api/sample", headers: { cookie } });
    const audit = (await app.inject({ url: "/api/audit", headers: { cookie } })).json();
    expect(JSON.stringify(audit)).toContain("Ambreen");

    // Signing out ends the session.
    await app.inject({ method: "POST", url: "/api/auth/signout", headers: { cookie } });
    expect((await app.inject({ url: "/api/state", headers: { cookie } })).statusCode).toBe(401);
  });

  it("checks the password, locks after 5 wrong tries, and keeps the sign-in after a restart", async () => {
    const { app, dir, usersFile } = setupApp();
    await app.inject({ method: "POST", url: "/api/auth/setup", payload: { name: "Ambreen", password: "correct horse" } });
    const again = buildApp({ dataFile: join(dir, "books.json"), usersFile });
    expect((await again.inject({ url: "/api/auth/status" })).json()).toEqual({ setup: false, user: null });

    const wrong = await again.inject({ method: "POST", url: "/api/auth/signin", payload: { name: "Ambreen", password: "nope" } });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error).toBe("That name and password don't match.");
    // Names are matched without caring about capitals.
    const ok = await again.inject({ method: "POST", url: "/api/auth/signin", payload: { name: "ambreen", password: "correct horse" } });
    expect(ok.json()).toEqual({ user: "Ambreen" });

    for (let i = 0; i < 5; i++) await again.inject({ method: "POST", url: "/api/auth/signin", payload: { name: "Ambreen", password: "nope" } });
    const locked = await again.inject({ method: "POST", url: "/api/auth/signin", payload: { name: "Ambreen", password: "correct horse" } });
    expect(locked.statusCode).toBe(429);
  });

  it("changes the password and signs other sessions out", async () => {
    const { app } = setupApp();
    const a = cookieOf(await app.inject({ method: "POST", url: "/api/auth/setup", payload: { name: "Ambreen", password: "correct horse" } }));
    const b = cookieOf(await app.inject({ method: "POST", url: "/api/auth/signin", payload: { name: "Ambreen", password: "correct horse" } }));
    expect((await app.inject({ method: "POST", url: "/api/auth/password", headers: { cookie: a }, payload: { current: "wrong", next: "new password" } })).statusCode).toBe(401);
    const changed = await app.inject({ method: "POST", url: "/api/auth/password", headers: { cookie: a }, payload: { current: "correct horse", next: "new password" } });
    expect(changed.statusCode).toBe(200);
    expect((await app.inject({ url: "/api/state", headers: { cookie: b } })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/state", headers: { cookie: cookieOf(changed) } })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/auth/signin", payload: { name: "Ambreen", password: "new password" } })).statusCode).toBe(200);
  });
});

describe("Home page data", () => {
  it("shows the previous home page's figures from the saved books", async () => {
    const app = buildApp();
    expect((await app.inject({ url: "/api/home" })).json().counts.transactions).toBe(0);
    await app.inject({ method: "POST", url: "/api/sample" });
    const h = (await app.inject({ url: "/api/home" })).json();
    expect(h.counts).toMatchObject({ transactions: expect.any(Number), wallets: 2 });
    expect(h.counts.transactions).toBeGreaterThan(5);
    expect(Number(h.realized.total)).toBe(Number(h.realized.shortTerm.gain) + Number(h.realized.longTerm.gain));
    // Valued at the latest recorded price (2024-12-31), even though it is older than today.
    expect(h.holdings.find((x: { asset: string }) => x.asset === "BTC").marketValue).toBe("10220.7");
    const csv = await app.inject({ url: "/api/home/disposals.csv?to=2024-12-31" });
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.body.split("\n").length).toBeGreaterThan(1);
    expect((await app.inject({ url: "/api/home/nope.csv" })).statusCode).toBe(404);
  });
});
