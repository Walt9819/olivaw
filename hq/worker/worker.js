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
        case "GET /v1/support/connect":
          return await supportConnect(request, env, url);
        case "POST /v1/support/tickets":
          return await signed(request, env, url, newTicket);
        case "POST /v1/support/tickets/reply":
          return await signed(request, env, url, customerReply);
        case "POST /v1/support/approvals":
          return await signed(request, env, url, fixEvent);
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
        case "POST /admin/support/call":
          return await admin(request, env, supportCall);
        case "GET /admin/support/status":
          return await admin(request, env, (r, e) => supportStatus(r, e, url));
        case "GET /admin/tickets":
          return await admin(request, env, (r, e) => listTickets(r, e, url));
        case "POST /admin/tickets/reply":
          return await admin(request, env, hqReply);
        case "POST /admin/tickets/typing":
          return await admin(request, env, hqTyping);
        case "GET /admin/support/approvals":
          return await admin(request, env, (r, e) => listFixEvents(r, e, url));
        case "POST /v1/support/telegram-link":
          return await signed(request, env, url, (e, id) => makeTgLink(e, id));
        case "POST /tg/webhook":
          return await tgWebhook(request, env);
        case "POST /admin/telegram/link":
          return await admin(request, env, async (r, e) => {
            const b = (await readJson(r)) || {};
            return makeTgLink(e, String(b.install || ""));
          });
        case "POST /admin/telegram/contact":
          return await admin(request, env, tgContact);
        case "POST /admin/telegram/setup":
          return await admin(request, env, (r, e) => tgSetup(e, url));
        case "GET /admin/export":
          return await admin(request, env, (r, e) => exportRows(r, e, url));
        case "GET /admin/telegram/status":
          return await admin(request, env, tgStatus);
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
  const v = await verify(request, env, url);
  if (v instanceof Response) return v;
  let body;
  try {
    body = v.raw ? JSON.parse(v.raw) : {};
  } catch (_) {
    return json({ ok: false, error: "bad_request" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ ok: false, error: "bad_request" }, 400);
  }
  return handler(env, v.id, body);
}

// The signature check, alone: { id, raw } for a request this install really sent, or the
// Response that refuses it.
async function verify(request, env, url) {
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
  return { id, raw };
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
  const msgs = await env.DB.prepare(
    "SELECT m.id, m.ticket_id, m.at, m.text, t.subject, t.status FROM ticket_messages m " +
    "JOIN tickets t ON t.id = m.ticket_id WHERE t.install_id = ? AND m.who = 'hq' " +
    "AND m.delivered_at IS NULL ORDER BY m.at LIMIT 50").bind(id).all();
  const tmsgs = msgs.results || [];
  for (const m of tmsgs) {
    await env.DB.prepare("UPDATE ticket_messages SET delivered_at = ? WHERE id = ?")
      .bind(now(), m.id).run();
  }
  return json({ ok: true, time: now(), consent, recommendations: list, ticket_messages: tmsgs });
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
    await env.DB.prepare(
      "DELETE FROM ticket_messages WHERE ticket_id IN (SELECT id FROM tickets WHERE install_id = ?)")
      .bind(id).run();
    await env.DB.prepare("DELETE FROM tickets WHERE install_id = ?").bind(id).run();
    await env.DB.prepare("DELETE FROM support_calls WHERE install_id = ?").bind(id).run();
    await env.DB.prepare("DELETE FROM fix_events WHERE install_id = ?").bind(id).run();
    await env.DB.prepare("INSERT INTO erasures (install_id, at) VALUES (?, ?)").bind(id, now()).run();
    erased = true;
  }
  // A revoked install is not served on Telegram either.
  await env.DB.prepare("DELETE FROM tg_links WHERE install_id = ?").bind(id).run();
  await env.DB.prepare("DELETE FROM tg_link_codes WHERE install_id = ?").bind(id).run();
  log("left", { install: id, erased });
  return json({ ok: true, erased });
}

// ── support (phase 3) ────────────────────────────────────────────────────────
//
// The line: the customer's Olivaw dials OUT to /v1/support/connect - signed like any other
// call, and only while its "Soporte: puede ver" switch is on - and a Durable Object per
// install holds that socket. HQ (you, or the support agent) sends a request through
// /admin/support/call; it is signed with THAT install's secret, so the install can tell a
// request from HQ from anything else, and the install checks the route against its own
// allow-list before doing anything. Every call is written down here and there.

