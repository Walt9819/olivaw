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

// the support bot on Telegram
const sentTg = [];
let tgMsgId = 500;
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, init) => {
  const s = String(u);
  if (!s.startsWith("https://api.telegram.org/bot")) return realFetch(u, init);
  const method = s.split("/").pop();
  const p = JSON.parse(init.body || "{}");
  const result = method === "sendMessage" ? { message_id: ++tgMsgId } :
    method === "getMe" ? { username: "olivaw_support_bot" } :
    method === "getChat" ? { id: p.chat_id, first_name: "Rodrigo", username: "rodri" } : true;
  sentTg.push({ method, token: s.split("/")[3], ...p, message_id: result.message_id });
  return new Response(JSON.stringify({ ok: true, result }));
};
env.TG_BOT_TOKEN = "123:bot-token-for-tests";
env.TG_WEBHOOK_SECRET = "hook-secret-for-tests-0123456789";
env.TG_BOT_USERNAME = "olivaw_support_bot";
env.OWNER_CHAT_ID = "999";
const lastTo = (chat) => [...sentTg].reverse().find((m) => m.method === "sendMessage" && String(m.chat_id) === String(chat));
let upd = 1;
const tgPost = async (message, secretHdr = env.TG_WEBHOOK_SECRET) => j(await call(env, "POST", B + "/tg/webhook", {
  headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": secretHdr },
  body: JSON.stringify({ update_id: upd++, message: { message_id: upd, chat: { id: message.chat, type: message.type || "private" },
    from: { id: message.chat, first_name: message.name || "Ana" }, text: message.text, reply_to_message: message.reply } }) }));

r = await tgPost({ chat: 111, text: "hola" }, "wrong");
check("the webhook refuses anyone but Telegram", r.status === 403);
check("and says nothing to anyone", sentTg.length === 0);
r = await j(await call(env, "POST", B + "/admin/telegram/setup", { headers: ADM, body: "{}" }));
check("setup sets the webhook with its secret", r.ok && r.bot === "olivaw_support_bot" &&
      sentTg.some((m) => m.method === "setWebhook" && m.secret_token === env.TG_WEBHOOK_SECRET && m.url.endsWith("/tg/webhook")), r);

r = await tgPost({ chat: 111, text: "¿Cuánto cuesta Olivaw?", name: "Pepe" });
check("a stranger is answered", r.ok && /Gracias/.test(lastTo(111).text));
const toOwner = lastTo(999);
check("and passed on to you", toOwner && /Cuánto cuesta/.test(toOwner.text) && /Pepe/.test(toOwner.text), toOwner);
check("without making a ticket", env.DB._db.prepare("SELECT count(*) n FROM tickets WHERE channel = 'telegram'").get().n === 0);
r = await tgPost({ chat: 999, text: "Desde 0, te cuento", reply: { message_id: toOwner.message_id } });
check("your reply reaches the stranger", /Desde 0/.test(lastTo(111).text) && /Enviado/.test(lastTo(999).text));

r = await signedCall(id, secret, "/v1/support/telegram-link", {});
check("the console gets a one-time link to the bot", r.ok && /^https:\/\/t\.me\/olivaw_support_bot\?start=[A-Za-z0-9_-]{20,}$/.test(r.link), r);
const startCode = r.link.split("=")[1];
r = await tgPost({ chat: 222, text: "/start nonsense" });
check("a made-up link links nothing", /ya no vale/.test(lastTo(222).text));
r = await tgPost({ chat: 222, text: "/start " + startCode });
check("the real one links the chat", /quedó conectado/.test(lastTo(222).text));
check("keeping only the chat id", JSON.stringify(env.DB._db.prepare("SELECT * FROM tg_links").all()).indexOf("Ana") < 0);
r = await tgPost({ chat: 333, text: "/start " + startCode });
check("and only once", /ya no vale/.test(lastTo(333).text));

