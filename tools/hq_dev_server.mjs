// The HQ worker, run locally: Node's built-in SQLite stands in for D1, and node:http for
// Cloudflare. For tests and for trying the console against a real HQ before deploying.
//
//   node tools/hq_dev_server.mjs [port] [db-file]      (ADMIN_TOKEN from the environment)
//
// Prints "listening <port>" once ready.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const worker = (await import(pathToFileURL(path.join(root, "hq", "worker", "worker.js")).href)).default;

export function d1(file = ":memory:") {
  const db = new DatabaseSync(file);
  const dir = path.join(root, "hq", "worker", "migrations");
  for (const f of fs.readdirSync(dir).sort()) db.exec(fs.readFileSync(path.join(dir, f), "utf8"));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return { prepare: (sql) => stmt(sql), _db: db };
}

export function makeEnv(file) {
  return { DB: d1(file), ADMIN_TOKEN: process.env.ADMIN_TOKEN || "" };
}

export async function call(env, method, url, { headers = {}, body } = {}) {
  const req = new Request(url, { method, headers, body });
  return worker.fetch(req, env);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const port = parseInt(process.argv[2] || "8787", 10);
  const env = makeEnv(process.argv[3] || ":memory:");
  http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) headers[k] = Array.isArray(v) ? v.join(",") : v;
    const r = await call(env, req.method, "http://127.0.0.1:" + port + req.url,
                         { headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : body });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  }).listen(port, "127.0.0.1", () => console.log("listening " + port));
}