const CALL_TIMEOUT_MS = 55000;          // a full diagnosis takes up to ~40 s on a busy machine
const ROUTE_RE = /^[a-z_]{1,40}$/;
const TICKET_STATES = ["abierto", "respondido", "necesita_persona", "cerrado"];

async function supportConnect(request, env, url) {
  if ((request.headers.get("Upgrade") || "").toLowerCase() !== "websocket") {
    return json({ ok: false, error: "expected_websocket" }, 426);
  }
  const v = await verify(request, env, url);
  if (v instanceof Response) return v;
  const inst = await env.DB.prepare("SELECT consent FROM installs WHERE id = ?").bind(v.id).first();
  const consent = safeJson(inst && inst.consent) || {};
  if (!consent.support_read) return json({ ok: false, error: "no_consent" }, 403);
  const stub = env.SUPPORT.get(env.SUPPORT.idFromName(v.id));
  return stub.fetch(new Request("https://support/connect", request));
}

async function supportCall(request, env) {
  const body = (await readJson(request)) || {};
  const install = String(body.install || "");
  const route = String(body.route || "");
  if (!ROUTE_RE.test(route)) return json({ ok: false, error: "bad_route" }, 400);
  const inst = await env.DB.prepare(
    "SELECT secret, consent, revoked_at FROM installs WHERE id = ?").bind(install).first();
  if (!inst || inst.revoked_at) return json({ ok: false, error: "no_such_install" }, 404);
  const consent = safeJson(inst.consent) || {};
  if (!consent.support_read) {
    return json({ ok: false, error: "no_consent" }, 403);
  }
  const args = body.args && typeof body.args === "object" && !Array.isArray(body.args) ? body.args : {};
  const id = "call_" + hex(randomBytes(8));
  const ts = now();
  const argsJson = JSON.stringify(args);
  const sig = await sign(inst.secret, "CALL", route, ts, id + "\n" + argsJson);
  // args travel as the exact text that was signed: two JSON encoders never agree on spacing.
  const frame = JSON.stringify({ type: "call", id, route, args_json: argsJson, ts, sig });
  const stub = env.SUPPORT.get(env.SUPPORT.idFromName(install));
  const r = await stub.fetch(new Request("https://support/call", {
    method: "POST", body: JSON.stringify({ id, frame }) }));
  const out = await r.json();
  await env.DB.prepare(
    "INSERT INTO support_calls (install_id, at, route, ok, error) VALUES (?, ?, ?, ?, ?)")
    .bind(install, now(), route, out.ok ? 1 : 0, out.ok ? null : short(String(out.error || ""), 200))
    .run();
  return json(out, r.status);
}

async function supportStatus(request, env, url) {
  const install = url.searchParams.get("install") || "";
  const stub = env.SUPPORT.get(env.SUPPORT.idFromName(install));
  const st = await (await stub.fetch(new Request("https://support/status"))).json();
  const calls = await env.DB.prepare(
    "SELECT at, route, ok, error FROM support_calls WHERE install_id = ? ORDER BY at DESC LIMIT 20")
    .bind(install).all();
  const tg = await env.DB.prepare("SELECT count(*) AS n FROM tg_links WHERE install_id = ?")
    .bind(install).first();
  return json({ ...st, calls: calls.results || [], telegram_linked: tg ? tg.n : 0 });
}

// ── the export, for your local mirror ────────────────────────────────────────
//
// tools/hq_store.py keeps a SQLite copy of HQ on your computer (the panel reads it). It asks
// each table for the rows that changed since its last look, in (change time, rowid) order,
// a page at a time - so a sync costs what changed, not the whole database. Never exported:
// install secrets and Telegram chat ids. Deletions travel as `erasures`.

