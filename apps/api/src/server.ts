import { buildApp } from "./app.js";

const port = Number(process.env.PORT ?? 3000);
const app = buildApp();
app.listen({ port, host: process.env.HOST ?? "127.0.0.1" }).then(
  (addr) => console.log(`cryptoledger API listening on ${addr}`),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
