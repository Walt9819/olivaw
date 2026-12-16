// The HQ worker's rules, against a real SQLite. node tools/test_hq_worker.mjs
process.env.ADMIN_TOKEN = "admin-token-for-tests-0123456789";
const { makeEnv, call } = await import("./hq_dev_server.mjs");
const { sign, SupportLine } = await import("../hq/worker/worker.js");

let passed = 0, failed = 0;
function check(name, ok, info) {
  if (ok) passed++;
  else { failed++; console.log("FAIL", name, info === undefined ? "" : JSON.stringify(info)); }
}
const B = "https://hq.test";
const ADM = { Authorization: "Bearer " + process.env.ADMIN_TOKEN, "Content-Type": "application/json" };
const env = makeEnv();
const j = async (r) => ({ status: r.status, ...(await r.json()) });

async function signedCall(id, secret, path, body, { ts, tamper } = {}) {
  const raw = JSON.stringify(body);
  ts = ts || Math.floor(Date.now() / 1000);
  const sig = await sign(secret, "POST", path, ts, raw);
  return j(await call(env, "POST", B + path, {
    headers: { "Content-Type": "application/json", "X-Olivaw-Install": id, "X-Olivaw-Ts": String(ts),
               "X-Olivaw-Sig": sig },
    body: tamper ? raw.replace("}", ',"x":1}') : raw }));
}

// admin
let r = await j(await call(env, "POST", B + "/admin/codes", { headers: { Authorization: "Bearer nope" }, body: "{}" }));
check("admin needs the token", r.status === 403);
r = await j(await call(env, "POST", B + "/admin/codes", { headers: ADM, body: JSON.stringify({ customer: "Clínica Ruiz" }) }));
check("a code is made for a customer", r.ok && /^[A-Z2-9]{5}-[A-Z2-9]{5}$/.test(r.code), r);
const code = r.code;
const env2 = makeEnv(); env2.ADMIN_TOKEN = "short";
r = await j(await call(env2, "POST", B + "/admin/codes", { headers: { Authorization: "Bearer short" }, body: "{}" }));
check("a short admin token is never accepted", r.status === 403);

// enrol
r = await j(await call(env, "POST", B + "/v1/enroll", { body: JSON.stringify({ code: "AAAAA-BBBBB" }) }));
check("an unknown code is refused", r.status === 403 && !r.install_id);
r = await j(await call(env, "POST", B + "/v1/enroll", { body: JSON.stringify({ code: code.toLowerCase().replace("-", " "), version: "1.0.99", os: "win" }) }));
check("the code enrols, typed loosely", r.ok && /^ins_[0-9a-f]{20}$/.test(r.install_id) && r.secret.length >= 40, r);
const { install_id: id, secret } = r;
r = await j(await call(env, "POST", B + "/v1/enroll", { body: JSON.stringify({ code }) }));
check("and only once", r.status === 403);
const row = env.DB._db.prepare("SELECT customer FROM installs WHERE id = ?").get(id);
check("HQ knows whose install it is, from the code", row.customer === "Clínica Ruiz");

// signatures
r = await signedCall(id, secret, "/v1/hello", { version: "1.0.99", consent: { reports: true, support_read: true, preapproved: ["reconnect_channel", "Bad Value!"] } });
check("a signed hello is accepted", r.ok, r);
check("consent is recorded, cleaned", r.consent.reports && r.consent.support_read && !r.consent.support_fix
      && r.consent.preapproved.length === 1, r.consent);
r = await signedCall(id, "wrong-secret", "/v1/hello", {});
check("a wrong secret is refused", r.status === 401);
r = await signedCall(id, secret, "/v1/hello", {}, { tamper: true });
check("a changed body is refused", r.status === 401);
r = await signedCall(id, secret, "/v1/hello", {}, { ts: Math.floor(Date.now() / 1000) - 900 });
check("an old request is refused", r.status === 401 && r.error === "stale");
r = await signedCall("ins_" + "0".repeat(20), secret, "/v1/hello", {});
check("an unknown install looks the same as a bad signature", r.status === 401 && r.error === "unsigned");
r = await j(await call(env, "POST", B + "/v1/hello", { body: "{}" }));
check("an unsigned call is refused", r.status === 401);
r = await j(await call(env, "POST", B + "/v1/hello", { headers: { "Content-Length": "100000" }, body: "x".repeat(100000) }));
check("a huge body is refused before reading it as JSON", r.status === 401 || r.status === 413);