r = await tgPost({ chat: 222, text: "Mi agente no contesta en WhatsApp" });
const tgT = env.DB._db.prepare("SELECT * FROM tickets WHERE channel = 'telegram'").all();
check("a linked chat's message is a ticket for that install", tgT.length === 1 && tgT[0].install_id === id && tgT[0].status === "abierto", tgT);
check("and the customer hears it was received", /Recibido/.test(lastTo(222).text));
r = await tgPost({ chat: 222, text: "Desde ayer" });
check("a follow-up joins the same ticket", env.DB._db.prepare("SELECT count(*) n FROM ticket_messages WHERE ticket_id = ?").get(tgT[0].id).n === 2);
const lastAct = () => [...sentTg].reverse().find((m) => m.method === "sendChatAction");
check("and is acknowledged with a moment of typing", lastAct() && String(lastAct().chat_id) === "222" && lastAct().action === "typing");
let nAct = sentTg.filter((m) => m.method === "sendChatAction").length;
r = await j(await call(env, "POST", B + "/admin/tickets/typing", { headers: ADM, body: JSON.stringify({ ticket: tgT[0].id }) }));
check("while the agent thinks, the chat shows typing", r.ok && r.sent === 1 &&
      sentTg.filter((m) => m.method === "sendChatAction").length === nAct + 1 && String(lastAct().chat_id) === "222", r);
r = await j(await call(env, "POST", B + "/admin/tickets/typing", { body: JSON.stringify({ ticket: tgT[0].id }) }));
check("typing is admin-only", r.status === 401 || r.ok === false, r);
r = await j(await call(env, "POST", B + "/admin/tickets/typing", { headers: ADM, body: JSON.stringify({ ticket: tk }) }));
check("a console ticket has no chat to type in", r.ok && r.sent === 0, r);
r = await j(await call(env, "POST", B + "/admin/tickets/typing", { headers: ADM, body: JSON.stringify({ ticket: "tk_nope" }) }));
check("an unknown ticket is not found", r.ok === false && r.error === "not_found", r);
r = await tgPost({ chat: 222, text: undefined });
check("a photo or voice note gets a polite word", /solo leo/.test(lastTo(222).text));

r = await j(await call(env, "POST", B + "/admin/tickets/reply", { headers: ADM, body: JSON.stringify({ ticket: tgT[0].id, text: "Ya reconecté WhatsApp, prueba ahora." }) }));
check("the answer goes back to the chat", r.ok && r.pushed &&
      sentTg.some((m) => m.method === "sendMessage" && String(m.chat_id) === "222" && /reconecté/.test(m.text)), r);
check("followed by «¿Te ayudó?»", lastTo(222).text === "¿Te ayudó esta respuesta?", lastTo(222));
const hl = await signedCall(id, secret, "/v1/hello", {});
check("and not to the console's inbox too", !(hl.ticket_messages || []).some((m) => /reconecté/.test(m.text)), hl.ticket_messages);
const beforeOwner = sentTg.length;
r = await j(await call(env, "POST", B + "/admin/tickets/reply", { headers: ADM, body: JSON.stringify({ ticket: tgT[0].id, text: "Lo revisa una persona.", status: "necesita_persona", note: "bug en el puente" }) }));
const esc = lastTo(999);
check("an escalation reaches you on the support bot", r.owner_notified && sentTg.length > beforeOwner && /necesita persona/.test(esc.text) && /bug en el puente/.test(esc.text), esc);
r = await tgPost({ chat: 999, text: "Hola, soy Walt: lo arreglo hoy.", reply: { message_id: esc.message_id } });
check("replying to it answers the customer, in the ticket", /lo arreglo hoy/.test(lastTo(222).text) &&
      env.DB._db.prepare("SELECT status FROM tickets WHERE id = ?").get(tgT[0].id).status === "respondido");
check("the token is only ever in the API url", sentTg.every((m) => m.token === "bot123:bot-token-for-tests"));
r = await tgPost({ chat: 222, text: "/desconectar" });
check("the customer can unlink the chat", /ya no está conectado/.test(lastTo(222).text) &&
      env.DB._db.prepare("SELECT count(*) n FROM tg_links").get().n === 0);