const EXPORT = {
  codes: ["code, customer, note, created_at, expires_at, used_at, install_id",
          "MAX(created_at, COALESCE(used_at, 0))"],
  installs: ["id, customer, created_at, last_seen, version, os, consent, revoked_at, kind",
             "MAX(created_at, COALESCE(last_seen, 0), COALESCE(revoked_at, 0))"],
  reports: ["install_id, period, received_at, body", "received_at"],
  recommendations: ["id, install_id, created_at, title, body, delivered_at, answer, comment, answered_at",
                    "MAX(created_at, COALESCE(delivered_at, 0), COALESCE(answered_at, 0))"],
  tickets: ["id, install_id, created_at, updated_at, status, subject, channel", "updated_at"],
  ticket_messages: ["id, ticket_id, at, who, text, delivered_at", "MAX(at, COALESCE(delivered_at, 0))"],
  support_calls: ["install_id, at, route, ok, error", "at"],
  fix_events: ["install_id, at, ref, route, decision, ok, detail", "at"],
  erasures: ["install_id, at", "at"],
};

async function exportRows(request, env, url) {
  const table = url.searchParams.get("table") || "";
  const spec = EXPORT[table];
  if (!spec) return json({ ok: false, error: "unknown_table", tables: Object.keys(EXPORT) }, 400);
  const since = parseInt(url.searchParams.get("since") || "0", 10) || 0;
  const rid = parseInt(url.searchParams.get("rid") || "0", 10) || 0;
  const cap = table === "reports" ? 200 : 1000;
  const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || String(cap), 10) || cap, 1), cap);
  const [cols, chg] = spec;
  const r = await env.DB.prepare(
    `SELECT rowid AS _rid, ${chg} AS _chg, ${cols} FROM ${table} ` +
    `WHERE ${chg} > ?1 OR (${chg} = ?1 AND rowid > ?2) ORDER BY _chg, _rid LIMIT ?3`)
    .bind(since, rid, limit).all();
  const rows = r.results || [];
  const last = rows[rows.length - 1];
  return json({ ok: true, table, rows, more: rows.length === limit,
                next: last ? { since: last._chg, rid: last._rid } : { since, rid }, time: now() });
}

async function newTicket(env, id, body) {
  const text = short(body.text, 4000).trim();
  if (!text) return json({ ok: false, error: "empty" }, 400);
  const tid = "tk_" + hex(randomBytes(6));
  const subject = text.split("\n")[0].slice(0, 120);
  await env.DB.prepare(
    "INSERT INTO tickets (id, install_id, created_at, updated_at, status, subject) " +
    "VALUES (?, ?, ?, ?, 'abierto', ?)").bind(tid, id, now(), now(), subject).run();
  await env.DB.prepare(
    "INSERT INTO ticket_messages (id, ticket_id, at, who, text) VALUES (?, ?, ?, 'cliente', ?)")
    .bind("msg_" + hex(randomBytes(6)), tid, now(), text).run();
  log("ticket", { install: id });
  return json({ ok: true, ticket: tid });
}

async function customerReply(env, id, body) {
  const tid = String(body.ticket || "");
  const text = short(body.text, 4000).trim();
  if (!text) return json({ ok: false, error: "empty" }, 400);
  const t = await env.DB.prepare("SELECT id FROM tickets WHERE id = ? AND install_id = ?")
    .bind(tid, id).first();
  if (!t) return json({ ok: false, error: "not_found" }, 404);
  await env.DB.prepare(
    "INSERT INTO ticket_messages (id, ticket_id, at, who, text) VALUES (?, ?, ?, 'cliente', ?)")
    .bind("msg_" + hex(randomBytes(6)), tid, now(), text).run();
  await env.DB.prepare("UPDATE tickets SET status = 'abierto', updated_at = ? WHERE id = ?")
    .bind(now(), tid).run();
  return json({ ok: true });
}

async function listTickets(request, env, url) {
  const status = url.searchParams.get("status") || "";
  const tid = url.searchParams.get("ticket") || "";
  let q;
  if (tid) {
    q = env.DB.prepare("SELECT t.*, i.customer FROM tickets t JOIN installs i ON i.id = t.install_id " +
                       "WHERE t.id = ?").bind(tid);
  } else if (status) {
    q = env.DB.prepare("SELECT t.*, i.customer FROM tickets t JOIN installs i ON i.id = t.install_id " +
                       "WHERE t.status = ? ORDER BY t.updated_at LIMIT 200").bind(status);
  } else {
    q = env.DB.prepare("SELECT t.*, i.customer FROM tickets t JOIN installs i ON i.id = t.install_id " +
                       "ORDER BY t.updated_at DESC LIMIT 200");
  }
  const rows = (await q.all()).results || [];
  for (const t of rows) {
    t.messages = (await env.DB.prepare(
      "SELECT id, at, who, text, delivered_at FROM ticket_messages WHERE ticket_id = ? ORDER BY at")
      .bind(t.id).all()).results || [];
  }
  return json({ ok: true, tickets: rows });
}