// reports
r = await signedCall(id, secret, "/v1/reports", { period: "2026-W51", report: { mensajes: 10 } });
check("a report is stored", r.ok, r);
r = await signedCall(id, secret, "/v1/reports", { period: "2026-W51", report: { mensajes: 12 } });
check("re-sending a week replaces it", r.ok);
r = await j(await call(env, "GET", B + "/admin/reports?install=" + id, { headers: ADM }));
check("one row for the week, the latest", r.reports.length === 1 && r.reports[0].body.mensajes === 12, r);
r = await signedCall(id, secret, "/v1/reports", { period: "last week", report: {} });
check("a malformed period is refused", r.status === 400);
await signedCall(id, secret, "/v1/hello", { consent: { reports: false } });
r = await signedCall(id, secret, "/v1/reports", { period: "2026-W52", report: { a: 1 } });
check("HQ refuses a report once consent is withdrawn", r.status === 403 && r.error === "no_consent");

r = await j(await call(env, "GET", B + "/admin/installs", { headers: ADM }));
check("installs are listed without their secrets", r.installs.length === 1 && !("secret" in r.installs[0]));

// recommendations
r = await j(await call(env, "POST", B + "/admin/recommendations", { headers: ADM, body: JSON.stringify({ install: id, title: "Automatiza tu reporte", body: "Una rutina semanal…" }) }));
check("a recommendation is written for an install", r.ok && /^rec_[0-9a-f]{16}$/.test(r.id), r);
const rid = r.id;
r = await j(await call(env, "POST", B + "/admin/recommendations", { headers: ADM, body: JSON.stringify({ install: "ins_nope", title: "x", body: "y" }) }));
check("not for an install that does not exist", r.status === 404);
r = await signedCall(id, secret, "/v1/hello", {});
check("it rides back on the next hello", r.recommendations.length === 1 && r.recommendations[0].title === "Automatiza tu reporte", r);
r = await signedCall(id, secret, "/v1/hello", {});
check("once", r.recommendations.length === 0);
r = await signedCall(id, secret, "/v1/recommendations/answer", { id: rid, answer: "interesa", comment: "sí" });
check("the customer's answer is recorded", r.ok, r);
r = await signedCall(id, secret, "/v1/recommendations/answer", { id: rid, answer: "tal vez" });
check("only known answers", r.status === 400);
r = await j(await call(env, "GET", B + "/admin/recommendations?install=" + id, { headers: ADM }));
check("HQ sees the answer", r.recommendations[0].answer === "interesa" && r.recommendations[0].delivered_at, r);

// support line (phase 3): a stand-in for the customer's Olivaw on the other end
const lines = new Map();
let olivawAnswers = true;
const seenFrames = [];
function fakeState(installSecret) {
  const st = { sockets: [], store: new Map() };
  st.getWebSockets = () => st.sockets;
  st.acceptWebSocket = (ws) => st.sockets.push(ws);
  st.storage = { get: async (k) => st.store.get(k), put: async (k, v) => st.store.set(k, v) };
  return st;
}
env.SUPPORT = {
  idFromName: (n) => n,
  get: (n) => {
    if (!lines.has(n)) lines.set(n, new SupportLine(fakeState()));
    const line = lines.get(n);
    return { fetch: (req) => line.fetch(req) };
  },
};
function attach(installId, secretForCheck) {
  const line = (env.SUPPORT.get(installId), lines.get(installId));
  const ws = {
    send: (frame) => {
      const m = JSON.parse(frame);
      seenFrames.push(m);
      if (m.type !== "call" || !olivawAnswers) return;
      // What Olivaw does: check the signature with its own secret before anything else.
      sign(secretForCheck, "CALL", m.route, m.ts, m.id + "\n" + m.args_json).then((want) => {
        const ok = want === m.sig;
        line.webSocketMessage(ws, JSON.stringify({ type: "reply", id: m.id, ok,
          data: ok ? { route: m.route, args: JSON.parse(m.args_json) } : undefined, error: ok ? undefined : "bad_signature" }));
      });
    },
    close: () => {},
  };
  line.state.sockets = [ws];
  line.state.getWebSockets = () => line.state.sockets;
  return line;
}
r = await j(await call(env, "POST", B + "/admin/support/call", { headers: ADM, body: JSON.stringify({ install: id, route: "estado" }) }));
check("no support calls without the customer's switch", r.status === 403 && r.error === "no_consent", r);
await signedCall(id, secret, "/v1/hello", { consent: { reports: false, support_read: true } });
r = await j(await call(env, "POST", B + "/admin/support/call", { headers: ADM, body: JSON.stringify({ install: id, route: "estado" }) }));
check("switch on but Olivaw not connected: said plainly", r.status === 409 && r.error === "not_connected", r);
attach(id, secret);
r = await j(await call(env, "POST", B + "/admin/support/call", { headers: ADM, body: JSON.stringify({ install: id, route: "estado", args: { agente: "x" } }) }));
check("a call reaches Olivaw and the answer comes back", r.ok && r.data.route === "estado" && r.data.args.agente === "x", r);
check("signed with that install's own secret", seenFrames.at(-1).sig && seenFrames.at(-1).type === "call");
r = await j(await call(env, "POST", B + "/admin/support/call", { headers: ADM, body: JSON.stringify({ install: id, route: "rm -rf" }) }));
check("a malformed route never leaves HQ", r.status === 400);
r = await j(await call(env, "POST", B + "/admin/support/call", { headers: { Authorization: "Bearer nope" }, body: JSON.stringify({ install: id, route: "estado" }) }));
check("support calls need the admin token", r.status === 403);
r = await j(await call(env, "GET", B + "/admin/support/status?install=" + id, { headers: ADM }));
check("status: connected, with the audit of calls", r.connected && r.calls.length === 2 && r.calls.some((c) => c.ok === 1), r);
r = await j(await call(env, "GET", B + "/v1/support/connect", {}));
check("connecting needs a websocket upgrade", r.status === 426);
r = await j(await call(env, "GET", B + "/v1/support/connect", { headers: { Upgrade: "websocket" } }));
check("and a signature", r.status === 401);