r = await signedCall(id, secret, "/v1/support/telegram-link", {});
const code2 = r.link.split("=")[1];
await tgPost({ chat: 222, text: "/start " + code2 });

// the export, for the local mirror
r = await j(await call(env, "GET", B + "/admin/export?table=installs", { headers: { Authorization: "Bearer nope" } }));
check("the export needs the admin token", r.status === 403);
r = await j(await call(env, "GET", B + "/admin/export?table=installs; DROP TABLE reports", { headers: ADM }));
check("only known tables", r.status === 400);
r = await j(await call(env, "GET", B + "/admin/export?table=installs", { headers: ADM }));
check("installs export without their secrets", r.ok && r.rows.length === 1 && !("secret" in r.rows[0]) &&
      !JSON.stringify(r.rows).includes(secret), r.rows);
r = await j(await call(env, "GET", B + "/admin/export?table=tg_links", { headers: ADM }));
check("nor Telegram chat ids", r.status === 400);
let all = [], cur = { since: 0, rid: 0 }, pages = 0;
for (;;) {
  const p = await j(await call(env, "GET", B + `/admin/export?table=ticket_messages&since=${cur.since}&rid=${cur.rid}&limit=2`, { headers: ADM }));
  all = all.concat(p.rows); cur = p.next; pages++;
  if (!p.more || pages > 50) break;
}
const nMsgs = env.DB._db.prepare("SELECT count(*) n FROM ticket_messages").get().n;
check("paging walks every row exactly once", all.length === nMsgs && new Set(all.map((x) => x.id)).size === nMsgs && pages > 1,
      { got: all.length, nMsgs, pages });
r = await j(await call(env, "GET", B + `/admin/export?table=ticket_messages&since=${cur.since}&rid=${cur.rid}`, { headers: ADM }));
check("and from the cursor on, nothing new is nothing", r.rows.length === 0 && !r.more);

// someone on the team, before they have an Olivaw
r = await j(await call(env, "POST", B + "/admin/telegram/contact", { body: JSON.stringify({ chat_id: "777", name: "R" }) }));
check("team contacts are admin-only", r.ok === false, r);
r = await j(await call(env, "POST", B + "/admin/telegram/contact", { headers: ADM, body: JSON.stringify({ chat_id: "777", check: true }) }));
check("check says who the chat is and saves nothing", r.ok && r.chat.first_name === "Rodrigo" &&
      env.DB._db.prepare("SELECT count(*) n FROM tg_links WHERE chat_id = '777'").get().n === 0, r);