async function hqReply(request, env) {
  const body = (await readJson(request)) || {};
  const tid = String(body.ticket || "");
  const text = short(body.text, 4000).trim();
  const status = TICKET_STATES.includes(body.status) ? body.status : "respondido";
  const t = await env.DB.prepare(
    "SELECT t.id, t.install_id, t.subject, t.channel, i.customer FROM tickets t " +
    "LEFT JOIN installs i ON i.id = t.install_id WHERE t.id = ?").bind(tid).first();
  if (!t) return json({ ok: false, error: "not_found" }, 404);
  const out = await deliverHq(env, t, text, status);
  let owner_notified = false;
  if (status === "necesita_persona") {
    owner_notified = await tellOwner(env,
      "🛟 Olivaw HQ: una consulta necesita persona.\n" + (t.customer || t.install_id) +
      " · " + t.channel + "\n«" + t.subject + "»" +
      (body.note ? "\nNota: " + short(body.note, 500) : "") +
      "\n\nResponde a este mensaje y tu respuesta le llega al cliente.", { ticket_id: tid });
  }
  return json({ ok: true, ...out, status, owner_notified });
}

// "Escribiendo…" in the customer's Telegram chat while the support agent works on an answer.
// Telegram shows it for about 5 seconds (or until the next message), so the agent calls
// this every few seconds for as long as it is thinking. Nothing to do for console tickets.
async function hqTyping(request, env) {
  const b = (await readJson(request)) || {};
  const t = await env.DB.prepare("SELECT install_id, channel FROM tickets WHERE id = ?")
    .bind(String(b.ticket || "")).first();
  if (!t) return json({ ok: false, error: "not_found" }, 404);
  if (t.channel !== "telegram") return json({ ok: true, sent: 0 });
  const chats = (await env.DB.prepare("SELECT chat_id FROM tg_links WHERE install_id = ?")
    .bind(t.install_id).all()).results || [];
  let sent = 0;
  for (const c of chats) {
    const v = await tg(env, "sendChatAction", { chat_id: c.chat_id, action: "typing" });
    if (v && v.ok) sent++;
  }
  return json({ ok: true, sent });
}

// An answer from HQ, into the thread and on to the customer the way they wrote in: the bot
// for a Telegram ticket, their console (the line now, or the next hello) for the rest.
async function deliverHq(env, t, text, status) {
  const tid = t.id;
  let mid = null, pushed = false;
  if (text && t.channel === "telegram") {
    mid = "msg_" + hex(randomBytes(6));
    await env.DB.prepare(
      "INSERT INTO ticket_messages (id, ticket_id, at, who, text) VALUES (?, ?, ?, 'hq', ?)")
      .bind(mid, tid, now(), text).run();
    const chats = (await env.DB.prepare("SELECT chat_id FROM tg_links WHERE install_id = ?")
      .bind(t.install_id).all()).results || [];
    for (const c of chats) {
      if (await tgSend(env, c.chat_id, text)) pushed = true;
    }
    // Marked delivered either way: a Telegram ticket never goes to the console's inbox.
    await env.DB.prepare("UPDATE ticket_messages SET delivered_at = ? WHERE id = ?")
      .bind(now(), mid).run();
  } else if (text) {
    mid = "msg_" + hex(randomBytes(6));
    await env.DB.prepare(
      "INSERT INTO ticket_messages (id, ticket_id, at, who, text) VALUES (?, ?, ?, 'hq', ?)")
      .bind(mid, tid, now(), text).run();
    // Right away if the line is up; the next hello carries it otherwise. Olivaw ignores a
    // message id it already has, so both arriving is harmless.
    try {
      const stub = env.SUPPORT.get(env.SUPPORT.idFromName(t.install_id));
      const frame = JSON.stringify({ type: "ticket_message", message: {
        id: mid, ticket_id: tid, at: now(), text, subject: t.subject, status } });
      const r = await (await stub.fetch(new Request("https://support/push", {
        method: "POST", body: JSON.stringify({ frame }) }))).json();
      pushed = !!r.delivered;
    } catch (_) {
      pushed = false;
    }
    if (pushed) {
      await env.DB.prepare("UPDATE ticket_messages SET delivered_at = ? WHERE id = ?")
        .bind(now(), mid).run();
    }
  }
  await env.DB.prepare("UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?")
    .bind(status, now(), tid).run();
  return { message: mid, pushed };
}