// tickets
r = await signedCall(id, secret, "/v1/support/tickets", { text: "Mi bot no contesta\nDesde ayer" });
check("the customer opens a ticket", r.ok && /^tk_[0-9a-f]{12}$/.test(r.ticket), r);
const tk = r.ticket;
r = await j(await call(env, "GET", B + "/admin/tickets?status=abierto", { headers: ADM }));
check("HQ sees it open, with its message and customer", r.tickets.length === 1 && r.tickets[0].subject === "Mi bot no contesta"
      && r.tickets[0].messages[0].who === "cliente" && r.tickets[0].customer === "Clínica Ruiz", r);
const before = seenFrames.length;
r = await j(await call(env, "POST", B + "/admin/tickets/reply", { headers: ADM, body: JSON.stringify({ ticket: tk, text: "Ya lo reconecté." }) }));
check("HQ answers, pushed at once over the line", r.ok && r.pushed && r.status === "respondido", r);
check("as a ticket message", seenFrames.length === before + 1 && seenFrames.at(-1).type === "ticket_message"
      && seenFrames.at(-1).message.text === "Ya lo reconecté.");
r = await signedCall(id, secret, "/v1/hello", { consent: { support_read: true } });
check("a pushed answer is not delivered twice by the hello", r.ticket_messages.length === 0, r);
lines.get(id).state.sockets = [];
await j(await call(env, "POST", B + "/admin/tickets/reply", { headers: ADM, body: JSON.stringify({ ticket: tk, text: "¿Ya funciona?" }) }));
r = await signedCall(id, secret, "/v1/hello", { consent: { support_read: true } });
check("line down: the answer rides on the next hello", r.ticket_messages.length === 1 && r.ticket_messages[0].text === "¿Ya funciona?", r);
r = await signedCall(id, secret, "/v1/support/tickets/reply", { ticket: tk, text: "Sí, gracias" });
check("the customer answers back, reopening it", r.ok);
r = await j(await call(env, "GET", B + "/admin/tickets?ticket=" + tk, { headers: ADM }));
check("the thread is whole", r.tickets[0].status === "abierto" && r.tickets[0].messages.length === 4, r);
r = await signedCall(id, secret, "/v1/support/tickets/reply", { ticket: "tk_000000000000", text: "x" });
check("not someone else's ticket", r.status === 404);

// repairs that needed the owner's word (phase 4)
r = await signedCall(id, secret, "/v1/support/approvals", { id: "ap_1797450000000", route: "set_setting", decision: "aprobada", ok: true, detail: "agrupar 12 -> 20" });
check("the owner's decision on a repair is recorded", r.ok, r);
r = await signedCall(id, secret, "/v1/support/approvals", { id: "ap_1", route: "set_setting", decision: "quizas", ok: true });
check("only known decisions", r.status === 400);
r = await j(await call(env, "GET", B + "/admin/support/approvals?install=" + id, { headers: ADM }));
check("HQ sees it", r.events.length === 1 && r.events[0].decision === "aprobada" && r.events[0].ok === 1, r);

// leaving
r = await signedCall(id, secret, "/v1/leave", { erase: true });
check("leaving with erase deletes everything sent", r.ok && r.erased);
r = await j(await call(env, "GET", B + "/admin/reports?install=" + id, { headers: ADM }));
check("no reports remain", r.reports.length === 0);
r = await j(await call(env, "GET", B + "/admin/recommendations?install=" + id, { headers: ADM }));
check("nor recommendations", r.recommendations.length === 0);
r = await j(await call(env, "GET", B + "/admin/tickets?ticket=" + tk, { headers: ADM }));
check("nor tickets", r.tickets.length === 0);
check("nor the repairs", env.DB._db.prepare("SELECT count(*) n FROM fix_events").get().n === 0);
check("nor the audit of support calls", env.DB._db.prepare("SELECT count(*) n FROM support_calls").get().n === 0);
r = await signedCall(id, secret, "/v1/hello", {});
check("a revoked install is refused", r.status === 403 && r.error === "revoked");

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
