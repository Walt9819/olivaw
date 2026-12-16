// Olivaw HQ - the other end of "Olivaw reports to HQ" and, later, of the support channel.
//
// Phase 0 is the foundation, and it is deliberately small:
//
//   * ENROLMENT. You make a one-time code for a customer (/admin/codes); they type it in
//     their console. Their Olivaw gets back an install id and a secret. Nothing else
//     about the customer ever travels from their machine - who they are is the
//     `customer` label YOU wrote on the code, and it lives only here.
//   * SIGNED REQUESTS. Every later call from an install carries an HMAC of the method,
//     the path, a timestamp and the body's hash. A copied request is stale in five
//     minutes; a forged one does not verify. (HMAC, not a key pair, because Olivaw is
//     standard-library Python on the customer's machine.)
//   * CONSENT ON RECORD. /v1/hello tells HQ which permissions the customer has turned on,
//     so HQ never has to guess - and never acts on more than that.
//   * LEAVING. /v1/leave revokes the install; with erase=true it also deletes everything
//     the install ever sent (the customer's right to cancellation under the LFPDPPP).
//
// The weekly report (/v1/reports) is accepted already so Phase 1 needs no server change.
// The support channel (a Durable Object per install, holding the socket Olivaw dials out
// to) is Phase 3 and is not here yet.
//
// Deploy (once):
//   cd hq/worker
//   npx wrangler d1 create olivaw-hq            -> put the id in wrangler.toml
//   npx wrangler d1 migrations apply olivaw-hq --remote
//   npx wrangler secret put ADMIN_TOKEN         -> a long random string; tools/hq_admin.py uses it
//   npx wrangler deploy

const MAX_BODY = 64 * 1024;          // a weekly report is a few KB; anything bigger is wrong
const SKEW_S = 300;                  // how old a signed request may be
const CODE_DAYS = 14;                // an enrolment code nobody used expires
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";   // no 0/O, 1/I: read aloud
const PERIOD_RE = /^\d{4}-W\d{2}$/;  // ISO week, "2026-W51"

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      const route = request.method + " " + url.pathname;
      switch (route) {
        case "GET /v1/ping":
          return json({ ok: true, service: "olivaw-hq", time: now() });
        case "POST /v1/enroll":
          return await enroll(request, env);
        case "POST /v1/hello":
          return await signed(request, env, url, hello);
        case "POST /v1/reports":
          return await signed(request, env, url, report);
        case "POST /v1/leave":
          return await signed(request, env, url, leave);
        case "POST /v1/recommendations/answer":
          return await signed(request, env, url, answerRec);
        case "POST /admin/codes":
          return await admin(request, env, makeCode);
        case "GET /admin/installs":
          return await admin(request, env, listInstalls);
        case "GET /admin/reports":
          return await admin(request, env, (r, e) => listReports(r, e, url));
        case "POST /admin/recommendations":
          return await admin(request, env, makeRec);
        case "GET /admin/recommendations":
          return await admin(request, env, (r, e) => listRecs(r, e, url));
        default:
          return json({ ok: false, error: "not_found" }, 404);
      }
    } catch (e) {
      // Never echo internals; the log line carries the route, not the body.
      console.log(JSON.stringify({ event: "error", route: url.pathname, message: String(e).slice(0, 200) }));
      return json({ ok: false, error: "internal" }, 500);
    }
  },
};

// ── enrolment ────────────────────────────────────────────────────────────────