r = await j(await call(env, "POST", B + "/admin/telegram/contact", { headers: ADM, body: JSON.stringify({ chat_id: "777", name: "Rodrigo (equipo Olivaw)", hello: "Hola, ya te puedo contestar" }) }));
check("a team contact is saved and greeted", r.ok && /^ins_[0-9a-f]{20}$/.test(r.install) && r.hello_sent && /ya te puedo/.test(lastTo(777).text), r);
const team = r.install;
check("as an install of kind equipo", env.DB._db.prepare("SELECT kind FROM installs WHERE id = ?").get(team).kind === "equipo");
r = await j(await call(env, "POST", B + "/admin/telegram/contact", { headers: ADM, body: JSON.stringify({ chat_id: "777", name: "Rodrigo" }) }));
check("saving again keeps the same one", r.ok && r.install === team && !r.hello_sent, r);
r = await tgPost({ chat: 777, text: "¿Cómo pruebo el modo SOS?" });
const teamT = env.DB._db.prepare("SELECT * FROM tickets WHERE install_id = ?").all(team);
check("what they write is a ticket the agent answers", teamT.length === 1 && teamT[0].channel === "telegram" && /Recibido/.test(lastTo(777).text), teamT);
r = await j(await call(env, "GET", B + "/admin/installs", { headers: ADM }));
check("the installs list says it is the team", r.installs.find((x) => x.id === team).kind === "equipo");
r = await j(await call(env, "POST", B + "/admin/telegram/contact", { headers: ADM, body: JSON.stringify({ chat_id: "abc", name: "x" }) }));
check("a chat id must be a number", r.ok === false && r.error === "bad_chat", r);
r = await j(await call(env, "GET", B + "/admin/export?table=installs", { headers: ADM }));
check("the export carries the kind, never the secret", r.rows.some((x) => x.kind === "equipo") && r.rows.every((x) => !("secret" in x)));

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
r = await j(await call(env, "GET", B + "/admin/export?table=erasures", { headers: ADM }));
check("the erase is exported, so mirrors delete it too", r.rows.length === 1 && r.rows[0].install_id === id, r.rows);
r = await j(await call(env, "GET", B + "/admin/export?table=installs", { headers: ADM }));
check("and the revoked install shows its revocation", r.rows[0].revoked_at > 0);
check("and its Telegram chat is unlinked", env.DB._db.prepare("SELECT count(*) n FROM tg_links WHERE install_id = ?").get(id).n === 0);
r = await tgPost({ chat: 222, text: "¿sigues ahí?" });
check("so it is treated as a stranger again", /Gracias/.test(lastTo(222).text));


// ── staged releases ──────────────────────────────────────────────────────────
// A fresh customer for what follows (the ones above have all left by now).
r = await j(await call(env, "POST", B + "/admin/codes", { headers: ADM, body: JSON.stringify({ customer: "Tienda Luna" }) }));
const fresh = await j(await call(env, "POST", B + "/v1/enroll", { body: JSON.stringify({ code: r.code, version: "1.0.107" }) }));
const LUNA = fresh.install_id;
{
  const rel = async (q = "") => j(await call(env, "GET", B + "/v1/release" + q));
  const adm = async (body) => j(await call(env, "POST", B + "/admin/release", { headers: ADM, body: JSON.stringify(body) }));
  r = await rel();
  check("with no rollout, nothing is pinned (installs use the latest)", r.ok && r.version === null, r);
  r = await adm({ action: "start", version: "1.0.108" });
  check("the first rollout needs to know the stable version", r.status === 400 && r.error === "stable_required", r);
  r = await adm({ action: "start", version: "1.0.108", stable: "1.0.107" });
  check("a rollout starts with the team", r.ok && r.stage === "team" && r.stable === "1.0.107", r);
  r = await rel("?b=5");
  check("a customer stays on the stable version", r.version === "1.0.107", r);
  // the team ring: an install marked team gets the new version
  const teamId = LUNA;
  r = await j(await call(env, "POST", B + "/admin/installs/ring", { headers: ADM, body: JSON.stringify({ install: teamId, ring: "team" }) }));
  check("an install can be put in the team ring", r.ok && r.ring === "team", r);
  r = await rel("?id=" + teamId);
  check("and then gets the new version first", r.version === "1.0.108" && r.ring === "team", r);
  r = await rel("?id=" + teamId.replace(/.$/, "x") + "&b=5");
  check("a made-up id is just an anonymous bucket", r.version === "1.0.107", r);
  r = await adm({ action: "widen", stage: "10" });
  check("widening to 10 %", r.ok && r.stage === "10", r);
  check("bucket 5 is in the first 10 %", (await rel("?b=5")).version === "1.0.108");
  check("bucket 50 is not", (await rel("?b=50")).version === "1.0.107");
  check("an install with no bucket is last in line", (await rel()).version === "1.0.107");
  r = await adm({ action: "widen", stage: "all" });
  check("everyone: and it becomes the stable version", r.ok && r.stable === "1.0.108", r);
  check("bucket 99 gets it now", (await rel("?b=99")).version === "1.0.108");
  r = await adm({ action: "start", version: "1.0.109" });
  check("the next one starts from that stable", r.ok && r.stable === "1.0.108" && r.stage === "team", r);
  r = await adm({ action: "start", version: "1.0.100" });
  check("an older version cannot be started", r.status === 400 && r.error === "not_newer", r);
  check("a normal rollout never tells anyone to go down", (await rel("?b=5")).downgrade === false);
  r = await adm({ action: "rollback" });
  check("rollback: everyone back on the last good one", r.ok && r.version === "1.0.108" && r.stage === "all", r);
  check("and only a rollback says «go down»", (await rel("?b=5")).downgrade === true);
  check("including the team", (await rel("?id=" + teamId)).version === "1.0.108");
  r = await j(await call(env, "GET", B + "/admin/release", { headers: ADM }));
  check("the status shows the rollout, the team and the log", r.ok && r.rollout.version === "1.0.108" &&
        r.team.some((t) => t.id === teamId) && r.log.length >= 5, r);
  r = await j(await call(env, "GET", B + "/admin/release"));
  check("and is admin-only", r.status === 403);
}