// ── the support bot on Telegram ──────────────────────────────────────────────
//
// @olivaw_support_bot talks to Telegram through a webhook here. Secrets (never in the
// repo): TG_BOT_TOKEN, TG_WEBHOOK_SECRET (Telegram sends it back on every update, so
// nobody else can post to /tg/webhook) and OWNER_CHAT_ID (you: escalations reach you
// there, and replying to one answers the customer).
//
// A customer links their chat with a one-time link from their console ("Hablar con soporte
// por Telegram") or one you make (hq_admin.py telegram-link). From then on what they write
// there is a ticket like any other, and the support agent's answer goes back to the chat.
// Someone with no linked install (a prospect) is passed on to you; you answer by replying.

const TG_LINK_MINUTES = 30;
const TG_THREAD_S = 3 * 86400;          // a message within 3 days continues the open ticket
const TG_RELAY_DAYS = 30;

async function makeTgLink(env, id) {
  const inst = await env.DB.prepare("SELECT id, revoked_at FROM installs WHERE id = ?")
    .bind(id).first();
  if (!inst || inst.revoked_at) return json({ ok: false, error: "not_found" }, 404);
  const code = b64url(randomBytes(18));
  await env.DB.prepare("DELETE FROM tg_link_codes WHERE expires_at < ?").bind(now()).run();
  await env.DB.prepare("INSERT INTO tg_link_codes (code, install_id, expires_at) VALUES (?, ?, ?)")
    .bind(code, id, now() + TG_LINK_MINUTES * 60).run();
  const bot = env.TG_BOT_USERNAME || "olivaw_support_bot";
  return json({ ok: true, link: "https://t.me/" + bot + "?start=" + code,
                expires_in_minutes: TG_LINK_MINUTES });
}

async function tg(env, method, payload) {
  if (!env.TG_BOT_TOKEN) return null;
  try {
    const r = await fetch("https://api.telegram.org/bot" + env.TG_BOT_TOKEN + "/" + method, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload || {}) });
    const v = await r.json();
    if (!v.ok) log("tg_error", { method, code: v.error_code || r.status });
    return v;
  } catch (e) {
    log("tg_error", { method, message: String(e).slice(0, 120) });
    return null;
  }
}

async function tgSend(env, chat, text) {
  const v = await tg(env, "sendMessage", { chat_id: chat, text: String(text).slice(0, 4000),
                                           disable_web_page_preview: true });
  return v && v.ok ? v.result : null;
}

async function tellOwner(env, text, relay) {
  if (!env.OWNER_CHAT_ID) return false;
  const sent = await tgSend(env, env.OWNER_CHAT_ID, text);
  if (!sent) return false;
  if (relay) {
    await env.DB.prepare("DELETE FROM tg_relay WHERE at < ?").bind(now() - TG_RELAY_DAYS * 86400).run();
    await env.DB.prepare(
      "INSERT OR REPLACE INTO tg_relay (msg_id, chat_id, ticket_id, at) VALUES (?, ?, ?, ?)")
      .bind(sent.message_id, relay.chat_id || null, relay.ticket_id || null, now()).run();
  }
  return true;
}

async function tgWebhook(request, env) {
  const given = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
  if (!env.TG_WEBHOOK_SECRET || !(await sameText(given, env.TG_WEBHOOK_SECRET))) {
    return json({ ok: false, error: "forbidden" }, 403);
  }
  const upd = await readJson(request);
  // Always 200 to Telegram once it is really Telegram: a failure here must not make it
  // re-deliver the same message over and over.
  try {
    if (upd && upd.message) await tgMessage(env, upd.message);
  } catch (e) {
    log("tg_error", { where: "webhook", message: String(e).slice(0, 200) });
  }
  return json({ ok: true });
}

