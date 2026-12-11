import { fileURLToPath } from "node:url";
import { buildApp } from "./app.js";

const port = Number(process.env.PORT ?? 3000);
// Your books are saved here (inside the project folder, ignored by git). Set DATA_FILE to move them.
const dataFile = process.env.DATA_FILE ?? fileURLToPath(new URL("../../../data/books.json", import.meta.url));
const app = buildApp({ dataFile });
console.log(`Books are saved to ${dataFile}`);
app.listen({ port, host: process.env.HOST ?? "127.0.0.1" }).then(
  (addr) => console.log(`cryptoledger API listening on ${addr}`),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