// ── the fleet's health ───────────────────────────────────────────────────────
{
  const worker = (await import("../hq/worker/worker.js")).default;
  const inst = env.DB._db.prepare("SELECT id, customer FROM installs WHERE id = ?").get(LUNA);
  env.DB._db.prepare("UPDATE installs SET last_seen = ?, version = '1.0.90' WHERE id = ?")
    .run(Math.floor(Date.now() / 1000) - 5 * 86400, inst.id);
  env.DB._db.prepare("UPDATE rollout SET updated_at = ? WHERE id = 1").run(Math.floor(Date.now() / 1000) - 10 * 86400);
  const rep = { routines: { runs: 40, failed: 14 }, limits: { "5h": 4, weekly: 2 }, totals: { messages: 300 } };
  env.DB._db.prepare("INSERT OR REPLACE INTO reports (install_id, period, received_at, body) VALUES (?, '2099-W01', ?, ?)")
    .run(inst.id, Math.floor(Date.now() / 1000), JSON.stringify(rep));
  const before = sentTg.length;
  r = await j(await call(env, "POST", B + "/admin/fleet/check", { headers: ADM, body: "{}" }));
  const kinds = r.new.filter((a) => a.install === inst.id).map((a) => a.kind).sort();
  check("a quiet, old, failing install raises its alerts", ["failures", "limits", "old_version", "silent"]
        .every((k) => kinds.includes(k)), r.new);
  const told = sentTg.slice(before).find((m) => m.method === "sendMessage" && String(m.chat_id) === "999");
  check("and you are told on Telegram, by customer", told && told.text.includes(inst.customer) && /flota/.test(told.text), told);
  const n = sentTg.length;
  r = await j(await call(env, "POST", B + "/admin/fleet/check", { headers: ADM, body: "{}" }));
  check("once: the next check says nothing new", r.new.filter((a) => a.install === inst.id).length === 0 &&
        !sentTg.slice(n).some((m) => String(m.chat_id) === "999" && /flota/.test(m.text || "")), r.new);
  env.DB._db.prepare("UPDATE installs SET last_seen = ? WHERE id = ?").run(Math.floor(Date.now() / 1000), inst.id);
  r = await j(await call(env, "POST", B + "/admin/fleet/check", { headers: ADM, body: "{}" }));
  check("a problem that goes away clears itself", r.cleared.some((c) => c.kind === "silent"), r.cleared);
  r = await j(await call(env, "GET", B + "/admin/fleet", { headers: ADM }));
  const row = r.installs.find((x) => x.id === inst.id);
  check("the board shows each install with its open alerts", row && row.health === "red" &&
        row.alerts.some((a) => a.kind === "failures") && !row.alerts.some((a) => a.kind === "silent"), row);
  let waited = null;
  await worker.scheduled({}, env, { waitUntil: (p) => { waited = p; } });
  await waited;
  check("the cron trigger runs the same check", waited !== null);
}

