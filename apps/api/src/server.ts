import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "./app.js";

const port = Number(process.env.PORT ?? 3000);
// Your books are saved here (inside the project folder, ignored by git). Set DATA_FILE to move them.
const dataFile = process.env.DATA_FILE ?? fileURLToPath(new URL("../../../data/books.json", import.meta.url));
// The sign-in (name and a salted password hash) is kept next to the books.
const usersFile = process.env.USERS_FILE ?? join(dirname(dataFile), "users.json");
let app: ReturnType<typeof buildApp>;
try {
  app = buildApp({ dataFile, usersFile, keysFile: process.env.KEYS_FILE ?? join(dirname(dataFile), "keys.json") });
} catch (e) {
  // The books file failed its checks: stop rather than load part of it or overwrite it.
  console.error(`Could not start: ${(e as Error).message}\nNothing was changed. Books: ${dataFile}. Sign-in: ${usersFile}.\nIf a file is damaged, restore a backup or move it away, then start again.`);
  process.exit(1);
}
console.log(`Books are saved to ${dataFile}`);
app.listen({ port, host: process.env.HOST ?? "127.0.0.1" }).then(
  (addr) => console.log(`cryptoledger API listening on ${addr}`),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