const TG = {
  linked: "Listo: este chat quedó conectado con tu Olivaw. Escríbeme aquí cuando necesites " +
    "ayuda y lo reviso con tu instalación.",
  badLink: "Ese enlace ya no vale (dura " + TG_LINK_MINUTES + " minutos y se usa una vez). " +
    "Pide uno nuevo con el botón «Soporte por Telegram» de Olivaw.",
  hello: "Hola, soy el soporte de Olivaw. Escríbeme tu pregunta y te contesto por aquí.",
  helloLinked: "Hola de nuevo. Este chat está conectado con tu Olivaw: escríbeme qué necesitas.",
  notText: "Por ahora solo leo mensajes de texto. Escríbeme lo que necesitas.",
  received: "Recibido. Lo reviso y te contesto aquí en unos minutos.",
  unlinked: "Gracias, te respondemos por aquí pronto. Si ya tienes Olivaw, conecta este chat " +
    "con el botón «Soporte por Telegram» de Olivaw, así podemos revisar tu instalación.",
  unlinkedDone: "Listo, este chat ya no está conectado con tu Olivaw.",
};

async function tgMessage(env, msg) {
  if (!msg.chat || msg.chat.type !== "private") return;
  const chat = String(msg.chat.id);
  const text = typeof msg.text === "string" ? msg.text.trim() : "";
  const isOwner = env.OWNER_CHAT_ID && chat === String(env.OWNER_CHAT_ID);

  // You, replying to something the bot passed on.
  if (isOwner && msg.reply_to_message && text) {
    const rel = await env.DB.prepare("SELECT chat_id, ticket_id FROM tg_relay WHERE msg_id = ?")
      .bind(msg.reply_to_message.message_id).first();
    if (rel && rel.ticket_id) {
      const t = await env.DB.prepare(
        "SELECT id, install_id, subject, channel FROM tickets WHERE id = ?").bind(rel.ticket_id).first();
      if (t) {
        const out = await deliverHq(env, t, text, "respondido");
        await tgSend(env, chat, out.pushed ? "Enviado al cliente." :
          "Guardado en la consulta; le llega con su próxima conexión.");
        return;
      }
    } else if (rel && rel.chat_id) {
      await tgSend(env, chat, (await tgSend(env, rel.chat_id, text)) ? "Enviado." : "No se pudo enviar.");
      return;
    }
  }

  const link = await env.DB.prepare(
    "SELECT l.install_id FROM tg_links l JOIN installs i ON i.id = l.install_id " +
    "WHERE l.chat_id = ? AND i.revoked_at IS NULL").bind(chat).first();

  if (text.startsWith("/start")) {
    const code = text.split(/\s+/)[1] || "";
    if (!code) return void (await tgSend(env, chat, link ? TG.helloLinked : TG.hello));
    const c = await env.DB.prepare("SELECT install_id, expires_at FROM tg_link_codes WHERE code = ?")
      .bind(code.slice(0, 64)).first();
    if (!c || c.expires_at < now()) return void (await tgSend(env, chat, TG.badLink));
    await env.DB.prepare("DELETE FROM tg_link_codes WHERE code = ?").bind(code).run();
    await env.DB.prepare(
      "INSERT OR REPLACE INTO tg_links (chat_id, install_id, linked_at) VALUES (?, ?, ?)")
      .bind(chat, c.install_id, now()).run();
    log("tg_linked", { install: c.install_id });
    return void (await tgSend(env, chat, TG.linked));
  }
  if (text === "/desconectar") {
    await env.DB.prepare("DELETE FROM tg_links WHERE chat_id = ?").bind(chat).run();
    return void (await tgSend(env, chat, TG.unlinkedDone));
  }
  if (!text) return void (await tgSend(env, chat, TG.notText));
  const body = text.slice(0, 4000);

  if (!link) {
    const name = [msg.from && msg.from.first_name, msg.from && msg.from.username && "@" + msg.from.username]
      .filter(Boolean).join(" ");
    await tellOwner(env, "📩 Soporte, alguien sin Olivaw conectado" + (name ? " (" + name + ")" : "") +
      ":\n«" + body + "»\n\nResponde a este mensaje para contestarle.", { chat_id: chat });
    return void (await tgSend(env, chat, TG.unlinked));
  }

  const open = await env.DB.prepare(
    "SELECT id FROM tickets WHERE install_id = ? AND channel = 'telegram' AND status != 'cerrado' " +
    "AND updated_at > ? ORDER BY updated_at DESC LIMIT 1").bind(link.install_id, now() - TG_THREAD_S).first();
  if (open) {
    await env.DB.prepare(
      "INSERT INTO ticket_messages (id, ticket_id, at, who, text) VALUES (?, ?, ?, 'cliente', ?)")
      .bind("msg_" + hex(randomBytes(6)), open.id, now(), body).run();
    await env.DB.prepare("UPDATE tickets SET status = 'abierto', updated_at = ? WHERE id = ?")
      .bind(now(), open.id).run();
    // No "received" for a follow-up, but a moment of "escribiendo…" says it was read.
    await tg(env, "sendChatAction", { chat_id: chat, action: "typing" });
    return;
  }
  const tid = "tk_" + hex(randomBytes(6));
  await env.DB.prepare(
    "INSERT INTO tickets (id, install_id, created_at, updated_at, status, subject, channel) " +
    "VALUES (?, ?, ?, ?, 'abierto', ?, 'telegram')")
    .bind(tid, link.install_id, now(), now(), body.split("\n")[0].slice(0, 120)).run();
  await env.DB.prepare(
    "INSERT INTO ticket_messages (id, ticket_id, at, who, text) VALUES (?, ?, ?, 'cliente', ?)")
    .bind("msg_" + hex(randomBytes(6)), tid, now(), body).run();
  log("ticket", { install: link.install_id, channel: "telegram" });
  await tgSend(env, chat, TG.received);
}

