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
        case "GET /admin/support/approvals":
          return await admin(request, env, (r, e) => listFixEvents(r, e, url));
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
    erased = true;
  }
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
  return json({ ...st, calls: calls.results || [] });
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
  const t = await env.DB.prepare("SELECT id, install_id, subject FROM tickets WHERE id = ?")
    .bind(tid).first();
  if (!t) return json({ ok: false, error: "not_found" }, 404);
  let mid = null, pushed = false;
  if (text) {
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
  return json({ ok: true, message: mid, pushed, status });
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