async function enroll(request, env) {
  const body = await readJson(request);
  if (!body) return json({ ok: false, error: "bad_request" }, 400);
  const code = normCode(body.code);
  if (!code) return json({ ok: false, error: "bad_code" }, 400);
  const row = await env.DB.prepare(
    "SELECT code, customer, expires_at, used_at FROM codes WHERE code = ?").bind(code).first();
  if (!row || row.used_at || row.expires_at < now()) {
    return json({ ok: false, error: "bad_code" }, 403);
  }
  const id = "ins_" + hex(randomBytes(10));
  const secret = b64url(randomBytes(32));
  // Mark the code used FIRST and only if still unused: two machines racing one code
  // get one install between them.
  const used = await env.DB.prepare(
    "UPDATE codes SET used_at = ?, install_id = ? WHERE code = ? AND used_at IS NULL")
    .bind(now(), id, code).run();
  if (!used.meta || used.meta.changes !== 1) return json({ ok: false, error: "bad_code" }, 403);
  await env.DB.prepare(
    "INSERT INTO installs (id, customer, secret, created_at, last_seen, version, os) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, row.customer, secret, now(), now(), short(body.version, 32), short(body.os, 32))
    .run();
  log("enrolled", { install: id });
  return json({ ok: true, install_id: id, secret, hq: "Olivaw HQ" });
}

// ── signed calls from an install ─────────────────────────────────────────────

async function signed(request, env, url, handler) {
  const id = request.headers.get("X-Olivaw-Install") || "";
  const ts = parseInt(request.headers.get("X-Olivaw-Ts") || "0", 10);
  const sig = (request.headers.get("X-Olivaw-Sig") || "").toLowerCase();
  if (!/^ins_[0-9a-f]{20}$/.test(id) || !ts || !/^[0-9a-f]{64}$/.test(sig)) {
    return json({ ok: false, error: "unsigned" }, 401);
  }
  if (Math.abs(now() - ts) > SKEW_S) return json({ ok: false, error: "stale" }, 401);
  const raw = await readRaw(request);
  if (raw === null) return json({ ok: false, error: "too_large" }, 413);
  const inst = await env.DB.prepare(
    "SELECT id, secret, revoked_at FROM installs WHERE id = ?").bind(id).first();
  // Same answer for "no such install" and "wrong signature": a stranger learns nothing.
  if (!inst) return json({ ok: false, error: "unsigned" }, 401);
  const want = await sign(inst.secret, request.method, url.pathname, ts, raw);
  if (!(await sameText(want, sig))) return json({ ok: false, error: "unsigned" }, 401);
  if (inst.revoked_at) return json({ ok: false, error: "revoked" }, 403);
  let body;
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch (_) {
    return json({ ok: false, error: "bad_request" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ ok: false, error: "bad_request" }, 400);
  }
  return handler(env, id, body);
}

const CONSENT_KEYS = ["reports", "support_read", "support_fix"];

async function hello(env, id, body) {
  const c = body.consent && typeof body.consent === "object" ? body.consent : {};
  const consent = {};
  for (const k of CONSENT_KEYS) consent[k] = c[k] === true;
  consent.preapproved = Array.isArray(c.preapproved)
    ? c.preapproved.filter((x) => typeof x === "string" && /^[a-z_]{1,40}$/.test(x)).slice(0, 20)
    : [];
  await env.DB.prepare(
    "UPDATE installs SET last_seen = ?, version = ?, os = ?, consent = ? WHERE id = ?")
    .bind(now(), short(body.version, 32), short(body.os, 32), JSON.stringify(consent), id).run();
  // Recommendations waiting for this install ride back on the hello, once each.
  const recs = await env.DB.prepare(
    "SELECT id, created_at, title, body FROM recommendations " +
    "WHERE install_id = ? AND delivered_at IS NULL ORDER BY created_at LIMIT 20").bind(id).all();
  const list = recs.results || [];
  for (const r of list) {
    await env.DB.prepare("UPDATE recommendations SET delivered_at = ? WHERE id = ?")
      .bind(now(), r.id).run();
  }
  return json({ ok: true, time: now(), consent, recommendations: list });
}

const ANSWERS = ["interesa", "no", "hecha"];

async function answerRec(env, id, body) {
  const rid = String(body.id || "");
  const answer = String(body.answer || "");
  if (!/^rec_[0-9a-f]{16}$/.test(rid) || !ANSWERS.includes(answer)) {
    return json({ ok: false, error: "bad_request" }, 400);
  }
  const r = await env.DB.prepare(
    "UPDATE recommendations SET answer = ?, comment = ?, answered_at = ? " +
    "WHERE id = ? AND install_id = ?")
    .bind(answer, short(body.comment, 1000), now(), rid, id).run();
  if (!r.meta || r.meta.changes !== 1) return json({ ok: false, error: "not_found" }, 404);
  return json({ ok: true });
}

async function report(env, id, body) {
  const inst = await env.DB.prepare("SELECT consent FROM installs WHERE id = ?").bind(id).first();
  const consent = safeJson(inst && inst.consent) || {};
  // The machine is the one that holds the switch, but HQ refuses too: a report from an
  // install whose last word was "no reports" is dropped, not stored.
  if (!consent.reports) return json({ ok: false, error: "no_consent" }, 403);
  const period = String(body.period || "");
  if (!PERIOD_RE.test(period)) return json({ ok: false, error: "bad_period" }, 400);
  const data = body.report && typeof body.report === "object" ? body.report : null;
  if (!data) return json({ ok: false, error: "bad_request" }, 400);
  await env.DB.prepare(
    "INSERT INTO reports (install_id, period, received_at, body) VALUES (?, ?, ?, ?) " +
    "ON CONFLICT (install_id, period) DO UPDATE SET received_at = excluded.received_at, " +
    "body = excluded.body")
    .bind(id, period, now(), JSON.stringify(data)).run();
  await env.DB.prepare("UPDATE installs SET last_seen = ? WHERE id = ?").bind(now(), id).run();
  return json({ ok: true, period });
}

async function leave(env, id, body) {
  await env.DB.prepare("UPDATE installs SET revoked_at = ?, consent = NULL WHERE id = ?")
    .bind(now(), id).run();
  let erased = false;
  if (body.erase === true) {
    await env.DB.prepare("DELETE FROM reports WHERE install_id = ?").bind(id).run();
    await env.DB.prepare("DELETE FROM recommendations WHERE install_id = ?").bind(id).run();
    erased = true;
  }
  log("left", { install: id, erased });
  return json({ ok: true, erased });
}

// ── you, at HQ ───────────────────────────────────────────────────────────────

async function admin(request, env, handler) {
  const auth = request.headers.get("Authorization") || "";
  const tok = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!env.ADMIN_TOKEN || env.ADMIN_TOKEN.length < 24 || !(await sameText(tok, env.ADMIN_TOKEN))) {
    return json({ ok: false, error: "forbidden" }, 403);
  }
  return handler(request, env);
}