async function tgSetup(env, url) {
  if (!env.TG_BOT_TOKEN || !env.TG_WEBHOOK_SECRET) {
    return json({ ok: false, error: "missing_secrets" }, 400);
  }
  const hook = await tg(env, "setWebhook", {
    url: url.origin + "/tg/webhook", secret_token: env.TG_WEBHOOK_SECRET,
    allowed_updates: ["message"], drop_pending_updates: false });
  await tg(env, "setMyCommands", { commands: [
    { command: "start", description: "Empezar" },
    { command: "desconectar", description: "Desconectar este chat de tu Olivaw" }] });
  await tg(env, "setMyDescription", { description:
    "Soporte de Olivaw: tu asistente de IA. Escríbenos tu duda y te ayudamos." });
  const me = await tg(env, "getMe", {});
  return json({ ok: !!(hook && hook.ok), webhook: !!(hook && hook.ok),
                bot: me && me.ok ? me.result.username : null, owner: !!env.OWNER_CHAT_ID });
}

// Someone on the Olivaw team who wrote to the bot before having an Olivaw connected: their
// chat becomes an install of kind 'equipo', so what they write is a ticket the support agent
// answers as to a colleague. {chat_id, name, hello?, check?}. With check, it only says who
// that chat is (Telegram's getChat), to be sure before saving anything.
async function tgContact(request, env) {
  const b = (await readJson(request)) || {};
  const chat = String(b.chat_id || "").trim();
  if (!/^-?\d{3,20}$/.test(chat)) return json({ ok: false, error: "bad_chat" }, 400);
  const info = await tg(env, "getChat", { chat_id: chat });
  if (!info || !info.ok) return json({ ok: false, error: "unknown_chat" }, 404);
  const who = { first_name: info.result.first_name || "", last_name: info.result.last_name || "",
                username: info.result.username || "" };
  if (b.check) return json({ ok: true, chat: who });
  const name = String(b.name || "").trim().slice(0, 80);
  if (!name) return json({ ok: false, error: "bad_name" }, 400);
  const linked = await env.DB.prepare(
    "SELECT i.id, i.kind FROM tg_links l JOIN installs i ON i.id = l.install_id " +
    "WHERE l.chat_id = ? AND i.revoked_at IS NULL").bind(chat).first();
  let id;
  if (linked && linked.kind !== "equipo") {
    return json({ ok: false, error: "already_customer", install: linked.id }, 409);
  } else if (linked) {
    id = linked.id;
    await env.DB.prepare("UPDATE installs SET customer = ? WHERE id = ?").bind(name, id).run();
  } else {
    id = "ins_" + hex(randomBytes(10));
    await env.DB.prepare(
      "INSERT INTO installs (id, customer, secret, created_at, consent, kind) " +
      "VALUES (?, ?, ?, ?, ?, 'equipo')")
      .bind(id, name, b64url(randomBytes(32)), now(),
            JSON.stringify({ reports: false, support_read: false, support_fix: false, preapproved: [] }))
      .run();
    await env.DB.prepare(
      "INSERT OR REPLACE INTO tg_links (chat_id, install_id, linked_at) VALUES (?, ?, ?)")
      .bind(chat, id, now()).run();
  }
  log("tg_team", { install: id });
  let sent = false;
  if (b.hello) sent = !!(await tgSend(env, chat, String(b.hello).slice(0, 4000)));
  return json({ ok: true, install: id, chat: who, hello_sent: sent });
}