// ── support that learns ──────────────────────────────────────────────────────
{
  r = await j(await call(env, "POST", B + "/admin/settings", { headers: ADM, body: JSON.stringify({ key: "support_mode", value: "loud" }) }));
  check("a setting only takes its known values", r.status === 400, r);
  r = await j(await call(env, "POST", B + "/admin/settings", { headers: ADM, body: JSON.stringify({ key: "target_minutes", value: "20" }) }));
  check("the response-time target can be set", r.ok && r.target_minutes === 20, r);
  // a Telegram ticket from chat 222 (still linked above?) - make a fresh linked chat
  const inst = { id: LUNA };
  env.DB._db.prepare("INSERT OR REPLACE INTO tg_links (chat_id, install_id, linked_at) VALUES ('333', ?, 0)").run(inst.id);
  await tgPost({ chat: 333, text: "No me llegan los resúmenes del lunes" });
  const tk = env.DB._db.prepare("SELECT id FROM tickets WHERE install_id = ? ORDER BY created_at DESC LIMIT 1").get(inst.id).id;
  env.DB._db.prepare("UPDATE tickets SET created_at = created_at - 3600 WHERE id = ?").run(tk);
  let before = sentTg.length;
  r = await j(await call(env, "POST", B + "/admin/fleet/check", { headers: ADM, body: "{}" }));
  check("a ticket past the target is told once", r.late >= 1 &&
        sentTg.slice(before).some((m) => String(m.chat_id) === "999" && /sin respuesta/.test(m.text || "")), r);
  before = sentTg.length;
  r = await j(await call(env, "POST", B + "/admin/fleet/check", { headers: ADM, body: "{}" }));
  check("and not again", !sentTg.slice(before).some((m) => /sin respuesta/.test(m.text || "")));

  // drafts: the answer goes to you first; "ok" sends it as written
  r = await j(await call(env, "POST", B + "/admin/tickets/draft", { headers: ADM, body: JSON.stringify({ ticket: tk, text: "Revisa el interruptor del resumen en Inicio." }) }));
  const draftMsg = [...sentTg].reverse().find((m) => String(m.chat_id) === "999" && /Borrador/.test(m.text || ""));
  check("a draft is sent to you, not the customer", r.ok && draftMsg && !sentTg.slice(before).some((m) => String(m.chat_id) === "333" && /interruptor/.test(m.text || "")), r);
  before = sentTg.length;
  await tgPost({ chat: 999, text: "ok", reply: { message_id: draftMsg.message_id } });
  const toCustomer = sentTg.slice(before).filter((m) => String(m.chat_id) === "333" && m.method === "sendMessage");
  check("your «ok» sends the draft as written", toCustomer.some((m) => /interruptor del resumen/.test(m.text)), toCustomer);
  const rateMsg = toCustomer.find((m) => m.text === "¿Te ayudó esta respuesta?");
  check("and the customer is asked if it helped, with two buttons", rateMsg &&
        rateMsg.reply_markup.inline_keyboard[0].length === 2, rateMsg);
  const tkRow = env.DB._db.prepare("SELECT first_answer_at, draft, rating_asked_at FROM tickets WHERE id = ?").get(tk);
  check("the response time is recorded and the draft cleared", tkRow.first_answer_at && tkRow.draft === null && tkRow.rating_asked_at, tkRow);

  // the rating, from the right chat only
  const cb = async (chat, data) => j(await call(env, "POST", B + "/tg/webhook", {
    headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": env.TG_WEBHOOK_SECRET },
    body: JSON.stringify({ update_id: 9000 + Math.floor(Math.random() * 1000), callback_query: { id: "cb1", data,
      from: { id: chat }, message: { message_id: 77, chat: { id: chat } } } }) }));
  await cb(444, "rate:" + tk + ":0");
  check("another chat cannot rate it", env.DB._db.prepare("SELECT rating FROM tickets WHERE id = ?").get(tk).rating === null);
  await cb(333, "rate:" + tk + ":1");
  check("👍 is recorded", env.DB._db.prepare("SELECT rating FROM tickets WHERE id = ?").get(tk).rating === 1);
  check("and the question becomes a thank-you", sentTg.some((m) => m.method === "editMessageText" && /Gracias/.test(m.text)));

  // the knowledge base: helped tickets wait to be written up, generically
  r = await j(await call(env, "GET", B + "/admin/kb/pending", { headers: ADM }));
  check("a ticket that helped is waiting for the KB, with its thread", r.ok && r.tickets.some((t) => t.id === tk && t.messages.length >= 2), r);
  r = await j(await call(env, "POST", B + "/admin/kb", { headers: ADM, body: JSON.stringify({ ticket: tk, question: "No llega el resumen semanal", answer: "Revisa el interruptor del resumen en Inicio.", tags: "resumen" }) }));
  check("the KB takes a written-up answer", r.ok && /^kb_/.test(r.id), r);
  const kbId = r.id;
  r = await j(await call(env, "GET", B + "/admin/kb/pending", { headers: ADM }));
  check("and the ticket is no longer pending", !r.tickets.some((t) => t.id === tk));
  await j(await call(env, "POST", B + "/admin/kb/used", { headers: ADM, body: JSON.stringify({ ids: [kbId] }) }));
  r = await j(await call(env, "GET", B + "/admin/kb", { headers: ADM }));
  check("the KB lists it, and counts its uses", r.kb.some((k) => k.id === kbId && k.uses === 1), r.kb);

  // 👎 from the console, signed
  const sec = env.DB._db.prepare("SELECT secret FROM installs WHERE id = ?").get(inst.id).secret;
  before = sentTg.length;
  r = await signedCall(inst.id, sec, "/v1/support/tickets/rate", { ticket: tk, helped: false });
  check("the console can rate its own ticket", r.ok, r);
  check("a 👎 reaches you", sentTg.slice(before).some((m) => String(m.chat_id) === "999" && /no le ayudó/.test(m.text || "")));
  r = await signedCall(inst.id, sec, "/v1/support/tickets/rate", { ticket: "tk_000000000000", helped: true });
  check("but not someone else's", r.status === 404, r);

  r = await j(await call(env, "GET", B + "/admin/support/metrics", { headers: ADM }));
  check("the metrics: response time, target, ratings, KB", r.ok && r.answered >= 1 && r.target_minutes === 20 &&
        r.rated >= 1 && r.kb >= 1 && r.median_first_answer_min !== null, r);
}

