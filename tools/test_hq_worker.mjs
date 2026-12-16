// The HQ worker's rules, against a real SQLite. node tools/test_hq_worker.mjs
process.env.ADMIN_TOKEN = "admin-token-for-tests-0123456789";
const { makeEnv, call } = await import("./hq_dev_server.mjs");
const { sign } = await import("../hq/worker/worker.js");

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

// leaving
r = await signedCall(id, secret, "/v1/leave", { erase: true });
check("leaving with erase deletes everything sent", r.ok && r.erased);
r = await j(await call(env, "GET", B + "/admin/reports?install=" + id, { headers: ADM }));
check("no reports remain", r.reports.length === 0);
r = await j(await call(env, "GET", B + "/admin/recommendations?install=" + id, { headers: ADM }));
check("nor recommendations", r.recommendations.length === 0);
r = await signedCall(id, secret, "/v1/hello", {});
check("a revoked install is refused", r.status === 403 && r.error === "revoked");

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