async function tgStatus(request, env) {
  const info = await tg(env, "getWebhookInfo", {});
  const r = info && info.ok ? info.result : {};
  const links = await env.DB.prepare("SELECT count(*) AS n FROM tg_links").first();
  return json({ ok: !!(info && info.ok), webhook_set: !!r.url, pending: r.pending_update_count || 0,
                last_error: r.last_error_message || null, linked_chats: links ? links.n : 0,
                owner: !!env.OWNER_CHAT_ID });
}

const DECISIONS = ["aprobada", "rechazada", "deshecha"];

async function fixEvent(env, id, body) {
  const ref = String(body.id || "");
  const route = String(body.route || "");
  const decision = String(body.decision || "");
  if (!/^(ap|ch)_\d{10,16}$/.test(ref) || !ROUTE_RE.test(route) || !DECISIONS.includes(decision)) {
    return json({ ok: false, error: "bad_request" }, 400);
  }
  await env.DB.prepare(
    "INSERT INTO fix_events (install_id, at, ref, route, decision, ok, detail) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, now(), ref, route, decision, body.ok === true ? 1 : 0, short(body.detail, 300)).run();
  return json({ ok: true });
}

async function listFixEvents(request, env, url) {
  const install = url.searchParams.get("install") || "";
  const r = await env.DB.prepare(
    "SELECT at, ref, route, decision, ok, detail FROM fix_events WHERE install_id = ? " +
    "ORDER BY at DESC LIMIT 50").bind(install).all();
  return json({ ok: true, events: r.results || [] });
}

// One per install. Holds the socket the customer's Olivaw dialled out to - hibernating
// while nothing happens - and pairs each request with its answer.
export class SupportLine {
  constructor(state) {
    this.state = state;
    this.pending = new Map();
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/connect") {
      for (const ws of this.state.getWebSockets("olivaw")) {
        try { ws.close(1012, "replaced"); } catch (_) { /* gone */ }
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.state.acceptWebSocket(server, ["olivaw"]);
      await this.state.storage.put("since", now());
      return new Response(null, { status: 101, webSocket: client });
    }
    const ws = this.state.getWebSockets("olivaw")[0];
    if (url.pathname === "/status") {
      return json({ ok: true, connected: !!ws, since: ws ? await this.state.storage.get("since") : null });
    }
    if (url.pathname === "/push") {
      const { frame } = await request.json();
      if (!ws) return json({ ok: true, delivered: false });
      try {
        ws.send(frame);
        return json({ ok: true, delivered: true });
      } catch (_) {
        return json({ ok: true, delivered: false });
      }
    }
    if (url.pathname === "/call") {
      const { id, frame } = await request.json();
      if (!ws) return json({ ok: false, error: "not_connected" }, 409);
      const reply = await new Promise((resolve) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          resolve({ ok: false, error: "timeout" });
        }, CALL_TIMEOUT_MS);
        this.pending.set(id, (v) => { clearTimeout(timer); resolve(v); });
        try {
          ws.send(frame);
        } catch (_) {
          clearTimeout(timer);
          this.pending.delete(id);
          resolve({ ok: false, error: "send_failed" });
        }
      });
      return json(reply, reply.error === "timeout" ? 504 : 200);
    }
    return json({ ok: false, error: "not_found" }, 404);
  }

  webSocketMessage(ws, message) {
    let m;
    try {
      m = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message));
    } catch (_) {
      return;
    }
    if (m && m.type === "reply" && this.pending.has(m.id)) {
      const done = this.pending.get(m.id);
      this.pending.delete(m.id);
      done({ ok: m.ok === true, data: m.data, error: m.error });
    }
  }

  webSocketClose() {}

  webSocketError(ws) {
    try { ws.close(1011, "error"); } catch (_) { /* gone */ }
  }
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
    "SELECT id, customer, created_at, last_seen, version, os, consent, revoked_at, kind " +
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