async function makeCode(request, env) {
  const body = (await readJson(request)) || {};
  const customer = short(body.customer, 120);
  if (!customer) return json({ ok: false, error: "customer_required" }, 400);
  const days = Math.min(Math.max(parseInt(body.days || CODE_DAYS, 10) || CODE_DAYS, 1), 90);
  let code = "";
  const bytes = randomBytes(10);
  for (const b of bytes) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
  code = code.slice(0, 5) + "-" + code.slice(5);
  await env.DB.prepare(
    "INSERT INTO codes (code, customer, note, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(code.replace("-", ""), customer, short(body.note, 500), now(), now() + days * 86400)
    .run();
  return json({ ok: true, code, customer, expires_in_days: days });
}

async function makeRec(request, env) {
  const body = (await readJson(request)) || {};
  const install = String(body.install || "");
  const title = short(body.title, 140);
  const text = short(body.body, 4000);
  if (!title || !text) return json({ ok: false, error: "title_and_body_required" }, 400);
  const inst = await env.DB.prepare("SELECT id, revoked_at FROM installs WHERE id = ?")
    .bind(install).first();
  if (!inst || inst.revoked_at) return json({ ok: false, error: "no_such_install" }, 404);
  const rid = "rec_" + hex(randomBytes(8));
  await env.DB.prepare(
    "INSERT INTO recommendations (id, install_id, created_at, title, body) VALUES (?, ?, ?, ?, ?)")
    .bind(rid, install, now(), title, text).run();
  return json({ ok: true, id: rid });
}

async function listRecs(request, env, url) {
  const id = url.searchParams.get("install") || "";
  const q = id
    ? env.DB.prepare("SELECT * FROM recommendations WHERE install_id = ? ORDER BY created_at DESC LIMIT 200").bind(id)
    : env.DB.prepare("SELECT * FROM recommendations ORDER BY created_at DESC LIMIT 200");
  return json({ ok: true, recommendations: (await q.all()).results || [] });
}

async function listInstalls(request, env) {
  const r = await env.DB.prepare(
    "SELECT id, customer, created_at, last_seen, version, os, consent, revoked_at " +
    "FROM installs ORDER BY created_at DESC LIMIT 500").all();
  const rows = (r.results || []).map((x) => ({ ...x, consent: safeJson(x.consent) }));
  return json({ ok: true, installs: rows });
}

async function listReports(request, env, url) {
  const id = url.searchParams.get("install") || "";
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "52", 10) || 52, 500);
  const q = id
    ? env.DB.prepare("SELECT install_id, period, received_at, body FROM reports " +
                     "WHERE install_id = ? ORDER BY period DESC LIMIT ?").bind(id, limit)
    : env.DB.prepare("SELECT install_id, period, received_at, body FROM reports " +
                     "ORDER BY received_at DESC LIMIT ?").bind(limit);
  const r = await q.all();
  const rows = (r.results || []).map((x) => ({ ...x, body: safeJson(x.body) }));
  return json({ ok: true, reports: rows });
}

// ── helpers ──────────────────────────────────────────────────────────────────

export async function sign(secret, method, path, ts, raw) {
  const enc = new TextEncoder();
  const bodyHash = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(raw || ""))));
  const key = await crypto.subtle.importKey("raw", enc.encode(secret),
                                            { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const msg = method + "\n" + path + "\n" + ts + "\n" + bodyHash;
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(msg))));
}

// Constant-time: compare digests of both, so length and content leak nothing.
async function sameText(a, b) {
  const enc = new TextEncoder();
  const da = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(String(a))));
  const db = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(String(b))));
  let diff = 0;
  for (let i = 0; i < da.length; i++) diff |= da[i] ^ db[i];
  return diff === 0;
}

async function readRaw(request) {
  const len = parseInt(request.headers.get("Content-Length") || "0", 10);
  if (len > MAX_BODY) return null;
  const text = await request.text();
  return new TextEncoder().encode(text).length > MAX_BODY ? null : text;
}

async function readJson(request) {
  const raw = await readRaw(request);
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch (_) {
    return null;
  }
}

function normCode(c) {
  const s = String(c || "").toUpperCase().replace(/[\s-]/g, "");
  return /^[A-HJ-NP-Z2-9]{10}$/.test(s) ? s : "";
}

function short(v, n) {
  return typeof v === "string" ? v.slice(0, n) : "";
}

function safeJson(s) {
  try {
    return s ? JSON.parse(s) : null;
  } catch (_) {
    return null;
  }
}

function randomBytes(n) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

function hex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function now() {
  return Math.floor(Date.now() / 1000);
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function log(event, fields) {
  console.log(JSON.stringify({ event, ...fields }));
}