// ── a code whose install never connected can be used again (Marco's Mac, 2026-12-21) ──
{
  r = await j(await call(env, "POST", B + "/admin/codes", { headers: ADM, body: JSON.stringify({ customer: "Marco" }) }));
  const mcode = r.code;
  const first = await j(await call(env, "POST", B + "/v1/enroll", { body: JSON.stringify({ code: mcode, version: "1.0.108", os: "Darwin" }) }));
  check("the first try enrols", first.ok, first);
  const again = await j(await call(env, "POST", B + "/v1/enroll", { body: JSON.stringify({ code: mcode, version: "1.0.109", os: "Darwin" }) }));
  check("its install never connected: the same code works again, same install", again.ok && again.install_id === first.install_id, again);
  check("with a NEW secret", again.secret && again.secret !== first.secret);
  r = await signedCall(first.install_id, first.secret, "/v1/hello", {});
  check("the old secret is dead", r.status === 401, r);
  const other = await j(await call(env, "POST", B + "/v1/enroll", { body: JSON.stringify({ code: mcode, os: "Windows" }) }));
  check("but not from another kind of machine", other.status === 403, other);
  r = await signedCall(again.install_id, again.secret, "/v1/hello", { version: "1.0.109", consent: { reports: false } });
  check("once it connects", r.ok, r);
  const late = await j(await call(env, "POST", B + "/v1/enroll", { body: JSON.stringify({ code: mcode, os: "Darwin" }) }));
  check("the code is spent for good", late.status === 403, late);
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
