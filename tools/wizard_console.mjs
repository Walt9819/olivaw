/* Runs the wizard's front-end for real, in Node, against a DOM just real enough.
 *
 * `node --check` only proves app.js parses. It cannot catch the mistakes that actually
 * happen in this file: a section renderer that reaches for a variable which used to be a
 * local of rChannels(), a handler bound to an element this page did not render, or - the
 * expensive one - a panel that saves its settings to the WRONG AGENT because the profile
 * it sends comes from somewhere other than the sidebar selection.
 *
 * So: stub the DOM, stub fetch, load app.js, then drive it section by section and agent
 * by agent and look at what it renders and what it asks the server for.
 *
 * getElementById deliberately answers only for ids that are on the page right now (the
 * static shell in index.html, plus whatever the last render wrote into #panel/#navTree).
 * Anything else is null - which is what makes app.js's el()-guards meaningful here
 * instead of decorative.
 *
 * Run: node tools/wizard_console.mjs <repo-root>
 */
import fs from "fs";
import path from "path";

const ROOT = process.argv[2] || process.cwd();
const APP = path.join(ROOT, "src", "wizard", "web", "app.js");
const SHELL = path.join(ROOT, "src", "wizard", "web", "index.html");

let PASS = 0;
const FAILED = [];
function ok(name, cond, extra) {
  if (cond) { PASS++; console.log("  ok   " + name); }
  else { FAILED.push(name); console.log("  FAIL " + name + (extra ? "\n       " + String(extra).slice(0, 400) : "")); }
}
// The html of an element that may not have been rendered. Returns "" instead of throwing:
// a panel that stopped rendering something should fail the assertion about it and let the
// rest of the suite run, rather than crashing and reporting nothing at all.
function htmlOf(id) {
  const n = getEl(id);
  return (n && n._html) || "";
}
function idsIn(html) {
  return [...String(html).matchAll(/id="([A-Za-z0-9_]+)"/g)].map((m) => m[1]);
}

// ── the DOM ────────────────────────────────────────────────────────────────────
const SHELL_IDS = new Set(idsIn(fs.readFileSync(SHELL, "utf8")));
const nodes = new Map();

// ── a querySelectorAll that answers ───────────────────────────────────────────
// Panels wire their controls by class and by data-attribute (`.cjf`, `[data-scrun]`,
// `.tmnd`), so a stub returning [] made every one of them untestable: the wiring ran,
// matched nothing, and the only thing a test could assert was that a string contained a
// class name. This parses the node's own innerHTML instead.
//
// Three properties make it worth having rather than merely present:
//   * the SAME element object comes back on every query until the html is replaced, so
//     "wire it, then fire the handler" works the way it does in a browser - a fresh stub
//     per call would have silently dropped the handler under test;
//   * attributes are read from the markup, so `data-i`/`data-f` are the ones the page
//     actually wrote, not ones the test chose;
//   * a selector shape it does not model returns [] and is RECORDED, not guessed at. A
//     half-implemented engine that matched the wrong node would be worse than one that
//     admits it; `UNMODELLED` below is asserted against a known list further down, so a
//     new panel using an exotic selector shows up as a failing test rather than as a
//     wiring call that quietly did nothing.
const TAG_RE = /<([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g;
const ATTR_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
global.UNMODELLED = new Set();

function parseAttrs(blob) {
  const at = {};
  let m;
  ATTR_RE.lastIndex = 0;
  while ((m = ATTR_RE.exec(blob))) {
    at[m[1].toLowerCase()] = m[2] !== undefined ? m[2]
      : m[3] !== undefined ? m[3]
      : m[4] !== undefined ? m[4] : "";
  }
  return at;
}

// One compound step: `div.cls[data-f="only"]:not(.done)`. No combinators here - those are
// handled a level up, where the scope element can be looked up by id.
function parseStep(s) {
  const want = { tag: "", cls: [], not: [], attrs: [] };
  const re = /^([a-zA-Z][a-zA-Z0-9]*)|^\.([-\w]+)|^#([-\w]+)|^:not\(\.([-\w]+)\)|^\[([-\w:.]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/;
  let rest = String(s || "").trim();
  if (!rest) return null;
  while (rest) {
    const m = re.exec(rest);
    if (!m) return null;
    if (m[1]) want.tag = m[1].toLowerCase();
    else if (m[2]) want.cls.push(m[2]);
    else if (m[3]) want.attrs.push(["id", m[3]]);
    else if (m[4]) want.not.push(m[4]);
    else want.attrs.push([m[5].toLowerCase(),
                          m[6] !== undefined ? m[6]
                          : m[7] !== undefined ? m[7]
                          : m[8] !== undefined ? m[8] : null]);
    rest = rest.slice(m[0].length);
  }
  return want;
}

function matches(tag, at, want) {
  if (want.tag && want.tag !== tag) return false;
  const cls = String(at["class"] || "").split(/\s+/);
  for (const c of want.cls) if (cls.indexOf(c) < 0) return false;
  for (const c of want.not) if (cls.indexOf(c) >= 0) return false;
  for (const [k, v] of want.attrs) {
    if (!(k in at)) return false;
    if (v !== null && at[k] !== v) return false;
  }
  return true;
}

function mkFound(tag, at) {
  const e = {
    tagName: tag.toUpperCase(),
    _at: at,
    id: at.id || "",
    className: at["class"] || "",
    value: at.value || "",
    textContent: "",
    // `checked` in the markup is what the page decided this control's state is; a test
    // that had to set it itself would be asserting against its own input.
    checked: "checked" in at,
    disabled: "disabled" in at,
    hidden: false,
    style: new Proxy({}, { get: () => "", set: () => true }),
    dataset: {},
    parentNode: null,
    getAttribute: (n) => (String(n).toLowerCase() in at ? at[String(n).toLowerCase()] : null),
    setAttribute(n, v) { at[String(n).toLowerCase()] = String(v); },
    removeAttribute(n) { delete at[String(n).toLowerCase()]; },
    addEventListener() {},
    appendChild() {},
    insertBefore() {},
    remove() {},
    closest: () => null,
    classList: {
      add(c) { e.className = (e.className + " " + c).trim(); },
      remove(c) {
        e.className = String(e.className).split(/\s+/).filter((x) => x !== c).join(" ");
      },
      contains: (c) => String(e.className).split(/\s+/).indexOf(c) >= 0,
      toggle(c) { e.classList.contains(c) ? e.classList.remove(c) : e.classList.add(c); },
    },
    focus() {},
    scrollIntoView() { global.SCROLLED.push(e.id || e.className); },
    querySelector: () => null,
    querySelectorAll: () => [],
    innerHTML: "",
  };
  for (const k of Object.keys(at)) {
    if (k.indexOf("data-") === 0) e.dataset[k.slice(5)] = at[k];
  }
  e.click = function () {
    global.CLICKED.push(e.id || e.className);
    if (typeof e.onclick === "function") e.onclick.call(e);
  };
  return e;
}

function scanHtml(html, want, cache) {
  const out = [];
  let m;
  let i = 0;
  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(String(html || "")))) {
    const tag = m[1].toLowerCase();
    const at = parseAttrs(m[2] || "");
    i++;
    if (!matches(tag, at, want)) continue;
    // Keyed by the tag's own text plus its position, so the handler bound on one query is
    // still there on the next and two identical-looking rows stay two rows.
    const key = m[0] + "#" + i;
    if (!cache.has(key)) cache.set(key, mkFound(tag, at));
    out.push(cache.get(key));
  }
  return out;
}

function queryAll(node, sel) {
  if (!node._q) node._q = new Map();
  const out = [];
  for (const part of String(sel || "").split(",")) {
    const steps = part.trim().split(/\s+/).filter(Boolean);
    if (!steps.length) continue;
    if (steps.length === 1) {
      const want = parseStep(steps[0]);
      if (!want) { global.UNMODELLED.add(part.trim()); continue; }
      out.push(...scanHtml(node._html, want, node._q));
      continue;
    }
    // `#scope rest` - the only combinator app.js uses, and the only one worth modelling:
    // the scope is an element with an id, so it can be looked up exactly.
    if (steps.length === 2 && /^#[-\w]+$/.test(steps[0])) {
      const host = getEl(steps[0].slice(1));
      const want = parseStep(steps[1]);
      if (!host || !want) { if (!want) global.UNMODELLED.add(part.trim()); continue; }
      if (!host._q) host._q = new Map();
      out.push(...scanHtml(host._html, want, host._q));
      continue;
    }
    global.UNMODELLED.add(part.trim());
  }
  return out;
}

function mkEl(id) {
  const e = {
    id,
    _html: "",
    value: "",
    textContent: "",
    className: "",
    hidden: false,
    disabled: false,
    checked: false,
    style: new Proxy({}, { get: () => "", set: () => true }),
    // A real classList, not a no-op: the boot splash covers the whole viewport and is
    // torn down by adding a class and then removing the node. Stubbing that away would
    // make "the splash goes away" untestable, which is the assertion that matters most.
    _cls: new Set(),
    classList: {
      add(c) { e._cls.add(c); },
      remove(c) { e._cls.delete(c); },
      contains: (c) => e._cls.has(c),
      toggle(c) { e._cls.has(c) ? e._cls.delete(c) : e._cls.add(c); },
    },
    _removed: false,
    dataset: {},
    parentNode: null,
    getAttribute: () => null,
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    appendChild() {},
    insertBefore() {},
    remove() { e._removed = true; },
    focus() {},
    click() { global.CLICKED.push(e.id); },
    // The file input's own list. Empty unless a test fills it, which is what makes
    // "picking a file reaches tkAdd" a real assertion rather than a stub answering itself.
    files: [],
    scrollIntoView() { global.SCROLLED.push(e.id); },
    querySelector: (sel) => queryAll(e, sel)[0] || null,
    querySelectorAll: (sel) => queryAll(e, sel),
    _q: null,
    get innerHTML() { return e._html; },
    // New markup means new controls: anything the page had wired is gone, exactly as in a
    // browser. Keeping the old objects would let a test fire a handler on a button that
    // had been repainted away.
    set innerHTML(v) { e._html = String(v == null ? "" : v); e._q = null; },
  };
  return e;
}
function live() {
  // Ids that exist on the page right now: the static shell, plus whatever any element has
  // been given as innerHTML. It used to look only at #panel and #navTree, which modelled a
  // page one level deep - so a panel that paints a sub-card and then addresses something
  // inside it (as the dashboard does) had that child come back null here while working
  // perfectly in a browser. Walking every node keeps el()-guards meaningful without
  // pretending the DOM is flat.
  const s = new Set(SHELL_IDS);
  for (const n of nodes.values()) {
    if (n && n._html) for (const i of idsIn(n._html)) s.add(i);
  }
  return s;
}
function getEl(id) {
  if (!live().has(id)) return null;
  if (!nodes.has(id)) nodes.set(id, mkEl(id));
  return nodes.get(id);
}
global.SCROLLED = [];
global.CLICKED = [];
global.CREATED = [];
// Node has atob, Blob and URL.createObjectURL; it has no FileReader, and reading an
// attachment is the first thing the chat does with one. The stub answers asynchronously
// like the real one, so a test that forgets to await gets the same nothing a browser
// would give it.
global.FileReader = class {
  readAsDataURL(file) {
    const b64 = Buffer.from(file._bytes || "x").toString("base64");
    this.result = "data:" + (file.type || "application/octet-stream") + ";base64," + b64;
    setTimeout(() => this.onload && this.onload(), 0);
  }
};
const body = mkEl("body");
global.document = {
  body,
  documentElement: mkEl("html"),
  getElementById: getEl,
  // Only two selectors are modelled, and the second one deliberately depends on what is
  // rendered: "#teamLinks .tmform" answers only while a link form is actually open, which
  // is what makes "the page scrolled to the form, not to the list" a real assertion.
  querySelector: (sel) => {
    if (sel === ".panel-wrap") return mkEl("panel-wrap");
    if (sel === "#teamLinks .tmform") {
      const box = getEl("teamLinks");
      return (box && /class="tmform"/.test(box.innerHTML)) ? mkEl("the-form") : null;
    }
    return null;
  },
  querySelectorAll: (sel) => {
    // A scoped selector resolves itself inside queryAll; an unscoped one really does mean
    // "anywhere on the page", so every node that has markup is searched.
    if (/^#[-\w]+\s/.test(String(sel || "").trim())) return queryAll(body, sel);
    const out = [];
    for (const n of nodes.values()) if (n && n._html) out.push(...queryAll(n, sel));
    return out;
  },
  // Kept, because the only evidence that a download actually fired is the <a> it made:
  // its download name and the click on it.
  createElement: (t) => { const e = mkEl("new-" + t); global.CREATED.push(e); return e; },
  addEventListener() {},
};
global.window = global;
global.location = { search: "", hash: "", href: "http://127.0.0.1:1/" };
global.localStorage = {
  _d: {},
  getItem(k) { return this._d[k] == null ? null : this._d[k]; },
  setItem(k, v) { this._d[k] = String(v); },
  removeItem(k) { delete this._d[k]; },
};
global.confirm = () => true;
global.alert = () => {};

// ── the server ─────────────────────────────────────────────────────────────────
const DEFAULT_AGENT = {
  slug: "default", name: "Agente principal", profile: "default", port: 8790,
  workspace: "C:/ws/main", is_default: true, gateway_running: true, bridge_up: true,
  owners: [{ user_id: "111", name: "Walt" }],
  look: { slug: "default", kind: "initials", initials: "AP", hex: "#5B7CFA", emoji: "", v: 0 },
};
const EXTRA_AGENT = {
  slug: "daneel", name: "Daneel", profile: "daneel", port: 8791,
  workspace: "C:/ws/daneel", is_default: false, gateway_running: true, bridge_up: true,
  owners: [{ user_id: "222", name: "Walt" }],
  look: { slug: "daneel", kind: "image", initials: "DA", hex: "#1E9E6A", emoji: "", v: 3 },
};
const AGENTS = { default: DEFAULT_AGENT, extra: [EXTRA_AGENT] };

const CALLS = [];
const CANNED = {
  state: {
    ok: true,
    providers: [{ id: "claude-code", label: "Claude Code", status: "ready", steps: [],
                  cli_key: "claude", cli_label: "Claude Code", engine: "claude" }],
    usecases: [{ id: "u1", label: "Uno", blurb: "b", icon: "1" }],
    hermes: {}, agents: AGENTS,
    smtp_providers: [{ id: "gmail", label: "Gmail", host: "smtp.gmail.com", port: 587,
                       secure: "starttls", note: "n", link: "https://x" },
                     { id: "other", label: "Otro", host: "", port: 587, secure: "starttls", note: "" }],
    image_options: [{ label: "Gratis", note: "n", free: true, link: "" }],
    google_presets: { gmail: { label: "Gmail", smtp_host: "smtp.gmail.com",
                               imap_host: "imap.gmail.com", note: "n", link: "https://x" } },
    default_provider: "claude-code",
    defaults: { install_dir: "C:/inst", workspace: "C:/ws/main", python: "py",
                claude: "claude", node: "node", hermes: "hermes", hermes_config: "cfg",
                repo: "o/r" },
  },
  "agents/list": { ok: true, ...AGENTS },
  // Neither reply carries the whole machine: see wizard_server._agent_rename for why.
  "avatar/set": { ok: true, look: { slug: "daneel", kind: "emoji", emoji: "\u{1F916}",
                                    initials: "DA", hex: "#5B7CFA", v: 4 } },
  "agent/rename": { ok: true, slug: "daneel", name: "Chalenus", old: "Daneel",
                    changed: ["registro", "sus instrucciones"], failed: [] },
  "teams/assign": { ok: true },
  "policy/get": {
    ok: true, policy: { mode: "both", idle_minutes: 150, at_hour: 4, compact: true, compact_at: 0.1 },
    presets: [{ id: "recomendado", label: "Recomendado", note: "n", values: {} }],
    defaults: { mode: "both", idle_minutes: 150, at_hour: 4, compact: true, compact_at: 0.1 },
    preset: "recomendado", context_length: 200000, configured: true,
  },
  "images/status": { ok: true, engine: "claude", recommended: "r1",
    routes: [{ id: "r1", label: "Gratis", cost: "0", note: "n", ready: true, available: true }] },
  "browser/status": { ok: true, mode: "headless", browser_found: true },
  "browser/delegation": { ok: true, ready: true, detail: "listo" },
  "intercom/status": { ok: true, enabled: true, max_turns: 8, hourly_limit: 30,
    agents: [{ name: "Agente principal", reachable: true }, { name: "Daneel", reachable: true }],
    quota: { used: 1, limit: 30 }, threads: [{ id: "abc", from: "a", to: "b", turns: 2 }] },
  "selfcare/status": { ok: true, jobs: [], installed: false },
  "obsidian/status": { ok: true, installed: false, steps: [] },
  "proposals/list": { ok: true, items: [], learning: {} },
  "channel/escalation-get": { ok: true, catalog: [{ key: "k1", label: "Uno", description: "d", priority: "alta" }],
    prefs: { enabled: false, reasons: [], custom: [] }, telegram_ready: true, telegram_detail: "" },
  // How the agent is reachable, in the shape wizard/connections.py returns.
  "dashboard": {
    ok: true, fast: false,
    session: { engine: "claude", label: "Claude Code", found: true, signed_in: false,
               account: "walt@example.com", plan: "team", state: "expired",
               needs_login: true, expires_in_days: -0.2, expiry_known: true,
               detail: "La sesion de Claude Code caduco." },
    agents: [
      { slug: "default", name: "Agente principal", is_default: true, gateway_running: true,
        bridge_up: true, port: 8790,
        channels: [{ icon: "TG", label: "Telegram", state: "ok", detail: "ok" },
                   { icon: "WA", label: "WhatsApp", state: "off", detail: "no" }] },
      { slug: "daneel", name: "Daneel", is_default: false, gateway_running: false,
        bridge_up: false, port: 8792,
        channels: [{ icon: "TG", label: "Telegram", state: "ok", detail: "ok" }] },
    ],
    update: { version: "1.0.49", available: null },
    supervisor: { running: true, known: true },
  },
  "session/status": { ok: true, engine: "claude", label: "Claude Code", state: "expired",
                      needs_login: true, signed_in: false, detail: "caduco" },
  "session/login": { ok: true, detail: "Abri la ventana de inicio de sesion." },
  "session/verify": { ok: true, session: { signed_in: true, state: "ok" }, tested: true,
                      detail: "Listo: Claude Code tiene sesion y tu agente volvio a responder." },
  "connections/status": {
    ok: true, profile: "default", fast: false,
    gateway: { running: true, detail: "corriendo" },
    brain: { engine: "codex", label: "Codex", source: "bridge", available: true,
             detail: "Codex es el cerebro de este agente" },
    telegram: { ok: true, state: "connected", bot: "mi_bot", owner_locked: true,
                detail: "Telegram conectado como @mi_bot" },
    whatsapp: {
      enabled: true, count: 2, linked_count: 1, max: 6, can_add: true, main: "principal",
      receipts: "applied", detail: "1 de 2 conectados. Falta vincular: Ventas.",
      numbers: [
        { slug: "principal", label: "Numero principal", platform: "whatsapp", port: 3000,
          builtin: true, main: true, linked: true, enabled: true },
        { slug: "ventas", label: "Ventas", platform: "whatsapp_ventas", port: 3001,
          builtin: false, main: false, linked: false, enabled: true },
      ],
    },
    talk: { ok: true, enabled: true, ready: true, port: 8642,
            detail: "Puedes escribirle desde aqui." },
    channels: [
      { icon: "TG", label: "Telegram", state: "ok", detail: "Conectado como @mi_bot" },
      { icon: "WA", label: "WhatsApp", state: "warn", detail: "1 de 2 conectados" },
      { icon: "UI", label: "Desde esta pantalla", state: "ok", detail: "Listo" },
      { icon: "BR", label: "Codex", state: "ok", detail: "Codex es el cerebro" },
    ],
  },
  "talk/status": { ok: true, enabled: true, ready: true, port: 8642,
                   detail: "Puedes escribirle desde aqui." },
  "talk/new": { ok: true, session_id: "sess-1" },
  "talk/attach": { ok: true, folder: "C:/ws/main/adjuntos",
                   file: { id: "up-1", name: "informe.pdf", size: 1234, kind: "file",
                           path: "C:/ws/main/adjuntos/informe.pdf",
                           mime: "application/pdf" } },
  "talk/file": { ok: true, name: "informe.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: 2,
                 data_b64: "aGk=" },
  "talk/send": { ok: true, reply: "Hola, soy tu agente.", session_id: "sess-1" },
  "cron/list": {
    ok: true, total: 3,
    patch: { state: "absent", ok: true, active: false, detail: "" },
    agents: [
      { slug: "default", name: "Agente principal", profile: "default", ok: true, jobs: [
        { id: "aa11", name: "Digest diario 9am", schedule: "0 9 * * *", enabled: true,
          state: "scheduled", last_run: "2026-10-09T09:01:11", next_run: "", script: false,
          no_agent: false, last_status: "ok", last_error: "", deliver: "origin",
          where: "telegram", clean: false, only_on_error: false, what: "Genera el digest" },
        { id: "bb22", name: "Health check plataformas", schedule: "0 2,8,14,20 * * *",
          enabled: true, state: "scheduled", last_run: "", next_run: "", script: true,
          no_agent: true, last_status: "ok", last_error: "", deliver: "origin",
          where: "telegram", clean: false, only_on_error: false, what: "igalenus_health.py" } ] },
      { slug: "daneel", name: "Daneel", profile: "daneel", ok: true, jobs: [
        { id: "cc33", name: "Repaso de marca", schedule: "0 8 * * 1", enabled: false,
          state: "paused", last_run: "", next_run: "", script: false, no_agent: false,
          last_status: "error", last_error: "provider timeout", deliver: "origin",
          where: "telegram", clean: true, only_on_error: false, what: "" } ] },
      { slug: "solo", name: "Trabaja Sola", profile: "solo", ok: true, jobs: [] },
    ],
  },
  "cron/flags": { ok: true, job: { id: "aa11", name: "Digest diario 9am",
                                   schedule: "0 9 * * *", enabled: true, script: false,
                                   last_status: "ok", where: "telegram",
                                   clean: true, only_on_error: false } },
  // Two brains on one machine, which is the case the panel exists for: the numbers
  // come from Hermes either way, and what produced them is a property of the agent.
  "stats/usage": {
    ok: true, days: 30, costed: false,
    teams: [{ name: "iGalenus", icon: "\u{1F3E5}", members: ["default", "daneel"],
              sessions: 12, message_count: 340, tool_call_count: 91,
              input_tokens: 1250000, output_tokens: 80000 }],
    agents: [
      { slug: "daneel", name: "Daneel", engine: "codex", known: true, sessions: 3,
        message_count: 140, tool_call_count: 31,
        input_tokens: 350000, output_tokens: 30000 },
      { slug: "default", name: "Agente principal", engine: "claude", known: true,
        sessions: 9, message_count: 200, tool_call_count: 60,
        input_tokens: 900000, output_tokens: 50000 },
      { slug: "solo", name: "Trabaja Sola", engine: "claude", known: false },
    ],
  },
  "numbers/add": { ok: true, number: { slug: "soporte", label: "Soporte", port: 3002 } },
  "channel/whatsapp-qr": { ok: true, connected: false,
                           qr: "████\n████\n████\n████\n████\n████\n████\n████\n████", detail: "escanea" },
  "provider/check": { ok: true, path: "C:/claude.exe", detail: "listo" },
  check: { ok: true, path: "C:/hermes.exe", detail: "listo" },
};
global.fetch = (url, opt) => {
  const route = String(url).replace(/^\/api\//, "");
  let bodyObj = {};
  try { bodyObj = JSON.parse((opt && opt.body) || "{}"); } catch (e) { /* keep {} */ }
  CALLS.push({ route, body: bodyObj });
  const data = CANNED[route] || { ok: true, detail: "stub" };
  return Promise.resolve({ json: () => Promise.resolve(data) });
};

// ── load app.js with a hook onto its internals ─────────────────────────────────
const src = fs.readFileSync(APP, "utf8");
const cut = src.lastIndexOf("})();");
if (cut < 0) { console.log("  FAIL app.js is not the expected IIFE"); process.exit(1); }
const HOOK = "\n  globalThis.__ol = { CONSOLE: CONSOLE, S: S, META: META, STEPS: STEPS," +
  " curSec: curSec, curAgent: curAgent, allAgents: allAgents, goSec: goSec," +
  " hasAnyAgent: hasAnyAgent, unfold: unfold, secPolicy: secPolicy, rChannels: rChannels," +
  " targetProfile: targetProfile, render: render, enterSetup: enterSetup," +
  " SOS: SOS, openSos: openSos, sendTurn: sendTurn, paintMsgs: paintMsgs," +
  " showQr: showQr, TALK: TALK, sendTalk: sendTalk, loadConn: loadConn," +
  " paintLog: paintLog, tkChips: tkChips, tkAdd: tkAdd, tkFileHtml: tkFileHtml," +
  " USE: USE, paintCron: paintCron, cronHtml: cronHtml, CRON: CRON, cjWhen: cjWhen, avatarHtml: avatarHtml, faceOf: faceOf, avHex: avHex, renderTree: renderTree, __faceEmoji: FACE_EMOJI, paintAgentChip: paintAgentChip, navOf: navOf," +
  " startLogin: startLogin, loadDash: loadDash, DASH: DASH, BOOT: BOOT, paintTeam: paintTeam, teamSvg: teamSvg, TEAM: TEAM, secTeam: secTeam, paintAgentTeam: paintAgentTeam, AGT: AGT, paintProposal: paintProposal, rAgent: rAgent, rFinished: rFinished, agentConnectCard: agentConnectCard," +
  " get LIVE(){ return LIVE } };\n";
const hooked = src.slice(0, cut) + HOOK + src.slice(cut);

let loadErr = null;
try {
  new Function(hooked)();
} catch (e) {
  loadErr = e;
}
ok("app.js loads and runs (no reference errors at load)", !loadErr, loadErr && loadErr.stack);
if (loadErr) { report(); }

await new Promise((r) => setTimeout(r, 0));   // let boot()'s fetch resolve
const OL = globalThis.__ol;

// ── what opens ─────────────────────────────────────────────────────────────────
console.log("\n=== with agents on the machine, the console opens, not the stepper ===");
ok("view is the console", OL.S.view === "console", OL.S.view);
ok("it lands on the dashboard, not on one agent", OL.curSec().id === "panel");
ok("the stepper is hidden and the tree is shown",
   getEl("stepper").hidden === true && getEl("navTree").hidden === false);
ok("the sidebar lists every agent on the machine",
   getEl("navTree")._html.includes("Agente principal") && getEl("navTree")._html.includes("Daneel"));
ok("and offers creating another one", getEl("navTree")._html.includes('id="treeNew"'));
const CSS = fs.readFileSync(path.join(ROOT, "src", "wizard", "web", "app.css"), "utf8");
ok("the footer's Back/Continue is out of the way (console mode)",
   /body\.console \.nav\{display:none\}/.test(CSS));
// Narrow windows hide the wizard's sidebar, which is only decoration there. In the
// console that sidebar IS the navigation: hiding it leaves no way to reach any agent.
const narrow = CSS.slice(CSS.indexOf("@media(max-width:860px)"));
ok("a narrow window keeps the console's sidebar reachable",
   /body\.console \.sidebar\{display:block/.test(narrow) && /max-height:42vh/.test(narrow),
   narrow.slice(0, 400));
ok("and still shows the version there, which is the one line that has to be legible",
   /body\.console #verFoot\{display:flex\}/.test(narrow), narrow.slice(0, 600));
// .app is min-height:100vh, so the grid ROW grows to its tallest child: without an
// explicit height the sidebar simply gets taller than the window and its foot goes
// off-screen. Measured at 855px of viewport, the version line landed at y=911 - invisible,
// with no way to scroll to it that did not also drag the panel away.
ok("the sidebar is pinned to the viewport, so its foot cannot fall off the bottom",
   /\.sidebar\{height:100vh; position:sticky; top:0; overflow:hidden\}/.test(CSS), "rule missing");
ok("and the agent list is what scrolls when it does not fit",
   /\.stepper,\.tree\{min-height:0; overflow-y:auto/.test(CSS), "rule missing");

console.log("\n=== the agent's page says how it is and what else you can change ===");
OL.goSec("home", "default");   // the console opens on the dashboard now; this is one click in
const home = getEl("panel")._html;
ok("it names the agent", home.includes("Agente principal"));
ok("it says whether it is running", /Encendido|Pausado|No pude comprobarlo/.test(home));
ok("it says who may command it", home.includes("Walt"));
ok("it shows its workspace and profile", home.includes("C:/ws/main") && home.includes("default"));
ok("it offers the other sections as cards", (home.match(/class="seccard"/g) || []).length >= 4);
ok("nothing rendered as the string 'undefined'", !home.includes("undefined"), home.slice(0, 300));

// ── every section, for every agent ─────────────────────────────────────────────
console.log("\n=== every console section renders for every agent ===");
const SECS = OL.CONSOLE.map((x) => x.id);
for (const slug of ["default", "daneel"]) {
  for (const id of SECS) {
    CALLS.length = 0;
    let err = null;
    try { OL.goSec(id, slug); } catch (e) { err = e; }
    const html = getEl("panel")._html;
    ok(slug + " / " + id + " renders without throwing", !err, err && err.stack);
    ok(slug + " / " + id + " produced a page", !err && html.length > 80, html.length);
    ok(slug + " / " + id + " has no stray 'undefined'", !html.includes("undefined"));
  }
}

// ── the point of the whole redesign ────────────────────────────────────────────
console.log("\n=== a panel configures the agent selected in the sidebar, and no other ===");
const AGENT_SECS = OL.CONSOLE.filter((x) => x.scope === "agent").map((x) => x.id);
for (const id of AGENT_SECS) {
  CALLS.length = 0;
  OL.goSec(id, "daneel");
  const withProf = CALLS.filter((c) => Object.prototype.hasOwnProperty.call(c.body, "profile"));
  const wrong = withProf.filter((c) => c.body.profile !== "daneel");
  ok("daneel / " + id + ": every per-agent request carries profile=daneel",
     !wrong.length, wrong.map((c) => c.route + " -> " + JSON.stringify(c.body.profile)).join(", "));
}
for (const id of AGENT_SECS) {
  CALLS.length = 0;
  OL.goSec(id, "default");
  const wrong = CALLS.filter((c) => Object.prototype.hasOwnProperty.call(c.body, "profile") &&
                                    c.body.profile !== null);
  ok("default / " + id + ": the main agent is addressed as bare hermes (profile=null)",
     !wrong.length, wrong.map((c) => c.route + " -> " + JSON.stringify(c.body.profile)).join(", "));
}
CALLS.length = 0;
// "whatsapp" rather than "canales": the assertion belongs on a panel that actually loads
// state for the selected agent, and the WhatsApp panel is now the one that does. (Before
// the redesign this lived in "canales", which carried the WhatsApp <details>; that section
// is now mail/Slack/webhooks, which render from local state and fetch nothing.)
OL.goSec("whatsapp", "daneel");
ok("selecting an agent actually reaches the server for that agent",
   CALLS.some((c) => c.body.profile === "daneel"), JSON.stringify(CALLS.map((c) => c.route)));

console.log("\n=== switching agents keeps you on the same panel ===");
OL.goSec("gasto", "default");
const before = OL.curSec().id;
OL.goSec(OL.curSec().id, "daneel");
ok("the panel does not jump back to the summary", OL.curSec().id === before);
ok("but the agent did change", OL.curAgent().slug === "daneel");

// ── the shared things are not pretending to be per-agent ───────────────────────
console.log("\n=== team sections do not quietly touch one agent's settings ===");
for (const id of OL.CONSOLE.filter((x) => x.scope === "team").map((x) => x.id)) {
  CALLS.length = 0;
  OL.goSec(id, "daneel");
  const perAgent = CALLS.filter((c) => /^(channel|policy)\//.test(c.route));
  ok(id + ": asks for nothing per-agent", !perAgent.length,
     perAgent.map((c) => c.route).join(", "));
}

console.log("\n=== a section only wires what its own page rendered ===");
OL.goSec("rutinas", "default");
ok("no WhatsApp element exists on the routines page", getEl("waPair") === null);
ok("no policy element exists on the routines page", getEl("polSave") === null);
ok("the routines box does exist there", getEl("selfcareBox") !== null);
CALLS.length = 0;
OL.goSec("rutinas", "default");
ok("and it does not fetch the panels it is not showing",
   !CALLS.some((c) => /escalation|whatsapp|policy|images|browser|intercom/.test(c.route)),
   CALLS.map((c) => c.route).join(", "));

console.log("\n=== the scheduled routines can be told to be quiet ===");
{
  OL.goSec("rutinas", "default");
  await new Promise((r) => setTimeout(r, 0));
  ok("the panel is on the routines page", getEl("cronBox") !== null);
  const html = getEl("cronBox").innerHTML;
  ok("every agent that has routines is listed",
     html.includes("Agente principal") && html.includes("Daneel"));
  // An agent with no routines is not a problem to report - it is most agents.
  ok("and one with none is not", !html.includes("Trabaja Sola"));
  ok("all three jobs are shown",
     html.includes("Digest diario 9am") && html.includes("Health check plataformas") &&
     html.includes("Repaso de marca"));
  // Every schedule on Walt's own machine, because the first version of this printed
  // "los 2-6 a las 09:00" for his morning digest - cronHuman assumes ONE weekday, and a
  // range or a list is what half a real crontab looks like. Anything it cannot say
  // honestly falls back to the expression, which at least lets the owner recognise the
  // line she or her agent wrote.
  const WHEN = [
    ["0 9 * * *", "las 09:00 todos los d\u00edas"],
    ["30 4 * * *", "las 04:30 todos los d\u00edas"],
    ["0 9 * * 1", "los lunes a las 09:00"],
    ["0 17 * * 5", "los viernes a las 17:00"],
    ["15 5 * * 0", "los domingos a las 05:15"],
    ["0 9 * * 2-6", "de martes a s\u00e1bado, a las 09:00"],
    ["0 9 * * 1,4", "los lunes y jueves a las 09:00"],
    ["0 8 * * 1,3,5", "los lunes, mi\u00e9rcoles y viernes a las 08:00"],
    ["0 9 1 * *", "el d\u00eda 1 de cada mes a las 09:00"],
  ];
  for (const [expr, want] of WHEN) {
    ok("'" + expr + "' reads as '" + want + "'", OL.cjWhen(expr) === want, OL.cjWhen(expr));
  }
  for (const expr of ["0 2,8,14,20 * * *", "*/15 * * * *", "0 9 1 1,4,7,10 *",
                      "61 9 * * *", "0 99 * * *", "nonsense"]) {
    ok("'" + expr + "' is shown as written rather than mistranslated",
       OL.cjWhen(expr) === '<code>' + expr + '</code>', OL.cjWhen(expr));
  }
  ok("a job with no schedule says so, and does not render empty",
     OL.cjWhen("") === "<i>sin horario</i>", OL.cjWhen(""));
  ok("a simple schedule is written out", html.includes("todos los d"));
  ok("a compound one keeps its expression", html.includes("0 2,8,14,20 * * *"));
  ok("a paused job says so", html.includes("en pausa"));
  ok("a script job is marked", html.includes(">script<"));
  ok("a failure shows what broke", html.includes("provider timeout"));

  const boxes = getEl("cronBox").querySelectorAll(".cjf");
  ok("every job has its three switches", boxes.length === 9, String(boxes.length));
  const already = boxes.filter((b) => b.getAttribute("data-i") === "cc33" &&
                                      b.getAttribute("data-f") === "clean")[0];
  ok("a switch already on comes back ticked", already && already.checked === true);

  // The warning is about a patch, and nobody should read about a patch unless something
  // they ticked depends on one. Here Daneel's job IS clean and the patch is absent.
  ok("it says the switch is not being read yet", html.includes("todav"));
  const quiet = OL.cronHtml({
    ok: true, patch: { active: false, detail: "" },
    agents: [{ slug: "default", name: "Principal", profile: "default", ok: true,
               jobs: [{ id: "aa11", name: "Uno", schedule: "0 9 * * *", enabled: true,
                        clean: false, only_on_error: false }] }],
  });
  ok("but stays silent when nothing depends on it", !quiet.includes("Hermes"));

  // Toggling: the page sends the agent and the job id, and nothing else.
  CALLS.length = 0;
  const first = getEl("cronBox").querySelectorAll('.cjf[data-i="aa11"][data-f="clean"]')[0];
  first.checked = true;
  first.onchange();
  await new Promise((r) => setTimeout(r, 0));
  const sent = CALLS.find((c) => c.route === "cron/flags");
  ok("a tick saves", !!sent);
  ok("naming the agent and the job", sent && sent.body.profile === "default" &&
     sent.body.id === "aa11", JSON.stringify(sent && sent.body));
  ok("and the switch it changed", sent && sent.body.clean === true,
     JSON.stringify(sent && sent.body));
  ok("never a file path", sent && !("path" in sent.body) && !("file" in sent.body));
  ok("and it re-reads the list rather than trusting the click",
     CALLS.some((c) => c.route === "cron/list"));

  // The other switch is a different field. One checkbox that sent both would make "stop
  // shouting the header" also mean "stop telling me it ran".
  CALLS.length = 0;
  const second = getEl("cronBox").querySelectorAll('.cjf[data-i="bb22"][data-f="only"]')[0];
  second.checked = true;
  second.onchange();
  await new Promise((r) => setTimeout(r, 0));
  const sent2 = CALLS.find((c) => c.route === "cron/flags");
  ok("the second switch sends only_on_error", sent2 && sent2.body.only_on_error === true &&
     !("clean" in sent2.body), JSON.stringify(sent2 && sent2.body));
  ok("for its own job", sent2 && sent2.body.id === "bb22");

  // A refusal has to be visible. A box that stays ticked over a flag that was never
  // written is the one failure the owner cannot see.
  CANNED["cron/flags"] = { ok: false, detail: "No la encontre" };
  const third = getEl("cronBox").querySelectorAll('.cjf[data-i="aa11"][data-f="clean"]')[0];
  third.checked = true;
  third.onchange();
  await new Promise((r) => setTimeout(r, 0));
  ok("a refused save unticks the box again", third.checked === false);
  CANNED["cron/flags"] = { ok: true, job: { id: "aa11", name: "Digest diario 9am",
                                            schedule: "0 9 * * *", enabled: true,
                                            clean: true, only_on_error: false } };

  // The panel reads and tunes. Creating, pausing and deleting a job belongs to
  // `hermes cron`, which owns the scheduling grammar and the dispatch claim.
  CALLS.length = 0;
  OL.goSec("rutinas", "default");
  await new Promise((r) => setTimeout(r, 0));
  ok("it never writes a job it was not asked to",
     !CALLS.some((c) => /cron\/(create|remove|pause|update)/.test(c.route)),
     CALLS.map((c) => c.route).join(", "));
}

console.log("\n=== the harness knows which selectors it cannot model ===");
// Returning [] for a selector shape we do not parse is safe; doing it silently is not -
// the wiring runs, matches nothing, and the panel looks tested. This list is the whole
// set app.js uses that this engine does not resolve, and it is asserted so a new panel
// reaching for an exotic selector fails here instead of going quietly untested.
{
  const known = [".ask-general textarea"];
  const extra = [...global.UNMODELLED].filter((s) => known.indexOf(s) < 0);
  ok("no panel wires itself with a selector the harness ignores",
     extra.length === 0, extra.join(" | "));
}

// ── the wizard's long page still contains everything ───────────────────────────
console.log("\n=== the wizard's own last step still shows every section ===");
OL.S.applied = true;
const all = OL.rChannels();
for (const pill of ["polPill", "brwPill", "histPill", "capPill", "icPill", "mcpPill",
                    "waPill", "escPill", "gwPill", "slackPill", "whPill", "smtpPill"]) {
  ok("the setup page still renders " + pill, all.includes('id="' + pill + '"'));
}
for (const box of ["obsBox", "selfcareBox", "cronBox", "propBox"]) {
  ok("the setup page still renders " + box, all.includes('id="' + box + '"'));
}
ok("and each section appears exactly once",
   (all.match(/id="waPill"/g) || []).length === 1 && (all.match(/id="polPill"/g) || []).length === 1);

console.log("\n=== unfolding a single-section page keeps the fine print folded ===");
const folded = OL.secPolicy();
const opened = OL.unfold(folded);
ok("the outer accordion is gone",
   (folded.match(/<details/g) || []).length - (opened.match(/<details/g) || []).length === 1);
ok("the inner fold survives", opened.includes("Ajustes finos"));
ok("and the closing tags stay balanced",
   (opened.match(/<details/g) || []).length === (opened.match(/<\/details>/g) || []).length);
ok("its own explanation is still on the page", opened.includes("empieza una conversación nueva"));

// ── the browser panel, painted from real replies ───────────────────────────────
// Each agent drives its own Chrome window now. The state worth pinning is the one where
// two agents are still parked on one endpoint: `connected` is true, so the old panel
// showed a green tick, while every task they browse at the same time ruins the other's
// tab. A healthy-looking panel over a broken feature is the failure mode to avoid.
console.log("\n=== the browser panel says whose window it is ===");
async function paintBrowser(reply) {
  CANNED["browser/status"] = reply;
  CALLS.length = 0;
  OL.goSec("habilidades", "daneel");
  await new Promise((r) => setTimeout(r, 0));
  return getEl("brwBox")._html;
}
let brw = await paintBrowser({
  ok: true, mode: "cdp", connected: true, browser: "Chrome/152", port: 9223,
  data_dir: "C:/h/profiles/daneel/chrome-debug", browser_found: true, shared_with: [],
  look: { hex: "#1E9E6A", labelling: true, separator: " \u00b7 " } });
ok("a private window reads as this agent's own", /suya y de nadie/.test(brw), brw);
ok("and it names the port, so two windows can be told apart", brw.includes("9223"), brw);
// The three marks a window wears. This renders the line rather than grepping app.js for
// it: `brwLook` reaches outside its own closure for the agent's name, and a panel that
// throws there is a panel that shows nothing at all.
ok("it shows the colour the window wears", brw.includes("#1E9E6A"), brw);
ok("as a swatch, not as a hex code to decode", brw.includes("brwswatch"), brw);
ok("and says the title carries the agent's name", brw.includes("Daneel"), brw);
ok("with the separator it will actually see", brw.includes("\u00b7"), brw);

// An owner who turned the title half off must not be told it is on.
const off = await paintBrowser({
  ok: true, mode: "cdp", connected: true, browser: "Chrome/152", port: 9223,
  data_dir: "C:/h/profiles/daneel/chrome-debug", browser_found: true, shared_with: [],
  look: { hex: "#1E9E6A", labelling: false, separator: " \u00b7 " } });
ok("with the title half off it still shows the colour", off.includes("#1E9E6A"), off);
ok("but does not claim the name is in the title", !off.includes("barra de tareas"), off);
ok("and says so plainly", off.includes("desactivado"), off);

// An older server that does not send `look` must not break the panel.
const none = await paintBrowser({
  ok: true, mode: "cdp", connected: true, browser: "Chrome/152", port: 9223,
  data_dir: "C:/h/profiles/daneel/chrome-debug", browser_found: true, shared_with: [] });
ok("a reply with no look at all still paints", /suya y de nadie/.test(none), none);
ok("and simply says nothing about colours", !none.includes("brwswatch"), none);

brw = await paintBrowser({
  ok: true, mode: "cdp", connected: true, browser: "Chrome/152", port: 9222,
  data_dir: "C:/h/chrome-debug", browser_found: true, shared_with: ["default"] });
ok("a shared window is called out instead of reported healthy",
   brw.includes("Comparte ventana") && !/suya y de nadie/.test(brw), brw);
ok("it names who it is sharing with", brw.includes("default"), brw);
ok("and does not show the green tick over a broken feature", !brw.includes("\u2705"), brw);
ok("it says which button fixes it", brw.includes("Usar un navegador real"), brw);

brw = await paintBrowser({ ok: true, mode: "headless", browser_found: true, shared_with: [] });
ok("headless still reads as headless", brw.includes("invisible"), brw);

// The window is labelled from whatever the panel sends, so if this stops being sent the
// owner gets two identical blank Chromes and no way to tell which agent owns which.
CANNED["browser/status"] = { ok: true, mode: "headless", browser_found: true };
OL.goSec("habilidades", "daneel");
await new Promise((r) => setTimeout(r, 0));
CALLS.length = 0;
const btn = getEl("brwOn");
let clickErr = null;
try { btn.onclick.call(btn); } catch (e) { clickErr = e; }
await new Promise((r) => setTimeout(r, 0));
const enable = CALLS.filter((c) => c.route === "browser/enable");
ok("pressing 'use a real browser' asks the server to open one", !clickErr && enable.length === 1,
   clickErr ? clickErr.stack : JSON.stringify(CALLS.map((c) => c.route)));
ok("for the agent selected in the sidebar, and no other",
   enable.length === 1 && enable[0].body.profile === "daneel", JSON.stringify(enable));
ok("and tells it whose window it is, so the tab can say so",
   enable.length === 1 && enable[0].body.name === "Daneel", JSON.stringify(enable));

// ── version + updates ──────────────────────────────────────────────────────────
// The owner's complaint was "it does not update itself", and the machinery was fine —
// what was missing was any way to SEE it. So the states pinned here are the ones that
// answer that question on screen: what version am I on, is there a newer one, and is the
// thing that installs it even running.
console.log("\n=== the panel can answer 'am I up to date?' ===");
async function paintUpdate(reply) {
  CANNED["update/status"] = reply;
  CANNED["update/check"] = reply;
  CALLS.length = 0;
  OL.goSec("version", "default");
  await new Promise((r) => setTimeout(r, 0));
  return { box: getEl("updBox")._html, log: getEl("updLog")._html };
}
let upd = await paintUpdate({
  ok: true, current: "1.0.42", latest: "1.0.42", available: false,
  auto_update: true, supervisor_running: true, supervisor_known: true,
  rest_from: 18, rest_until: 24, rest_text: "entre las 18:00 y las 00:00" });
ok("it names the installed version", upd.box.includes("1.0.42"), upd.box);
ok("up to date reads as up to date", /Es la última/.test(upd.box), upd.box);
ok("and says when it would install one on its own",
   upd.box.includes("18:00") && /cuando nadie lo usa/.test(upd.box), upd.box);
ok("the sidebar shows the version too", getEl("verNum").textContent === "Olivaw v1.0.42",
   getEl("verNum").textContent);
ok("and no badge when there is nothing to install", getEl("verBadge").hidden === true);

upd = await paintUpdate({
  ok: true, current: "1.0.30", latest: "1.0.42", available: true,
  changelog: "Cada agente abre su propia ventana.", auto_update: true,
  supervisor_running: true, supervisor_known: true, rest_from: 18, rest_until: 24,
  rest_text: "entre las 18:00 y las 00:00" });
ok("a newer version is offered", /Hay una más nueva/.test(upd.box), upd.box);
ok("with what it actually contains", upd.box.includes("propia ventana"), upd.box);
ok("the sidebar badge appears", getEl("verBadge").hidden === false);
ok("and says which version it would install",
   getEl("verBadge").textContent === "Actualizar a 1.0.42", getEl("verBadge").textContent);

// The state that made the whole feature necessary: nothing is running, so nothing checks
// and nothing installs, however many times the owner presses.
upd = await paintUpdate({
  ok: true, current: "1.0.30", latest: "1.0.42", available: true, auto_update: true,
  supervisor_running: false, supervisor_known: true, rest_from: 4, rest_until: 7 });
ok("a stopped background service is named as the reason",
   /no se actualiza solo/.test(upd.box), upd.box);
ok("and it is not dressed up as healthy", !/✅ <b>Servicio/.test(upd.box), upd.box);

upd = await paintUpdate({
  ok: true, current: "1.0.30", latest: "", available: false, auto_update: true,
  error: "getaddrinfo failed", supervisor_running: true, supervisor_known: true });
ok("an offline machine says so instead of claiming to be current",
   /No pude preguntarle a GitHub/.test(upd.box), upd.box);
ok("and still shows the version it is on", upd.box.includes("1.0.30"), upd.box);

CANNED["update/status"] = { ok: true, current: "1.0.30", latest: "1.0.42", available: true,
                            auto_update: true, supervisor_running: true, supervisor_known: true };
OL.goSec("version", "default");
await new Promise((r) => setTimeout(r, 0));
CALLS.length = 0;
const updBtn = getEl("updNow");
let updErr = null;
try { updBtn.onclick.call(updBtn); } catch (e) { updErr = e; }
await new Promise((r) => setTimeout(r, 0));
ok("pressing 'update now' asks the server, once",
   !updErr && CALLS.filter((c) => c.route === "update/apply").length === 1,
   updErr ? updErr.stack : JSON.stringify(CALLS.map((c) => c.route)));
ok("and it is a machine-wide action, not one agent's",
   !CALLS.filter((c) => c.route === "update/apply")
      .some((c) => Object.prototype.hasOwnProperty.call(c.body, "profile")),
   JSON.stringify(CALLS));

// ── the SOS console keeps what it was told ─────────────────────────────────────
// Reported from a real machine: "once the response arrived, the message is deleted and the
// conversation is not saved". The server half was proven healthy first - the turn lands on
// disk, the session id is recorded, the listing returns it - so the loss is here, in the
// browser. finishLive() nulls LIVE (the only copy of the answer on screen) and then waits
// for rescue/conversation to hand back the persisted transcript. Any answer that call fails
// to give back takes the conversation with it.
// -- the three things the owner asked for -------------------------------------
console.log("\n=== opening Olivaw shows real progress, not one grey line ===");
{
  // The splash is driven by calls RESOLVING, not by a timer. That is the difference
  // between a slow machine looking busy and looking broken, and it is why this asserts
  // against the recorded calls rather than against elapsed time.
  const shell = fs.readFileSync(SHELL, "utf8");
  ok("the shell carries a boot splash", shell.includes('id="boot"'));
  ok("with a place for the steps", shell.includes('id="bootSteps"'));
  ok("the old single grey line is not the whole story any more",
     shell.includes("boot-mark") && shell.includes("boot-ring"), "no animated mark");
  ok("every step is a real check, named", OL.BOOT.steps.length >= 4,
     JSON.stringify(OL.BOOT.steps.map((s) => s.id)));
  const ids = OL.BOOT.steps.map((s) => s.id);
  ok("and they are the things it actually does",
     ids.includes("state") && ids.includes("agents") && ids.includes("brain") &&
     ids.includes("conn"), JSON.stringify(ids));
  // boot() ran at load; by now every canned call has resolved.
  ok("all of them ticked off", OL.BOOT.at === OL.BOOT.steps.length,
     OL.BOOT.at + "/" + OL.BOOT.steps.length);
  const li = getEl("bootSteps")._html;
  ok("the list renders one row per check", (li.match(/<li/g) || []).length === OL.BOOT.steps.length, li);
  ok("finished rows are marked done", li.includes('class="done"'), li);

  ok("and the splash is dismissed once it is up", OL.BOOT.done === true);
  // The teardown is on a timer (a minimum on screen, then the fade), so wait for it
  // rather than assuming it already ran - and cap the wait so a regression fails the
  // assertion instead of hanging the suite.
  const b = getEl("boot");
  for (let i = 0; i < 60 && !b._removed; i++) await new Promise((r) => setTimeout(r, 50));
  ok("it fades rather than vanishing mid-frame", b._cls.has("gone"), [...b._cls]);
  // Hiding is not enough: it covers the whole viewport, so a transition that never fires
  // would leave an invisible sheet swallowing every click on the console underneath.
  ok("and it is taken OUT of the page, not just hidden", b._removed === true,
     "still in the document");
}

console.log("\n=== the splash cannot outlive the thing it is waiting for ===");
{
  const src = fs.readFileSync(APP, "utf8");
  ok("a stalled check still ends it", /BOOT_MAX_MS/.test(src) &&
     /setTimeout\(bootDone, BOOT_MAX_MS\)/.test(src), "no ceiling on the splash");
  ok("a failed call marks its step instead of hanging on it",
     /bootStep\("brain", true\)/.test(src) && /bootStep\("conn", true\)/.test(src), src.slice(0, 0));
  ok("and a server that never answers takes the splash away before the error",
     /BOOT\.done = false;\s*\n\s*bootDone\(\);/.test(src),
     "the error page would render under a cheerful animation");
  ok("a machine with no agents skips the checks that do not apply",
     /if \(!hasAnyAgent\(\)\) \{ bootStep\("brain"\); bootStep\("conn"\); bootDone\(\); return; \}/.test(src));
  const css = fs.readFileSync(path.join(ROOT, "src", "wizard", "web", "app.css"), "utf8");
  ok("someone who asked for less motion gets the state without the spinning",
     /@media \(prefers-reduced-motion: reduce\)\{[\s\S]*?\.boot-ring,\.boot-o/.test(css),
     "no reduced-motion rule for the splash");
  ok("a failed step is shown, not quietly ticked", /li\.bad \.boot-tick/.test(css));
  for (const cls of ["boot", "boot-mark", "boot-ring", "boot-o", "boot-steps", "boot-tick"]) {
    ok("." + cls + " is styled", css.includes("." + cls), "missing from app.css");
  }
}

console.log("\n=== the dashboard leads with the brain's login ===");
CALLS.length = 0;
OL.goSec("panel");
await new Promise((r) => setTimeout(r, 0));
{
  const pane = getEl("panel")._html;
  ok("it asks for the whole machine in one call",
     CALLS.some((c) => c.route === "dashboard"), CALLS.map((c) => c.route).join(","));
  const dash = CALLS.filter((c) => c.route === "dashboard");
  ok("fast first so it paints at once, then the real one",
     dash.length >= 2 && dash[0].body.fast === true && !dash[1].body.fast,
     JSON.stringify(dash.map((c) => c.body)));
  ok("it has a place for the alert above everything", pane.includes('id="dashAlert"'));
  const alert = htmlOf("dashAlert");
  // An expired brain silences every agent at once. It must be impossible to miss, and it
  // must say what the button will do - not just that something is wrong.
  ok("an expired session raises a real alert", alert.includes("callout err"), alert);
  ok("it says the agents cannot think", /no pueden pensar/i.test(alert), alert);
  ok("and it tells the owner what happens when they click",
     /navegador/i.test(alert) && /compruebo/i.test(alert), alert);
  const card = htmlOf("dashSession");
  ok("the session card names the brain", card.includes("Claude Code"), card);
  ok("and the account it is signed in as", card.includes("walt@example.com"), card);
  ok("the button is primary when a login is actually needed",
     /id="dashLogin"/.test(card) && /btn-primary[^"]*" id="dashLogin"/.test(card), card);
  const grid = htmlOf("dashAgents");
  ok("every agent is on the dashboard",
     grid.includes("Agente principal") && grid.includes("Daneel"), grid.slice(0, 300));
  ok("each one shows its channels at a glance",
     (grid.match(/class="chchip"/g) || []).length === 3, grid.slice(0, 400));
  ok("a paused agent looks different from a running one",
     grid.includes("dot-ok") && grid.includes("dot-off"), grid.slice(0, 400));
  const mach = htmlOf("dashMachine");
  ok("the machine's own state is there too",
     mach.includes("vigilante") && mach.includes("1.0.49"), mach);
}

console.log("\n=== one click: log in, then PROVE it works again ===");
{
  CALLS.length = 0;
  OL.startLogin();
  // Read the box BEFORE awaiting: startLogin sets this synchronously, and the poll then
  // correctly replaces it within a microtask. Asserting after an await was testing which
  // message won a race, not that the owner is told what to do.
  const box = htmlOf("dashLoginBox");
  ok("and says what to do while it is open", /Term[ií]nalo/.test(box), box);
  await new Promise((r) => setTimeout(r, 0));
  ok("clicking starts the brain's own sign-in",
     CALLS.some((c) => c.route === "session/login"), CALLS.map((c) => c.route).join(","));
  // The poll is shallow while the owner is still typing; the expensive end-to-end turn
  // runs once, after the session looks good. Both are asserted because doing only the
  // cheap one would report success without evidence.
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 10));
  const verifies = CALLS.filter((c) => c.route === "session/verify");
  ok("it waits for the login by asking, not by guessing", verifies.length >= 1,
     JSON.stringify(CALLS.map((c) => c.route)));
  ok("the waiting check is the cheap one", verifies[0] && verifies[0].body.deep === false,
     JSON.stringify(verifies[0] && verifies[0].body));
  ok("and once signed in it runs the real end-to-end test",
     verifies.some((c) => c.body.deep === true), JSON.stringify(verifies.map((c) => c.body)));
  const after = htmlOf("dashLoginBox");
  ok("then it says so, in the owner's words",
     /volvi[oó] a responder/.test(after), after);
}

console.log("\n=== the agent's page says how it is reachable, without being asked ===");
CALLS.length = 0;
OL.goSec("home", "default");
await new Promise((r) => setTimeout(r, 0));
{
  const home = getEl("panel")._html;
  ok("there is a 'how they talk to it' card", home.includes('id="connCard"'), home.slice(0, 200));
  const routes = CALLS.map((c) => c.route);
  ok("it asks the server for the connection state", routes.includes("connections/status"));
  // Two passes: local state paints at once, then Telegram is asked for real. A single slow
  // call would leave the card saying "Comprobando..." for as long as the network takes.
  const conn = CALLS.filter((c) => c.route === "connections/status");
  ok("first pass is the fast one, so the card paints immediately",
     conn.length >= 1 && conn[0].body.fast === true, JSON.stringify(conn.map((c) => c.body)));
  ok("and a second pass measures Telegram for real",
     conn.length >= 2 && !conn[1].body.fast, JSON.stringify(conn.map((c) => c.body)));
  const card = htmlOf("connCard");
  ok("every channel is listed with a state dot",
     (card.match(/class="cdot/g) || []).length === 4, card.slice(0, 300));
  ok("Telegram's real state is shown, not just a button", card.includes("@mi_bot"), card);
  ok("WhatsApp says how many numbers are connected", card.includes("1 de 2"), card);
  ok("the brain is named from what the server detected, not hardcoded",
     card.includes("Codex") && !card.includes("Claude"), card);
  ok("each row links to the page that fixes it", card.includes('data-goto="whatsapp"'), card);
}

// ── and something can be DONE about it from here ───────────────────────────────
// The card reported and stopped. One agent on this machine lost Telegram while the other
// six kept it: there was no button in Olivaw that put it back, no account of what was
// wrong, and the nearest thing on the agent's page was "Pausar" - which writes
// enabled=false and is not a repair. The case below is that failure exactly: Telegram
// answering 502 for one bot, with the gateway up and the token good.
console.log("\n=== a channel that stopped can be diagnosed and reconnected from the agent ===");
{
  const BASE = CANNED["connections/status"];
  const DOWN = JSON.parse(JSON.stringify(BASE));
  DOWN.telegram = {
    ok: false, state: "telegram_down", bot: "", has_token: true, has_owner: true,
    has_home: true, api_up: true, gateway_running: null,
    detail: "Telegram respondio Bad Gateway (error 502) al preguntarle por este bot.",
  };
  DOWN.whatsapp.numbers[0].live = null;
  DOWN.whatsapp.numbers[0].connected = false;
  DOWN.whatsapp.probed = 1;
  DOWN.whatsapp.live_count = 0;
  DOWN.channels = [
    // Verbatim from telegram.detail, which is what the server's _headline does: one
    // sentence, one source, so the row and the report cannot disagree about the same bot.
    { icon: "TG", label: "Telegram", state: "warn", detail: DOWN.telegram.detail },
    { icon: "WA", label: "WhatsApp", state: "warn", detail: "vinculado, sin conexion" },
    { icon: "UI", label: "Desde esta pantalla", state: "ok", detail: "Listo" },
    { icon: "BR", label: "Codex", state: "ok", detail: "Codex es el cerebro" },
  ];
  CANNED["connections/status"] = DOWN;
  CANNED["connections/reconnect"] = {
    ok: true, running: true, restarted_cleanly: true, profile: "daneel",
    steps: "stop: ok | start: ok",
    detail: "El motor volvio a arrancar, pero Telegram sigue sin conectar.",
    report: DOWN,
  };
  CANNED["connections/logs"] = {
    ok: true, total: 2, files: ["gateway.log"], lines: [
      { ts: "2026-11-18 20:33:16", level: "WARNING", logger: "Telegram",
        text: "Connect attempt 1/8 failed: Bad Gateway" },
      { ts: "2026-11-18 20:33:27", level: "ERROR", logger: "motor",
        text: "Reconnect telegram error: timed out after 30s" },
    ],
  };

  CALLS.length = 0;
  OL.goSec("home", "daneel");
  await new Promise((r) => setTimeout(r, 0));
  const card0 = getEl("connCard");
  ok("the card carries a reconnect button without opening anything",
     htmlOf("connCard").includes('data-conn="reconnect"'), htmlOf("connCard"));

  const more = card0.querySelectorAll('[data-row="Telegram"]')[0];
  ok("and each channel opens into its own report", !!more, htmlOf("connCard"));
  more.onclick();
  const open = htmlOf("connCard");
  ok("the report says what Telegram itself answered", open.includes("Bad Gateway"), open);
  // The one sentence that matters most. BotFather invalidates the old token the moment it
  // issues the next, so "just make a new token" against a bot Telegram is merely unwell
  // about destroys the working credential and changes nothing.
  ok("it tells the owner NOT to regenerate a good token",
     /no generes un token nuevo/i.test(open), open);
  ok("it reports that Telegram is reachable from this computer",
     /responde/.test(open) && open.includes("Telegram desde este equipo"), open);
  ok("the owner's lock is reported in the same place", /solo t[uú] puedes/i.test(open), open);

  CALLS.length = 0;
  getEl("connCard").querySelectorAll('[data-conn="logs"]')[0].onclick();
  await new Promise((r) => setTimeout(r, 0));
  ok("the gateway's own words can be read without leaving Olivaw",
     CALLS.some((c) => c.route === "connections/logs"), JSON.stringify(CALLS));
  const logged = htmlOf("connCard");
  ok("and they are shown in the panel", logged.includes("Connect attempt 1/8 failed"), logged);
  ok("asking for the log asks only about this agent",
     CALLS.filter((c) => c.route === "connections/logs").every((c) => c.body.profile === "daneel"),
     JSON.stringify(CALLS));

  CALLS.length = 0;
  getEl("connCard").querySelectorAll('[data-conn="reconnect"]')[0].onclick();
  await new Promise((r) => setTimeout(r, 0));
  const recon = CALLS.filter((c) => c.route === "connections/reconnect");
  ok("reconnecting restarts THIS agent", recon.length === 1 && recon[0].body.profile === "daneel",
     JSON.stringify(CALLS.map((c) => c.route + ":" + JSON.stringify(c.body))));
  ok("it does not reach for pause/resume to do it",
     !CALLS.some((c) => c.route === "agent/action"), JSON.stringify(CALLS.map((c) => c.route)));
  // The restart worked and the channel did not come back. Reporting that as success is how
  // an owner walks away from an agent that still cannot hear anyone.
  const pill = htmlOf("connPill") + " " + (getEl("connPill") || {}).className;
  ok("a restart that did not fix the channel does not report success",
     /sigue sin conectar/i.test(pill) && /err/.test((getEl("connPill") || {}).className || ""),
     pill);

  // WhatsApp's own version of the same lie: creds.json on disk says "linked" forever, so a
  // number whose connection is down used to read as connected.
  getEl("connCard").querySelectorAll('[data-row="WhatsApp"]')[0].onclick();
  const wopen = htmlOf("connCard");
  ok("a number that is paired but not connected says exactly that",
     /sin conexi[oó]n ahora/i.test(wopen), wopen);
  ok("and it says the phone does not need to scan anything again",
     /no hace falta volver a escanear/i.test(wopen), wopen);

  CANNED["connections/status"] = BASE;
  delete CANNED["connections/reconnect"];
  delete CANNED["connections/logs"];
  OL.goSec("home", "default");
  await new Promise((r) => setTimeout(r, 0));
}

// ── messages sent in a row ─────────────────────────────────────────────────────
// Three short messages typed a few seconds apart are one thought. The agent used to start
// on the first, get interrupted by the second, and say "⚡ Interrupting current task".
console.log("\n=== messages sent in a row: the setting is on the agent's own page ===");
{
  CANNED["grouping/get"] = { ok: true, grouping: true, group_seconds: 12,
                             hermes_pending: [], installed: true, enabled: true };
  CANNED["grouping/set"] = { ok: true, restart: true, seconds: 20,
                             detail: "Listo. Lo aplica en cuanto el agente esté libre." };
  CALLS.length = 0;
  OL.goSec("gasto", "daneel");
  await new Promise((r) => setTimeout(r, 0));
  const asked = CALLS.filter((c) => c.route === "grouping/get");
  ok("the page asks for THIS agent's setting",
     asked.length === 1 && asked[0].body.profile === "daneel", JSON.stringify(asked));
  const box = htmlOf("grpBox");
  ok("it says it is on, with its window", /id="grpOn" checked/.test(box) &&
     /id="grpSecs"[^>]*value="12"/.test(box), box);
  ok("and says plainly where the wait applies", /aplica en Telegram/.test(box), box);

  // The stub DOM does not derive `checked` from markup for id lookups (a browser does);
  // the assertion above already proved the markup says checked.
  getEl("grpOn").checked = true;
  getEl("grpSecs").value = "20";
  CALLS.length = 0;
  getEl("grpSave").onclick.call(getEl("grpSave"));
  await new Promise((r) => setTimeout(r, 0));
  const saved = CALLS.filter((c) => c.route === "grouping/set");
  ok("saving sends the new window for this agent",
     saved.length === 1 && saved[0].body.seconds === 20 && saved[0].body.profile === "daneel",
     JSON.stringify(saved));

  // Off is a 0, not a missing field: the server must be told to undo steer mode too.
  OL.goSec("gasto", "daneel");
  await new Promise((r) => setTimeout(r, 0));
  getEl("grpOn").checked = false;
  CALLS.length = 0;
  getEl("grpSave").onclick.call(getEl("grpSave"));
  await new Promise((r) => setTimeout(r, 0));
  const off = CALLS.filter((c) => c.route === "grouping/set");
  ok("switching it off sends seconds: 0", off.length === 1 && off[0].body.seconds === 0,
     JSON.stringify(off));
  delete CANNED["grouping/get"];
  delete CANNED["grouping/set"];
}

// ── when the plan runs out ─────────────────────────────────────────────────────
// The agent says it in the chat and comes back to the task by itself. The console shows
// the same promise: the switch, the pause, and each continuation - cancellable.
console.log("\n=== a usage limit: the pause and its promises are visible, and cancellable ===");
{
  CANNED["limits/get"] = {
    ok: true, auto_continue: true,
    paused: { kind: "5h", when: "hoy a las 10:30 p. m.", raw: "You've hit your 5-hour limit" },
    pending: [{ session_key: "agent:main:telegram:dm:81", platform: "telegram",
                chat: "Walt", attempts: 1, when: "hoy a las 10:30 p. m." }],
  };
  CALLS.length = 0;
  OL.goSec("gasto", "daneel");
  await new Promise((r) => setTimeout(r, 0));
  const asked = CALLS.filter((c) => c.route === "limits/get");
  ok("the page asks about THIS agent",
     asked.length === 1 && asked[0].body.profile === "daneel", JSON.stringify(asked));
  const box = htmlOf("limBox");
  ok("it says the agent is paused right now, and until when",
     /en pausa/i.test(box) && box.includes("10:30 p. m."), box);
  ok("it lists the task it will come back to", box.includes("Walt") &&
     box.includes('data-limcancel="agent:main:telegram:dm:81"'), box);
  ok("with the switch on", /id="limAuto" checked/.test(box), box);

  CALLS.length = 0;
  getEl("limBox").querySelectorAll('[data-limcancel]')[0].onclick();
  await new Promise((r) => setTimeout(r, 0));
  const cancel = CALLS.filter((c) => c.route === "limits/cancel");
  ok("cancelling sends that continuation, for this agent",
     cancel.length === 1 && cancel[0].body.session_key === "agent:main:telegram:dm:81" &&
     cancel[0].body.profile === "daneel", JSON.stringify(cancel));
  ok("and the card is re-read afterwards", CALLS.some((c) => c.route === "limits/get"));

  OL.goSec("gasto", "daneel");
  await new Promise((r) => setTimeout(r, 0));
  getEl("limAuto").checked = false;
  CALLS.length = 0;
  getEl("limAuto").onchange();
  await new Promise((r) => setTimeout(r, 0));
  const off = CALLS.filter((c) => c.route === "limits/set");
  ok("switching it off is saved", off.length === 1 && off[0].body.auto_continue === false,
     JSON.stringify(off));
  delete CANNED["limits/get"];

  // The dashboard: one glance must show which agent is out of quota and when it is back.
  const dash = JSON.parse(JSON.stringify(CANNED.dashboard));
  dash.agents = [Object.assign({}, dash.agents && dash.agents[0] || {}, {
    slug: "default", name: "Agente principal", is_default: true, gateway_running: true,
    bridge_up: true, channels: [],
    paused: { kind: "5h", when: "hoy a las 10:30 p. m." } })];
  const real = CANNED.dashboard;
  CANNED.dashboard = dash;
  OL.goSec("panel");
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  const cards = htmlOf("dashAgents");
  ok("the dashboard card says the agent is paused and when it is back",
     /En pausa por su l[ií]mite/.test(cards) && cards.includes("10:30 p. m."), cards);
  CANNED.dashboard = real;
}

// ── the GitHub backup ──────────────────────────────────────────────────────────
// The first thing that sends an agent's files to a third party: the page leads with what
// never leaves, every agent starts off, and the token never sits in the page.
console.log("\n=== the GitHub backup: login, then agent by agent ===");
{
  CANNED["backup/status"] = { ok: true, linked: false, app: true, hour: 3, account: {},
                              agents: {}, targets: [] };
  CANNED["backup/login/start"] = { ok: true, flow: "f1", user_code: "ABCD-1234",
                                   verification_uri: "https://github.com/login/device" };
  CALLS.length = 0;
  OL.goSec("respaldo", "default");
  await new Promise((r) => setTimeout(r, 0));
  const page = getEl("panel")._html;
  ok("the page says first what never leaves this computer",
     /nunca sale/.test(page) && page.includes(".env") && /privados/.test(page), page.slice(0, 400));
  const acct = htmlOf("bkAccount");
  ok("not linked: a 'log in with GitHub' button", acct.includes('id="bkLogin"'), acct);
  ok("and a token as the fallback", acct.includes('id="bkToken"') &&
     acct.includes('type="password"'), acct);
  CALLS.length = 0;
  getEl("bkLogin").onclick();
  await new Promise((r) => setTimeout(r, 0));
  ok("pressing it asks for a device code", CALLS.some((c) => c.route === "backup/login/start"));
  ok("and shows the code to type on github.com", htmlOf("bkCode").includes("ABCD-1234") &&
     htmlOf("bkCode").includes("github.com/login/device"), htmlOf("bkCode"));
  clearTimeout(OL.BK && OL.BK.timer);

  CANNED["backup/status"] = { ok: true, linked: false, app: false, hour: 3, account: {},
                              agents: {}, targets: [] };
  OL.goSec("respaldo", "default");
  await new Promise((r) => setTimeout(r, 0));
  const noapp = htmlOf("bkAccount");
  ok("with no app configured, the token form is the one shown, open",
     !noapp.includes('id="bkLogin"') && /<details[^>]*open/.test(noapp), noapp);
  getEl("bkToken").value = "ghp_secret_value_1234567890abcdef";
  CALLS.length = 0;
  CANNED["backup/token"] = { ok: true, detail: "Conectado a GitHub como walt." };
  getEl("bkTokenSave").onclick.call(getEl("bkTokenSave"));
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  const sent = CALLS.filter((c) => c.route === "backup/token");
  ok("the pasted token is sent once", sent.length === 1 &&
     sent[0].body.token === "ghp_secret_value_1234567890abcdef", JSON.stringify(sent));
  ok("and wiped from the page afterwards", getEl("bkToken").value === "");

  CANNED["backup/status"] = {
    ok: true, linked: true, app: true, hour: 3, account: { login: "walt", via: "app" },
    agents: { heraldo: { enabled: true, repo: "walt/olivaw-heraldo", last_ok: 1797400000,
                         last_commit: "abc1234" } },
    targets: [{ slug: "default", workspace: "C:/ws/main", repo_default: "olivaw-default" },
              { slug: "heraldo", workspace: "C:/ws/heraldo", repo_default: "olivaw-heraldo" }] };
  CALLS.length = 0;
  OL.goSec("respaldo", "default");
  await new Promise((r) => setTimeout(r, 0));
  ok("linked: it names the account", htmlOf("bkAccount").includes("walt"), htmlOf("bkAccount"));
  const ag = htmlOf("bkAgents");
  ok("every agent is listed, and one not turned on is OFF",
     ag.includes('data-bkon="default"') && !/data-bkon="default" checked/.test(ag), ag);
  ok("an agent turned on shows its private repository and last backup",
     /data-bkon="heraldo" checked/.test(ag) && ag.includes("walt/olivaw-heraldo") &&
     ag.includes("abc1234"), ag);
  ok("and the folder that is backed up", ag.includes("C:/ws/heraldo"), ag);
  const cbs = getEl("bkAgents").querySelectorAll('[data-bkon="default"]');
  cbs[0].checked = true;
  CALLS.length = 0;
  cbs[0].onchange();
  await new Promise((r) => setTimeout(r, 0));
  const en = CALLS.filter((c) => c.route === "backup/enable");
  ok("turning one on asks the server to create its repository",
     en.length === 1 && en[0].body.slug === "default" && en[0].body.on === true, JSON.stringify(en));
  CALLS.length = 0;
  getEl("bkAgents").querySelectorAll('[data-bkrun="heraldo"]')[0].onclick();
  await new Promise((r) => setTimeout(r, 0));
  ok("'Respaldar ahora' starts that agent's backup",
     CALLS.some((c) => c.route === "backup/run" && c.body.slug === "heraldo"),
     JSON.stringify(CALLS.map((c) => c.route)));
  for (const k of ["backup/status", "backup/login/start", "backup/token"]) delete CANNED[k];
}

console.log("\n=== WhatsApp is a page you manage, with every number's state on it ===");
CALLS.length = 0;
OL.goSec("whatsapp", "daneel");
await new Promise((r) => setTimeout(r, 0));
{
  const wa = getEl("panel")._html;
  ok("the panel exists for the selected agent", wa.includes('id="waState"'));
  ok("it asks only about THAT agent",
     CALLS.every((c) => !Object.prototype.hasOwnProperty.call(c.body, "profile") ||
                        c.body.profile === "daneel"),
     JSON.stringify(CALLS.map((c) => [c.route, c.body.profile])));
  const st = htmlOf("waState");
  ok("both numbers are listed",
     st.includes("Numero principal") && st.includes("Ventas"), st.slice(0, 400));
  ok("the connected one and the pending one look different",
     st.includes("dot-ok") && st.includes("dot-warn"), st.slice(0, 400));
  ok("the main line is marked", /principal<\/span>/.test(st), st.slice(0, 400));
  ok("each number offers its own QR",
     (st.match(/data-wa="qr"/g) || []).length === 2, st.slice(0, 400));
  ok("the built-in number cannot be removed, the extra one can",
     (st.match(/data-wa="del"/g) || []).length === 1, st.slice(0, 400));
  ok("and there is a way to add another line", wa.includes('id="nmAdd"'));
  ok("adding one explains it is the same agent",
     /misma personalidad|mismo<\/b> agente/.test(wa), wa.slice(0, 900));
}

console.log("\n=== the QR is asked for BY NUMBER, not 'whichever log is newest' ===");
CALLS.length = 0;
{
  const btn = [...htmlOf("waState").matchAll(/data-wa="qr" data-slug="([a-z]+)"/g)]
    .map((m) => m[1]);
  ok("the buttons carry the number they belong to",
     btn.includes("principal") && btn.includes("ventas"), JSON.stringify(btn));
  OL.showQr("daneel", "ventas");
  const qrCall = CALLS.find((c) => c.route === "channel/whatsapp-qr");
  ok("asking for a QR names the line", qrCall && qrCall.body.number === "ventas",
     JSON.stringify(qrCall && qrCall.body));
  ok("and the agent too", qrCall && qrCall.body.profile === "daneel",
     JSON.stringify(qrCall && qrCall.body));
}

console.log("\n=== talking to the agent from the screen ===");
CALLS.length = 0;
OL.goSec("hablar", "default");
await new Promise((r) => setTimeout(r, 0));
{
  const tk = getEl("panel")._html;
  ok("there is a chat box", tk.includes('id="tkInput"') && tk.includes('id="tkSend"'));
  ok("it asks whether it is available", CALLS.some((c) => c.route === "talk/status"));
  ok("being ready opens a conversation", CALLS.some((c) => c.route === "talk/new"));
  const st = htmlOf("tkState");
  ok("it says it listens only on this machine", st.includes("127.0.0.1"), st);
  OL.TALK.sid = "sess-1";
  OL.TALK.ready = true;
  getEl("tkInput").value = "hola";
  CALLS.length = 0;
  OL.sendTalk();
  const sent = CALLS.find((c) => c.route === "talk/send");
  ok("sending reaches the agent, with the session",
     sent && sent.body.session_id === "sess-1", JSON.stringify(sent && sent.body));
  ok("and the message is what was typed", sent && sent.body.text === "hola");
  ok("the input is cleared so the message is not sent twice", getEl("tkInput").value === "");
  await new Promise((r) => setTimeout(r, 0));
  const log = htmlOf("tkLog");
  ok("the question stays on screen", log.includes("hola"), log);
  ok("and the answer arrives next to it", log.includes("Hola, soy tu agente"), log);
}

console.log("\n=== the chat carries files, both ways ===");
{
  const tk = getEl("panel")._html;
  ok("there is a way to attach one", tk.includes('id="tkClip"') && tk.includes('id="tkPick"'));
  ok("and the page says so in words, including that the agent can send them back",
     /arrastra|Arr\u00e1strale/i.test(tk) && /mandarte archivos/i.test(tk), tk.slice(0, 200));

  // What is attached but not yet sent: on screen, and removable.
  OL.TALK.files = [{ name: "informe.pdf", size: 1234, human: "1.2 KB", kind: "file",
                     data: "data:application/pdf;base64,aGk=" }];
  OL.tkChips();
  let chips = htmlOf("tkChips");
  ok("an attached file is shown before it is sent", chips.includes("informe.pdf"), chips);
  ok("and can be taken off again", chips.includes('id="tkx0"'), chips);
  getEl("tkx0").onclick();
  ok("taking it off really removes it", OL.TALK.files.length === 0 &&
     !htmlOf("tkChips").includes("informe.pdf"));

  // Picking a file reads it in the browser and stages it - nothing is uploaded yet.
  CALLS.length = 0;
  OL.tkAdd([{ name: "foto.png", size: 9, type: "image/png", _bytes: "abc" }]);
  await new Promise((r) => setTimeout(r, 0));
  ok("picking a file stages it without touching the server",
     OL.TALK.files.length === 1 && !CALLS.length, JSON.stringify(CALLS));
  ok("and it knows an image is an image", OL.TALK.files[0].kind === "image");

  // Sending: the file is uploaded first, and the turn names the ID it got back.
  CALLS.length = 0;
  OL.TALK.sid = "sess-1";
  OL.TALK.ready = true;
  OL.TALK.busy = false;
  getEl("tkInput").value = "mira esto";
  OL.sendTalk();
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  const up = CALLS.find((c) => c.route === "talk/attach");
  ok("the file is uploaded before the turn", !!up, JSON.stringify(CALLS.map((c) => c.route)));
  // null IS the main agent here - targetProfile() returns it so the server runs `hermes`
  // with no --profile. The real question is whether it FOLLOWS the sidebar, asked below.
  ok("the main agent's chat uploads as the main agent", up && up.body.profile === null,
     JSON.stringify(up && up.body.profile));
  ok("with its name and its bytes", up && up.body.name === "foto.png" &&
     /^data:image\/png;base64,/.test(up.body.data || ""), JSON.stringify(up && up.body.name));
  const sent = CALLS.find((c) => c.route === "talk/send");
  ok("and the turn carries the id, never a path",
     sent && JSON.stringify(sent.body.files) === '["up-1"]' &&
     !/[A-Za-z]:[\\/]/.test(JSON.stringify(sent.body.files)), JSON.stringify(sent && sent.body.files));
  ok("the staged list is emptied so the next message does not resend it",
     OL.TALK.files.length === 0);
  ok("her own message shows the thumbnail straight away",
     htmlOf("tkLog").includes('<img class="bubimg" src="data:image/png'), htmlOf("tkLog"));

  // Coming back: an image is shown, a file is a button, a refused one is named.
  CANNED["talk/send"] = { ok: true, session_id: "sess-1", reply: "Aqu\u00ed lo tienes.",
    files: [{ kind: "image", name: "grafica.png", human: "12 KB",
              data_url: "data:image/png;base64,AAAA" },
            { kind: "file", name: "informe.docx", human: "2 KB", id: "g1" },
            { kind: "file", name: "enorme.zip", human: "60 MB", folder: "C:/ws/main" }] };
  OL.TALK.busy = false;
  getEl("tkInput").value = "p\u00e1samelo";
  CALLS.length = 0;
  OL.sendTalk();
  await new Promise((r) => setTimeout(r, 0));
  const log = htmlOf("tkLog");
  ok("an image the agent sends is shown, not pasted as base64 text",
     log.includes('<img class="bubimg" src="data:image/png;base64,AAAA"') &&
     !log.includes("&lt;img"), log.slice(-300));
  ok("a file the agent sends is a button", /class="bubfile" id="tkd\d+"/.test(log), log.slice(-400));
  ok("one it will not hand over is still named, with where it is",
     log.includes("enorme.zip") && log.includes("C:/ws/main"), log.slice(-400));
  ok("the sentence survives next to them", log.includes("Aqu\u00ed lo tienes"), log.slice(-300));

  // The button downloads.
  const btn = (log.match(/id="(tkd\d+)"/) || [])[1];
  CALLS.length = 0;
  CREATED.length = 0;
  CLICKED.length = 0;
  getEl(btn).onclick();
  await new Promise((r) => setTimeout(r, 0));
  const grab = CALLS.find((c) => c.route === "talk/file");
  ok("pressing it asks for that file by its id", grab && grab.body.id === "g1",
     JSON.stringify(grab && grab.body));
  ok("and the browser is handed something to save, under its own name",
     CREATED.length && CREATED[CREATED.length - 1].download === "informe.docx",
     JSON.stringify(CREATED.map((c) => c.download)));
  ok("by clicking it, which is what actually starts the download", CLICKED.length > 0);

  CANNED["talk/send"] = { ok: true, reply: "Hola, soy tu agente.", session_id: "sess-1" };

  // An attachment goes into the folder of the agent whose chat it is. Dropping a client's
  // contract on Daneel's chat and having it land in the main agent's workspace would hand
  // it to an agent the owner never showed it to.
  OL.goSec("hablar", "daneel");
  await new Promise((r) => setTimeout(r, 0));
  OL.TALK.sid = "sess-1";
  OL.TALK.ready = true;
  OL.TALK.busy = false;
  OL.TALK.files = [{ name: "contrato.pdf", size: 3, human: "3 B", kind: "file",
                     data: "data:application/pdf;base64,aGk=" }];
  CALLS.length = 0;
  OL.sendTalk();
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  const up2 = CALLS.find((c) => c.route === "talk/attach");
  ok("an attachment lands in the folder of the agent whose chat it is",
     up2 && up2.body.profile === "daneel", JSON.stringify(up2 && up2.body.profile));
  const sent2 = CALLS.find((c) => c.route === "talk/send");
  ok("and so does the turn that mentions it", sent2 && sent2.body.profile === "daneel",
     JSON.stringify(sent2 && sent2.body.profile));

  // Pressing Enviar before a conversation exists opens one - it must not also throw away
  // the file she just attached, which is all she would see happen.
  OL.TALK.sid = "";
  OL.TALK.busy = false;
  OL.TALK.files = [{ name: "no me pierdas.pdf", size: 3, human: "3 B", kind: "file",
                     data: "data:application/pdf;base64,aGk=" }];
  OL.sendTalk();
  await new Promise((r) => setTimeout(r, 0));
  ok("opening a conversation keeps what was already attached",
     OL.TALK.files.length === 1, JSON.stringify(OL.TALK.files));
  // Starting over, on the other hand, is exactly the moment to drop it.
  getEl("tkNew").onclick();
  ok("but 'empezar de cero' does drop it", OL.TALK.files.length === 0);
}

console.log("\n=== the new panels have the styles they render against ===");
{
  // A class the CSS does not define renders as an unstyled div - which for a status dot
  // means an invisible one, i.e. exactly the "I cannot see whether it is connected" this
  // work exists to fix. So the classes the panels emit are checked against the stylesheet.
  for (const cls of ["cdot", "dot-ok", "dot-warn", "dot-off", "dot-wait", "connlist",
                     "walist", "cdet", "clink", "qrbox", "chatlog", "bub", "btn-xs",
                     "dashgrid", "dashcard", "chchips", "chchip",
                     "bubfiles", "bubimg", "bubfile", "tkchips", "tkchip", "tkx",
                     "tkbar"]) {
    ok("." + cls + " is defined", CSS.includes("." + cls), "missing from app.css");
  }
  ok("the waiting dot animates, so 'checking' cannot be mistaken for 'off'",
     /\.dot-wait\{[^}]*animation/.test(CSS),
     CSS.slice(CSS.indexOf(".dot-wait"), CSS.indexOf(".dot-wait") + 120));
  // Block-drawing QR: too much line-height and the squares stop touching, and a phone
  // cannot read the code.
  ok("the QR keeps its squares touching", /\.qr\{line-height:1/.test(CSS));
  ok("and shrinks on a narrow screen rather than overflowing",
     /@media\(max-width:520px\)\{ \.qr\{font-size:7px\} \}/.test(CSS));
  ok("the chat log scrolls instead of pushing the page down",
     /\.chatlog\{[^}]*overflow-y:auto/.test(CSS));
  ok("the two sides of the conversation are told apart",
     CSS.includes(".bub.me") && CSS.includes(".bub.them"));
  // Every colour here comes from the existing tokens, so dark mode needs no second set.
  ok("the states use the shared colour tokens, not hardcoded hex",
     !/\.dot-(ok|warn)\{[^}]*#[0-9a-f]{3,6}/i.test(CSS), "hardcoded colour in a state dot");
}

console.log("\n=== the SOS console does not lose what it just showed you ===");
let SOS_TURNS = [];
let SOS_CONV_OK = true;
CANNED["rescue/context"] = { ok: true, version: "1.0.44", brain: "Claude Code",
                             engine: "claude" };
CANNED["rescue/conversations"] = { ok: true, conversations: [] };
const realFetch = global.fetch;
global.fetch = (url, opt) => {
  const route = String(url).replace(/^\/api\//, "");
  let body = {};
  try { body = JSON.parse((opt && opt.body) || "{}"); } catch (e) { /* keep {} */ }
  if (route === "rescue/start") {
    CALLS.push({ route, body });
    return Promise.resolve({ json: () => Promise.resolve({
      ok: true, job_id: "job1", conversation_id: "aabbccddeeff0011",
      title: body.question.slice(0, 30), engine: "claude", brain: "Claude Code",
      mode: "diagnose" }) });
  }
  if (route === "rescue/poll") {
    CALLS.push({ route, body });
    // The turn is persisted by the time the job reports done - that is what the server
    // does in its finally, and it was verified against the real store.
    SOS_TURNS = [{ ts: 1, question: "por que falla mi agente", mode: "diagnose",
                   reply: "Esta es la respuesta.", events: [] }];
    return Promise.resolve({ json: () => Promise.resolve({
      ok: true, events: [{ kind: "text", text: "Esta es la respuesta." }], cursor: 1,
      done: true, reply: "Esta es la respuesta.",
      conversation_id: "aabbccddeeff0011" }) });
  }
  if (route === "rescue/conversation") {
    CALLS.push({ route, body });
    return Promise.resolve({ json: () => Promise.resolve(
      SOS_CONV_OK
        ? { ok: true, conversation: { id: "aabbccddeeff0011", title: "por que falla",
                                      turns: SOS_TURNS, resumable: true } }
        : { ok: false, detail: "no pude abrirla" }) });
  }
  return realFetch(url, opt);
};
async function settle(n) {
  for (let i = 0; i < (n || 40); i++) await new Promise((r) => setTimeout(r, 5));
}

OL.openSos();
await settle(10);
OL.sendTurn("por que falla mi agente");
ok("the question appears while it is working",
   getEl("rescueLive")._html.includes("por que falla mi agente"),
   getEl("rescueLive")._html.slice(0, 160));
await settle(60);
ok("when the answer arrives, the question is still on screen",
   getEl("rescueMsgs")._html.includes("por que falla mi agente"),
   "msgs=" + getEl("rescueMsgs")._html.slice(0, 200));
ok("and so is the answer",
   getEl("rescueMsgs")._html.includes("Esta es la respuesta"),
   "msgs=" + getEl("rescueMsgs")._html.slice(0, 200));
ok("the live block handed its content over rather than both showing it",
   getEl("rescueLive")._html === "", getEl("rescueLive")._html.slice(0, 120));
ok("the conversation is remembered, so the next question continues it",
   OL.SOS.conv && OL.SOS.conv.id === "aabbccddeeff0011", JSON.stringify(OL.SOS.conv));

// The failure that loses work: the reload call does not come back with the turn.
SOS_CONV_OK = false;
OL.SOS.conv = null; OL.SOS.turns = [];
getEl("rescueMsgs")._html = ""; getEl("rescueLive")._html = "";
OL.sendTurn("segunda pregunta");
await settle(80);
const kept = getEl("rescueMsgs")._html + getEl("rescueLive")._html;
ok("if the transcript cannot be re-read, the answer is kept anyway",
   kept.includes("segunda pregunta") && kept.includes("Esta es la respuesta"),
   "both boxes ended up empty: " + JSON.stringify(kept.slice(0, 200)));

// The exact race that caused the report: the server answers OK but with a transcript that
// does not contain the turn yet, because `done` used to be published before the write. The
// UI must not treat a shorter transcript as the truth and drop what it is holding.
SOS_CONV_OK = true;
SOS_TURNS = [];
OL.SOS.conv = null; OL.SOS.turns = [];
getEl("rescueMsgs")._html = ""; getEl("rescueLive")._html = "";
const realPoll = global.fetch;
global.fetch = (url, opt) => {
  if (String(url).includes("rescue/poll")) {
    return Promise.resolve({ json: () => Promise.resolve({
      ok: true, events: [{ kind: "text", text: "Esta es la respuesta." }], cursor: 1,
      done: true, reply: "Esta es la respuesta.",
      conversation_id: "aabbccddeeff0011" }) });   // note: SOS_TURNS stays empty
  }
  return realPoll(url, opt);
};
OL.sendTurn("tercera pregunta");
await settle(80);
const raced = getEl("rescueMsgs")._html + getEl("rescueLive")._html;
ok("a transcript that lags behind does not erase the answer",
   raced.includes("tercera pregunta") && raced.includes("Esta es la respuesta"),
   "lost it: " + JSON.stringify(raced.slice(0, 200)));
global.fetch = realFetch;

// ── the team map ───────────────────────────────────────────────────────────────
// Drawn by hand in SVG, so there is no library to trust and nothing between a wrong
// number and a wrong picture. These check the four states the owner can actually be in -
// no map, a map, an unreadable map, one agent - plus the one that costs money if it is
// wrong: an arrow pointing the way traffic cannot go.
console.log("\n=== the team map ===");

// One fixture, used twice below. It was two copies, which is a trap: the links grew a
// second instruction (why_back) and only one copy would have been updated.
function teamFixture() {
  return {
    ok: true, status: "ok", configured: true, broken: false, error: "",
    agents: [
      { slug: "default", name: "Principal", role: "Coordina", description: "",
        never: "", reachable: true, isolated: false,
        team: "igalenus", team_name: "iGalenus" },
      { slug: "daneel", name: "Daneel", role: "Atiende la clinica", description: "",
        never: "", reachable: true, isolated: false,
        team: "igalenus", team_name: "iGalenus" },
      // The agent that is in no team. Every machine has had one since before teams
      // existed, and it has to stay drawable and connectable.
      { slug: "heraldo", name: "HERALDO", role: "", description: "", never: "",
        reachable: true, isolated: false, team: "", team_name: "" }],
    links: [
      { from: "default", to: "daneel", from_name: "Principal", to_name: "Daneel",
        both: true, why: "para cosas de la clinica", why_back: "para avisar de una urgencia",
        shared_why: false, enabled: true, stale: false,
        max_turns: null, hourly_limit: null, hours: null },
      { from: "daneel", to: "heraldo", from_name: "Daneel", to_name: "HERALDO",
        both: false, why: "para preguntar precios", why_back: "",
        shared_why: false, enabled: true, stale: false,
        max_turns: 4, hourly_limit: null, hours: { from: 9, to: 18 } }],
    pending: [], isolated: [], shared_why: [],
    // Two filed agents and one that is not, which is the shape every machine has the day
    // teams arrive: nobody is in a team until somebody says so.
    teams: [{ id: "igalenus", name: "iGalenus", members: ["default", "daneel"],
              count: 2, stale: false }],
    unassigned: ["heraldo"],
  };
}

function teamState(over) {
  const out = Object.assign({
    ok: true, enabled: true, max_turns: 8, hourly_limit: 30,
    quota: { used: 3, limit: 30 },
    agents: [{ slug: "default", name: "Principal", reachable: true },
             { slug: "daneel", name: "Daneel", reachable: true },
             { slug: "heraldo", name: "HERALDO", reachable: true }],
    threads: [],
    team: Object.assign(teamFixture(), (over && over.team) || {}),
  }, over || {});
  // The outer assign above copies `over` wholesale, which puts the RAW partial back over
  // the team we just merged - so every override that touched `team` silently became a
  // team with no agents, and eight assertions failed for a reason that had nothing to do
  // with the page. Put the merged one back, last.
  out.team = Object.assign(teamFixture(), (over && over.team) || {});
  return out;
}

OL.S.view = "console"; OL.S.sec = "entre-agentes";
let teamErr = null;
try { OL.render(); } catch (e) { teamErr = e; }
ok("the team section renders", !teamErr, teamErr && teamErr.stack);
{
  const shell = idsIn(htmlOf("panel"));
  for (const id of ["teamWarn", "teamPend", "teamMap", "teamLinks", "teamWho"])
    ok("the page has #" + id, shell.includes(id));
  // The limits panel is REUSED from the setup step rather than copied. Two sets of inputs
  // writing one config file is how a page starts disagreeing with itself.
  for (const id of ["icBox", "icOn", "icTurns", "icHour", "icSave"])
    ok("and still carries the limits control #" + id, shell.includes(id));
  ok("the limits panel is unfolded here, not an accordion",
     !htmlOf("panel").includes("<summary>🤝"));
}

ok("opening it asks the server for the map",
   CALLS.some((c) => c.route === "intercom/status"),
   CALLS.map((c) => c.route).join(", "));

// — a map that exists —
OL.paintTeam(teamState());
{
  const svg = htmlOf("teamMap");
  ok("every agent is a node in the picture",
     (svg.match(/class="tmnd/g) || []).length === 3,
     (svg.match(/class="tmnd[^"]*"/g) || []).join(" "));
  ok("every link is drawn", (svg.match(/data-lk="/g) || []).length === 2);
  ok("a two-way link has an arrowhead at BOTH ends",
     (svg.match(/marker-start="url\(#tmStart\)"/g) || []).length === 1);
  ok("and a one-way link has only one",
     (svg.match(/marker-end="url\(#tmEnd\)"/g) || []).length === 2);
  ok("the owner's sentence is on the wire", svg.includes("para preguntar precios"));
  ok("an agent with no role is shown as such, not blank", svg.includes("sin ficha"));

  const list = htmlOf("teamLinks");
  ok("the list says who asks whom", list.includes("Principal") && list.includes("Daneel"));
  ok("a one-way link shows a one-way arrow", list.includes("→"));
  ok("a two-way link shows a two-way arrow", list.includes("⇄"));
  ok("a per-link turn cap is visible without opening the editor",
     list.includes("4 turnos"));
  ok("so is an opening-hours window", list.includes("09:00"));
  OL.paintTeam(teamState({ team: { links: [
    { from: "default", to: "daneel", from_name: "P", to_name: "D", both: false,
      why: "", enabled: true, stale: false, max_turns: null, hourly_limit: null,
      hours: null }] } }));
  ok("a link with no explanation is called out",
     htmlOf("teamLinks").includes("sin explicaci"), htmlOf("teamLinks").slice(0, 200));

  OL.paintTeam(teamState());
  const who = htmlOf("teamWho");
  ok("each agent's role is listed", who.includes("Atiende la clinica"));
  ok("and one without a role is offered the button to write it", who.includes("Describir"));
}

// — a machine that has never been mapped —
OL.paintTeam(teamState({ team: { configured: false, status: "legacy", links: [] } }));
{
  const warn = htmlOf("teamWarn");
  ok("a map-less machine is told that everyone can reach everyone",
     warn.includes("cualquier"), warn.slice(0, 160));
  ok("and is told adopting it changes nothing today",
     warn.includes("no se corta nada") || warn.includes("no cambia nada"));
  ok("with a button to do it", idsIn(warn).includes("tmAdopt"));
  // Caught by looking at it: four boxes and no lines, directly under a banner saying
  // every agent can reach every other one. The empty diagram was the more believable of
  // the two, and it was the wrong one.
  const m = htmlOf("teamMap");
  ok("and the picture shows the connections that really exist right now",
     (m.match(/data-lk="/g) || []).length === 0 &&
     (m.match(/tmlk implied/g) || []).length === 3,
     (m.match(/class="tmlk[^"]*"/g) || []).join(" "));
  ok("drawn as nobody's decision yet, not as editable links",
     m.includes("todos con todos"));
}

// — a map that cannot be read —
OL.paintTeam(teamState({ team: {
  broken: true, configured: false, status: "broken", error: "no es JSON valido",
  links: [], agents: [] } }));
{
  const warn = htmlOf("teamWarn");
  ok("an unreadable map says so", warn.includes("No puedo leer"));
  ok("and says plainly that nobody can call anybody meanwhile",
     warn.includes("ningún agente puede llamar"));
  ok("and names the backup to recover from", warn.includes("teams.json.bak"));
}

// — an agent asking for a link —
OL.paintTeam(teamState({ team: { pending: [
  { from: "daneel", to: "heraldo", from_name: "Daneel", to_name: "HERALDO",
    why: "necesito precios" }] } }));
{
  const p = htmlOf("teamPend");
  ok("a pending request is shown to the owner", p.includes("quiere poder preguntarle"));
  ok("with the agent's own reason", p.includes("necesito precios"));
  ok("and three ways to answer it",
     p.includes("tmYes") && p.includes("tmYes2") && p.includes("tmNo"));
}

// — one agent —
OL.paintTeam(teamState({ team: {
  agents: [{ slug: "default", name: "Principal", role: "", description: "", never: "",
             reachable: true }], links: [], configured: false } }));
{
  const m = htmlOf("teamMap");
  ok("one agent gets a sentence, not an empty diagram",
     !m.includes("<svg") && m.includes("un agente"));
}

// — an agent that was deleted while links pointed at it —
OL.paintTeam(teamState({ team: { links: [
  { from: "daneel", to: "fantasma", from_name: "Daneel", to_name: "fantasma",
    both: true, why: "", enabled: true, stale: true, max_turns: null,
    hourly_limit: null, hours: null }] } }));
{
  ok("a link to a departed agent is flagged rather than drawn wrong",
     htmlOf("teamLinks").includes("ya no est"));
  ok("and the picture does not invent a node for it",
     (htmlOf("teamMap").match(/data-lk="/g) || []).length === 0);
}

// — a paused link —
OL.paintTeam(teamState({ team: { links: [
  { from: "daneel", to: "heraldo", from_name: "Daneel", to_name: "HERALDO",
    both: false, why: "x", enabled: false, stale: false, max_turns: null,
    hourly_limit: null, hours: null }] } }));
ok("a paused link is visibly paused in the list", htmlOf("teamLinks").includes("en pausa"));
ok("and dimmed in the picture", htmlOf("teamMap").includes("tmlk off"));

// — a map with no links at all is a choice, not a bug —
OL.paintTeam(teamState({ team: { links: [] } }));
ok("an empty map says nobody can talk, and that that is allowed",
   htmlOf("teamLinks").includes("Nadie puede hablar"));

// — the global switch overrides the map, and the page says so —
OL.paintTeam(teamState());
{
  // paintIc lives in the other closure; drive it the way the page does.
  const before = CALLS.length;
  ok("the limits box does not repeat the roster the map already draws",
     !htmlOf("icBox").includes("Daneel") || htmlOf("icBox") === "",
     htmlOf("icBox").slice(0, 120));
  CALLS.length = before;
}

// ── the first run must still be the stepper ────────────────────────────────────
console.log("\n=== a machine with no agents still gets the guided install ===");
OL.META.agents = { default: null, extra: [] };
ok("no agents means no console", OL.hasAnyAgent() === false);
OL.S.view = "setup"; OL.S.step = 0;
let err2 = null;
try { OL.render(); } catch (e) { err2 = e; }
ok("the wizard's welcome step still renders", !err2, err2 && err2.stack);
ok("the stepper is back", getEl("stepper").hidden === false && getEl("navTree").hidden === true);
ok("and it does not offer 'go to my agents' when there are none",
   getEl("navNext").textContent !== "Ir a mis agentes \u2192", getEl("navNext").textContent);

// Everything below needs agents again: the block above deliberately emptied the roster to
// prove the first-run stepper still works.
OL.META.agents = AGENTS;
OL.S.view = "console";

// ── two lanes, two instructions ────────────────────────────────────────────────
// The map used to carry ONE sentence per link and show it under a "two-way" arrow. On the
// owner's machine that sentence was "cuestiones de codigo", written for the accountant
// asking the developer - and read by the developer as its reason to call the accountant.
console.log("\n=== a two-way link is two instructions ===");
OL.S.view = "console"; OL.S.sec = "entre-agentes";
OL.render();
OL.paintTeam(teamState());
{
  const list = htmlOf("teamLinks");
  ok("each direction is printed under the name of the agent that reads it",
     list.includes("Principal \u2192 Daneel: para cosas de la clinica") &&
     list.includes("Daneel \u2192 Principal: para avisar de una urgencia"), list.slice(0, 500));
}
OL.paintTeam(teamState({ team: { shared_why: [["default", "daneel"]], links: [
  { from: "default", to: "daneel", from_name: "Principal", to_name: "Daneel", both: true,
    why: "cuestiones de codigo", why_back: "", shared_why: true, enabled: true,
    stale: false, max_turns: null, hourly_limit: null, hours: null }] } }));
ok("a two-way link with one sentence is flagged in the list",
   htmlOf("teamLinks").includes('tmtag">misma frase en los dos sentidos'),
   htmlOf("teamLinks").slice(0, 400));
ok("and says which agent is reading somebody else's instructions",
   htmlOf("teamLinks").includes("escrita para el otro sentido"));
ok("the owner is warned about it above the map",
   htmlOf("teamWarn").includes("1 enlace de dos sentidos usa una sola frase"),
   htmlOf("teamWarn").slice(0, 400));
ok("with a one-click way to have them written",
   htmlOf("teamWarn").includes('id="tmFixWhy"'));
{
  OL.TEAM.edit = 0;
  OL.paintTeam(teamState({ team: { links: [
    { from: "default", to: "daneel", from_name: "Principal", to_name: "Daneel", both: true,
      why: "ida", why_back: "", shared_why: true, enabled: true, stale: false,
      max_turns: null, hourly_limit: null, hours: null }] } }));
  const f = htmlOf("teamLinks");
  ok("the editor has a box per direction", f.includes('id="lkWhy"') && f.includes('id="lkWhyB"'));
  ok("each box names who reads it", f.includes("Cuando <b>Principal</b> le escribe a <b>Daneel</b>") &&
     f.includes("Cuando <b>Daneel</b> le escribe a <b>Principal</b>"), f.slice(0, 900));
  ok("and the shared sentence is offered back, not silently dropped",
     (f.match(/value="ida"/g) || []).length === 2, f.slice(0, 900));
  OL.TEAM.edit = null;
}

// A real team is seven agents and seventeen links; every one of them printing its
// sentence in the middle of the diagram is unreadable, which is what the owner's own map
// looked like the first time it was drawn.
{
  const many = [];
  for (let i = 0; i < 9; i++) {
    many.push({ from: "default", to: "daneel", from_name: "Principal", to_name: "Daneel",
                both: true, why: "una frase larguisima numero " + i, why_back: "",
                shared_why: false, enabled: true, stale: false, max_turns: null,
                hourly_limit: null, hours: null });
  }
  OL.TEAM.edit = null;
  OL.paintTeam(teamState({ team: { links: many } }));
  ok("a dense map does not print a sentence on every line",
     (htmlOf("teamMap").match(/class="tmwhy"/g) || []).length === 0,
     htmlOf("teamMap").slice(0, 200));
  ok("but every line still carries both of them in its tooltip",
     htmlOf("teamMap").includes("Principal → Daneel: una frase larguisima numero 0"),
     htmlOf("teamMap").slice(0, 400));
  OL.TEAM.edit = 2;
  OL.paintTeam(teamState({ team: { links: many } }));
  ok("and the one being edited keeps its label, so you can see what you clicked",
     (htmlOf("teamMap").match(/class="tmwhy"/g) || []).length === 1);
  OL.TEAM.edit = null;
  OL.paintTeam(teamState());
  ok("a small map still labels its links",
     (htmlOf("teamMap").match(/class="tmwhy"/g) || []).length === 2,
     htmlOf("teamMap").slice(0, 200));
}

// ── an agent nobody linked ─────────────────────────────────────────────────────
console.log("\n=== agents can be grouped into named teams ===");
{
  // Every edit on this page repaints from what the server sent back - deliberately, so
  // what is drawn is always what is enforced. The stubs therefore have to answer with a
  // real state, or the repaint empties the panel the next assertion is about.
  for (const r of ["teams/assign", "teams/group", "teams/ungroup"]) {
    CANNED[r] = teamState({});
  }
  OL.paintTeam(teamState({}));
  const panel = htmlOf("teamGroups");
  ok("the teams panel is on the page", panel.length > 0);
  ok("the team is named", panel.includes("iGalenus"));
  ok("with its members", panel.includes("Principal") && panel.includes("Daneel"));
  // The bucket that makes the map drawable. It is not an error state: on a machine that
  // had agents before it had teams, it holds every one of them.
  ok("and the agents in no team are a group of their own",
     panel.includes("Sin equipo") && panel.includes("HERALDO"));

  // Every agent carries a way to move it, including the unfiled one - that IS the ask.
  const sels = getEl("teamGroups").querySelectorAll(".tmAsg");
  ok("every agent can be moved from here", sels.length === 3, String(sels.length));
  const loose = sels.filter((s) => s.getAttribute("data-s") === "heraldo")[0];
  ok("including one that is in no team", !!loose);

  // The picture draws the teams: one band per team, behind the wires.
  const svg = htmlOf("teamMap");
  ok("the map draws a band per team",
     (svg.match(/class="tmteam/g) || []).length === 1, svg.slice(0, 60));
  ok("behind the links, not over them",
     svg.indexOf("tmteam") < svg.indexOf("tmwire"));
  ok("and a legend says which colour is which",
     svg.includes("tmkeys") && svg.includes("iGalenus"));
  ok("the legend names the unfiled group too", svg.includes("Sin equipo"));
  // Every member wears its team's colour, not just the ones the band reaches. A team of
  // ONE is a dot at the node's own centre with a 152x48 box on top of it - so without
  // this the commonest shape of team (one product, one agent) showed nothing at all.
  ok("each filed node wears its team's colour",
     (svg.match(/class="tmnd tc0/g) || []).length === 2, svg.slice(0, 0));
  ok("and an unfiled one wears none", /class="tmnd(?! tc)/.test(svg));
  const lone = OL.teamSvg({
    agents: [{ slug: "a", name: "A", role: "", isolated: false, reachable: true },
             { slug: "b", name: "B", role: "", isolated: false, reachable: true }],
    links: [],
    teams: [{ id: "solo", name: "Solo", members: ["b"], count: 1, stale: false }],
  });
  ok("a team of one still colours its member",
     lone.includes('class="tmnd tc0'), lone.slice(0, 0));
  ok("and still gets a band, even if the box covers most of it",
     (lone.match(/class="tmteam/g) || []).length === 1);
  ok("the tooltip says which team, so the colour is a hint and not the only answer",
     svg.includes("equipo iGalenus"));
  // Teammates adjacent on the ring, or the band is a star across the middle instead of
  // an arc around one side. The team here is deliberately the FIRST and THIRD agents in
  // roster order: with an already-adjacent pair this assertion would pass whether the
  // ordering existed or not.
  OL.paintTeam(teamState({ team: {
    teams: [{ id: "g", name: "Separados", members: ["default", "heraldo"],
              count: 2, stale: false }],
    unassigned: ["daneel"],
  } }));
  const order = (htmlOf("teamMap").match(/data-ag="([a-z]+)"/g) || [])
    .map((s) => s.slice(9, -1));
  ok("teammates are next to each other on the ring",
     order[0] === "default" && order[1] === "heraldo" && order[2] === "daneel",
     order.join(","));
  OL.paintTeam(teamState({}));

  // Moving an agent sends the agent and the team, and nothing that could be a permission.
  CALLS.length = 0;
  loose.value = "igalenus";
  loose.onchange();
  await new Promise((r) => setTimeout(r, 0));
  const moved = CALLS.find((c) => c.route === "teams/assign");
  ok("moving an agent reaches the server", !!moved);
  ok("naming the agent and the team",
     moved && moved.body.slug === "heraldo" && moved.body.team === "igalenus",
     JSON.stringify(moved && moved.body));
  ok("and nothing that could change a permission",
     moved && !("from" in moved.body) && !("to" in moved.body) &&
     !("both" in moved.body) && !("why" in moved.body),
     JSON.stringify(moved && moved.body));

  // "Sin equipo" is a real answer, not a missing one.
  CALLS.length = 0;
  const filed = getEl("teamGroups").querySelectorAll('.tmAsg[data-s="daneel"]')[0];
  filed.value = "";
  filed.onchange();
  await new Promise((r) => setTimeout(r, 0));
  const out = CALLS.find((c) => c.route === "teams/assign");
  ok("taking an agent out of every team is a request too",
     out && out.body.slug === "daneel" && out.body.team === "",
     JSON.stringify(out && out.body));

  // Creating.
  CALLS.length = 0;
  getEl("tmGNew").value = "  Squadra  ";
  getEl("tmGAdd").onclick.call(getEl("tmGAdd"));
  await new Promise((r) => setTimeout(r, 0));
  const made = CALLS.find((c) => c.route === "teams/group");
  ok("a new team is created by name", made && made.body.name === "Squadra",
     JSON.stringify(made && made.body));
  ok("with no id, so the server mints one", made && !made.body.id);

  CALLS.length = 0;
  getEl("tmGNew").value = "   ";
  getEl("tmGAdd").onclick.call(getEl("tmGAdd"));
  await new Promise((r) => setTimeout(r, 0));
  ok("an empty name is not sent", !CALLS.some((c) => c.route === "teams/group"));

  // Renaming and removing.
  CALLS.length = 0;
  const nameBox = getEl("teamGroups").querySelectorAll(".tmGName")[0];
  nameBox.value = "iGalenus Core";
  nameBox.onchange();
  await new Promise((r) => setTimeout(r, 0));
  const renamed = CALLS.find((c) => c.route === "teams/group");
  ok("renaming names the team it is renaming",
     renamed && renamed.body.id === "igalenus" && renamed.body.name === "iGalenus Core",
     JSON.stringify(renamed && renamed.body));

  CALLS.length = 0;
  const del = getEl("teamGroups").querySelectorAll(".tmGDel")[0];
  del.onclick.call(del);
  await new Promise((r) => setTimeout(r, 0));
  const gone = CALLS.find((c) => c.route === "teams/ungroup");
  ok("removing a team names it", gone && gone.body.id === "igalenus");
  ok("and asks for nothing else", gone && Object.keys(gone.body).length === 1,
     JSON.stringify(gone && gone.body));
}

console.log("\n=== a machine with no teams is invited to make one ===");
{
  OL.paintTeam(teamState({ team: { teams: [], unassigned: ["default", "daneel", "heraldo"] } }));
  const panel = htmlOf("teamGroups");
  ok("it says there are none yet", panel.includes("Todav"));
  ok("and that everyone is together meanwhile", panel.includes("Sin equipo"));
  // The sentence that stops this reading as a warning. Nothing is wrong with a machine
  // that has no teams, and the owner should not be hunting for a problem.
  ok("and that nothing is broken about that",
     panel.includes("igual que siempre") || panel.includes("ordenarlos"));
  ok("there is still a way to create one", panel.includes("tmGAdd"));
  // The map must not go blank just because nobody is filed.
  const svg = htmlOf("teamMap");
  ok("every agent is still drawn", (svg.match(/data-ag=/g) || []).length === 3);
  ok("and no band is drawn for a team that does not exist",
     !svg.includes("tmteam"));
  ok("nor a legend", !svg.includes("tmkeys"));
}

console.log("\n=== one agent's own page says which team it is in ===");
{
  OL.goSec("conexiones", "daneel");
  OL.paintAgentTeam(teamState({}));
  const box = htmlOf("agtBox");
  ok("there is a team control", box.includes('id="agTeam"'));
  ok("showing the team it is in",
     /<option value="igalenus" selected>/.test(box), box.slice(0, 0));
  ok("and the option of being in none", box.includes('value=""'));

  CALLS.length = 0;
  const sel = getEl("agTeam");
  sel.value = "";
  sel.onchange();
  await new Promise((r) => setTimeout(r, 0));
  const moved = CALLS.find((c) => c.route === "teams/assign");
  ok("changing it moves THIS agent", moved && moved.body.slug === "daneel",
     JSON.stringify(moved && moved.body));
  ok("to the team that was picked", moved && moved.body.team === "");

  OL.paintAgentTeam(teamState({ team: { teams: [], unassigned: ["default", "daneel", "heraldo"] } }));
  ok("with no teams yet it says where to make one",
     htmlOf("agtBox").includes("El equipo"));
  // Back to the team page: the sections after this one paint into #teamMap, and a
  // leftover per-agent page would fail them for a reason that is not theirs.
  OL.S.view = "console"; OL.S.sec = "entre-agentes"; OL.S.agent = null;
  OL.render();
}

console.log("\n=== an agent nobody connected is said out loud ===");
OL.paintTeam(teamState({ team: { isolated: ["heraldo"], agents: [
  { slug: "default", name: "Principal", role: "Coordina", reachable: true, isolated: false },
  { slug: "daneel", name: "Daneel", role: "Atiende", reachable: true, isolated: false },
  { slug: "heraldo", name: "HERALDO", role: "", reachable: true, isolated: true }] } }));
ok("the banner names the agent nobody can reach",
   htmlOf("teamWarn").includes("HERALDO") && htmlOf("teamWarn").includes("no est\u00e1 conectado"),
   htmlOf("teamWarn").slice(0, 400));
ok("and it is marked in the picture too", htmlOf("teamMap").includes("tmnd lone") ||
   htmlOf("teamMap").includes(" lone"), htmlOf("teamMap").slice(0, 300));

// ── joining two agents with the mouse ──────────────────────────────────────────
console.log("\n=== dragging one agent onto another connects them ===");
OL.paintTeam(teamState());
OL.TEAM.linkFrom = "heraldo";
OL.paintTeam(teamState());
ok("an armed agent is shown as armed", htmlOf("teamMap").includes("arm"));
ok("and the legend says what to do next",
   htmlOf("teamMap").includes("Ahora pulsa el agente"), htmlOf("teamMap").slice(-400));
OL.TEAM.linkFrom = "";
OL.paintTeam(teamState());
ok("otherwise it explains both gestures",
   htmlOf("teamMap").includes("Arrastra un agente sobre otro") &&
   htmlOf("teamMap").includes("doble clic"), htmlOf("teamMap").slice(-400));
OL.TEAM.openPair("default", "heraldo");
{
  const f = htmlOf("teamLinks");
  ok("dropping on an unconnected agent opens the connect form", f.includes('id="adSave"'));
  ok("prefilled with the pair you dragged",
     f.includes('value="default" selected') && f.includes('value="heraldo" selected'), f.slice(0, 700));
  ok("and it offers a second instruction for the way back", f.includes('id="adWhyB"'));
  // The owner's own map has 13 links, which makes the box holding them taller than the
  // screen. Centring the BOX left this form above the top of the window, so the drag
  // looked like it had done nothing at all.
  ok("and the page scrolls to the form, not to the middle of the list",
     global.SCROLLED[global.SCROLLED.length - 1] === "the-form",
     JSON.stringify(global.SCROLLED.slice(-3)));
}
OL.TEAM.adding = false;
OL.TEAM.openPair("daneel", "heraldo");
ok("dropping on an agent that is already connected opens THAT link instead of a duplicate",
   OL.TEAM.edit === 1 && OL.TEAM.adding === false, OL.TEAM.edit + "/" + OL.TEAM.adding);
OL.TEAM.edit = null;

// ── Olivaw's proposal ──────────────────────────────────────────────────────────
console.log("\n=== Olivaw proposes, the owner ticks ===");
OL.S.sec = "entre-agentes"; OL.render(); OL.paintTeam(teamState());
ok("the page offers it", htmlOf("panel").includes('id="tmSuggest"'));
OL.paintProposal({ ok: true, note: "Propuesta", cards: [{ slug: "heraldo", role: "Publica" }],
  links: [{ from: "default", to: "heraldo", both: true, why: "ida", why_back: "vuelta" }] });
{
  const box = htmlOf("tmPropBox");
  ok("each proposed link is a row with a checkbox", box.includes('class="pLk"'));
  ok("showing both instructions", box.includes("ida") && box.includes("vuelta"));
  ok("each proposed card too", box.includes('class="pCd"'));
  ok("and nothing is applied by asking", box.includes('id="tmPropApply"'));
  ok("removing the rest is opt-in, not the default", box.includes('id="tmPropRepl"'));
}
OL.paintProposal({ ok: false, detail: "No contesto a tiempo." });
ok("a failed proposal says so and offers nothing to apply",
   htmlOf("tmPropBox").includes("No contesto") && !htmlOf("tmPropBox").includes('id="tmPropApply"'));

// ── one agent's own connections ────────────────────────────────────────────────
console.log("\n=== the per-agent connections panel ===");
OL.goSec("conexiones", "daneel");
OL.paintAgentTeam(teamState());
{
  const box = htmlOf("agtBox");
  ok("it renders for the selected agent", box.length > 100, box.slice(0, 200));
  ok("it lists the other agents, not itself",
     box.includes("Principal") && box.includes("HERALDO") &&
     !/<b>Daneel<\/b> <span class="tmtag">sin conexi/.test(box), box.slice(0, 600));
  ok("it says which way each connection goes",
     box.includes("sin conexi\u00f3n") || box.includes("los dos"), box.slice(0, 900));
  ok("it offers the agent's own name", box.includes('id="agName"'));
  ok("and its card", box.includes('id="agCard"') || box.includes('id="agRole"'));
}
// The expensive mistake this whole console was redesigned to prevent: a panel that edits
// somebody else's agent. Here it would hand one agent's links to another.
OL.AGT.edit = "heraldo";
OL.paintAgentTeam(teamState());
ok("opening a row shows one instruction per direction",
   htmlOf("agtBox").includes('id="agWhyOut"') && htmlOf("agtBox").includes('id="agWhyIn"'));
CALLS.length = 0;
getEl("agWhyOut").value = "yo le escribo";
getEl("agWhyIn").value = "el me escribe";
getEl("agDir").value = "both";
getEl("agSave").onclick.call(getEl("agSave"));
await settle(4);
{
  const call = CALLS.filter((c) => c.route === "teams/link").pop();
  ok("saving writes a link", !!call, JSON.stringify(CALLS.map((c) => c.route)));
  ok("from the agent in the sidebar, not from anyone else",
     call && call.body.from === "daneel", call && JSON.stringify(call.body));
  ok("to the row that was opened", call && call.body.to === "heraldo");
  ok("with each sentence on its own direction",
     call && call.body.why === "yo le escribo" && call.body.why_back === "el me escribe",
     call && JSON.stringify(call.body));
}
// Reading a link stored the other way round: the panel must relabel it, or it shows one
// agent's instructions under the other's name.
OL.AGT.edit = "";
OL.goSec("conexiones", "daneel");
OL.paintAgentTeam(teamState({ team: { links: [
  { from: "default", to: "daneel", from_name: "Principal", to_name: "Daneel", both: true,
    why: "lo que escribe Principal", why_back: "lo que escribe Daneel", shared_why: false,
    enabled: true, stale: false, max_turns: null, hourly_limit: null, hours: null }] } }));
{
  const box = htmlOf("agtBox");
  ok("a link stored the other way round is shown from this agent's point of view",
     box.includes("Daneel \u2192 Principal: lo que escribe Daneel") &&
     box.includes("Principal \u2192 Daneel: lo que escribe Principal"), box.slice(0, 1600));
}
CALLS.length = 0;
getEl("agName").value = "Chalenus";
getEl("agNameSave").onclick.call(getEl("agNameSave"));
await settle(4);
{
  const call = CALLS.filter((c) => c.route === "teams/name").pop();
  ok("the owner can say what the others should call it", !!call, JSON.stringify(CALLS));
  ok("for the agent on screen", call && call.body.slug === "daneel" &&
     call.body.name === "Chalenus", call && JSON.stringify(call.body));
}

// ── connecting it while it is being created ────────────────────────────────────
console.log("\n=== a new agent is connected while it is created ===");
OL.S.view = "setup"; OL.S.agent = { mode: "new" }; OL.S.team = null;
{
  const card = OL.agentConnectCard();
  ok("the creation step asks who it will talk to", card.includes("\u00bfCon qui\u00e9n podr\u00e1 hablar?"), card.slice(0, 200));
  ok("listing the agents already on the machine",
     card.includes("Agente principal") && card.includes("Daneel"), card.slice(0, 600));
  ok("with the main agent ticked by default",
     OL.S.team && OL.S.team.connect.indexOf("default") >= 0, JSON.stringify(OL.S.team));
  ok("and the answer is recorded as having been asked", OL.S.team && OL.S.team.asked === true);
  ok("it says the other agents are left alone", card.includes("se quedan exactamente como est\u00e1n"));
}
OL.S.agent = { mode: "reconfigure", slug: "daneel" };
ok("an agent that already exists is not asked again here", OL.agentConnectCard() === "");
OL.S.agent = { mode: "new" };
OL.S.team = { asked: true, connect: ["default"] };
{
  const done = OL.rFinished({ ok: true, written: [], warnings: [],
                              agent: { slug: "nuevo", name: "Nuevo", profile: "nuevo", port: 8799 },
                              team: { ok: true, linked: ["default"], adopted: true } });
  ok("the finished screen says who it was connected to",
     done.includes("Agente principal"), done.slice(0, 400));
  ok("and that the rest of the map was written down as it was",
     done.includes("tal cual estaban"));
  ok("and points at the half that is still missing",
     done.includes("cu\u00e1ndo") && done.includes('id="fnTeam"'));
  const alone = OL.rFinished({ ok: true, written: [], warnings: [],
                               agent: { slug: "n2", name: "N2" },
                               team: { ok: true, linked: [] } });
  ok("choosing nobody is reported as a choice, not as silence",
     alone.includes("Trabajar\u00e1 por su cuenta"), alone.slice(0, 300));
}
OL.S.view = "console"; OL.S.team = null;


console.log("\n=== the roster: faces, a pill, and a profile you can edit ===");

// The sidebar is the thing the owner looks at forty times a day. It used to be a dot and
// a line of text per agent; the point of the rewrite is that an agent is recognised
// before it is read.
OL.S.nav = "agentes";
OL.goSec("home", "default");
{
  const tree = htmlOf("navTree");
  ok("every agent row carries a face", (tree.match(/class="av av-sm"/g) || []).length === 2,
     tree.slice(0, 400));
  ok("the one with a picture gets an <img>", tree.includes('/api/avatar?slug=daneel'));
  ok("and it is cache-busted by the version the server gave", tree.includes("&v=3"));
  ok("the one without gets its initials, not an empty circle", tree.includes(">AP<"));
  ok("the colour comes from the server's look", tree.includes("background:#1E9E6A"));
  ok("the running dot is still there, as a detail and not as the identity",
     tree.includes('class="tdot ok"'));
  ok("creating another agent is still one click away", tree.includes('id="treeNew"'));

  const pill = htmlOf("navPill");
  ok("the pill offers both halves", pill.includes('data-nav="agentes"') &&
     pill.includes('data-nav="equipo"'));
  ok("and marks the one we are in, and only that one",
     /class="npb on" data-nav="agentes"/.test(pill) &&
     /data-nav="agentes" role="tab" aria-selected="true"/.test(pill) &&
     !/class="npb on" data-nav="equipo"/.test(pill), pill);
  ok("the agent half does not list the team-wide pages",
     !tree.includes("Rutinas autom") && !tree.includes("El cerebro"));
}

// Switching halves is the whole reason the pill exists: the team pages are no longer
// below six agents' worth of scrolling.
OL.S.nav = "equipo"; OL.S.sec = "entre-agentes"; OL.render();
{
  const tree = htmlOf("navTree");
  ok("the team half lists the shared pages", tree.includes("El equipo") &&
     tree.includes("Rutinas autom"));
  ok("and stops listing the agents", !tree.includes('class="av av-sm"'));
  ok("the dashboard stays reachable from both halves", tree.includes('data-sec="panel"'));
}

// A section reached from anywhere must move the pill with it, or the sidebar says you
// are somewhere you are not.
OL.goSec("hablar", "daneel");
ok("jumping to an agent page switches the pill back", OL.S.nav === "agentes", OL.S.nav);
OL.goSec("memoria");
ok("and jumping to a shared page switches it the other way", OL.S.nav === "equipo", OL.S.nav);

console.log("\n=== the agent's profile ===");
OL.goSec("home", "daneel");
{
  const html = htmlOf("panel");
  const ids = idsIn(html);
  ok("it opens with a big face", html.includes('class="av av-xl"'));
  for (const id of ["agFace", "agFaceBox", "agRename", "agNameBox", "agNameInput",
                    "agNameSave", "agTeamChip", "agFaceFile", "agFaceClear"])
    ok("the profile has #" + id, ids.includes(id));
  ok("the name is the heading, not a field in a list", html.includes('id="agH1"'));
  ok("talking to it is the first button", html.indexOf('data-sec="hablar"') <
     html.indexOf('data-sec="tareas"'));
  ok("its own routines have a page of their own", html.includes('data-sec="tareas"'));
  ok("the editors start closed", /id="agFaceBox" hidden/.test(html) &&
     /id="agNameBox" hidden/.test(html));
  ok("the picker offers every symbol the server accepts",
     (html.match(/data-em="/g) || []).length === OL.__faceEmoji.length,
     (html.match(/data-em="/g) || []).length);
  ok("and the eight colours the windows wear",
     (html.match(/data-col="/g) || []).length === 8);
  ok("nothing rendered as 'undefined'", !html.includes("undefined"), html.slice(0, 200));
}

// Renaming. The sentence under the box promises four places; what the harness can see is
// that it goes through one route and repaints from the answer.
{
  CALLS.length = 0;
  getEl("agNameInput").value = "Chalenus";
  getEl("agNameSave").onclick();
  await new Promise((r) => setTimeout(r, 0));
  const call = CALLS.find((c) => c.route === "agent/rename");
  ok("saving a new name calls agent/rename", !!call, CALLS.map((c) => c.route).join(", "));
  ok("with the agent and the name", call && call.body.slug === "daneel" &&
     call.body.name === "Chalenus", call && JSON.stringify(call.body));
}
{
  CALLS.length = 0;
  getEl("agNameInput").value = "   ";
  getEl("agNameSave").onclick();
  await new Promise((r) => setTimeout(r, 0));
  ok("an empty name never reaches the server",
     !CALLS.some((c) => c.route === "agent/rename"));
}

// The face.
{
  CALLS.length = 0;
  getEl("agFaceClear").onclick();
  await new Promise((r) => setTimeout(r, 0));
  const call = CALLS.find((c) => c.route === "avatar/set");
  ok("clearing the face calls avatar/set", !!call);
  ok("and says so explicitly rather than sending an empty picture",
     call && call.body.clear === true, call && JSON.stringify(call.body));
  // The whole point of the lean reply: the face on screen came from THIS answer, and
  // nothing went back to the server for the rest of the machine.
  ok("the new face is drawn from the reply alone",
     htmlOf("navTree").includes("\u{1F916}") && htmlOf("panel").includes("\u{1F916}"),
     htmlOf("navTree").slice(0, 200));
  ok("and no second request was made to redraw it",
     !CALLS.some((c) => c.route === "agents/list"), CALLS.map((c) => c.route).join(", "));
}

// Which team it is in, from its own page.
{
  OL.paintAgentChip(teamState());
  const chip = htmlOf("agTeamChip");
  ok("the profile says which team the agent is in", chip.includes("iGalenus"));
  ok("and lets it be moved out of all of them", chip.includes(">Sin equipo<"));
  CALLS.length = 0;
  getEl("agTeamSel").value = "";
  getEl("agTeamSel").onchange();
  await new Promise((r) => setTimeout(r, 0));
  const call = CALLS.find((c) => c.route === "teams/assign");
  ok("moving it goes through the same route the map uses", !!call);
  ok("and an empty team is sent as a real answer", call && call.body.team === "",
     call && JSON.stringify(call.body));
}
{
  // A machine with no teams yet. The chip must invite rather than show an empty select.
  const none = teamState();
  none.team.teams = [];
  none.team.agents.forEach((a) => { a.team = ""; a.team_name = ""; });
  OL.paintAgentChip(none);
  ok("with no teams, it offers to create one instead of an empty box",
     htmlOf("agTeamChip").includes("crear uno"), htmlOf("agTeamChip"));
}

console.log("\n=== one agent's routines are the machine's, filtered ===");
OL.goSec("tareas", "daneel");
ok("the agent's routine page asks for the same list",
   CALLS.some((c) => c.route === "cron/list"));
{
  const st = CANNED["cron/list"];
  const mine = OL.cronHtml(st, "default");
  const all = OL.cronHtml(st, "");
  ok("filtered to one agent, the other agents' jobs are gone",
     mine.includes("Digest diario 9am") && !mine.includes("Limpieza"),
     mine.slice(0, 200));
  ok("and its name is not repeated as a heading over its own page",
     !mine.includes('class="cjag"'));
  ok("unfiltered, every agent is still headed by name", all.includes('class="cjag"'));
  ok("the switches are the same ones in both", (mine.match(/class="cjf/g) || []).length > 0);
  const empty = OL.cronHtml(st, "nobody");
  ok("an agent with no routines is told so about itself",
     empty.includes("Este agente todav"), empty.slice(0, 160));
}

console.log("\n=== how much work has been done, and by which brain ===");
{
  // Cold, as the owner's first visit is: the sweep above has already been through
  // this panel once and left the count in hand.
  OL.USE.st = null;
  OL.USE.busy = false;
  CALLS.length = 0;
  OL.goSec("uso", "default");
  ok("before the count lands the panel says so rather than showing nothing",
     getEl("panel").innerHTML.includes("Contando"),
     getEl("panel").innerHTML.slice(0, 120));
  ok("and it asks for the window it is showing",
     CALLS.some((c) => c.route === "stats/usage" && c.body.days === 30),
     JSON.stringify(CALLS.map((c) => c.route + ":" + c.body.days)));

  await new Promise((r) => setTimeout(r, 0));

  // Counting is slow - it reads every conversation Hermes has filed - so coming back
  // to a panel you just left should not pay for it twice.
  CALLS.length = 0;
  OL.goSec("gasto", "default");
  OL.goSec("uso", "default");
  ok("coming back to it does not count everything again",
     !CALLS.some((c) => c.route === "stats/usage"),
     JSON.stringify(CALLS.map((c) => c.route)));
  const html = getEl("panel").innerHTML;
  ok("the teams are counted too, not only the agents",
     html.includes("iGalenus") && html.includes("2 agentes"), html.slice(0, 200));

  // Busiest first. Sorted by name you have to read the whole list to find out who is
  // doing the work, which is the one question the panel is open to answer.
  ok("the agent doing the most work is at the top",
     html.indexOf("Agente principal") < html.indexOf("Daneel"),
     html.indexOf("Agente principal") + " vs " + html.indexOf("Daneel"));

  // The two bridges are not interchangeable and the numbers should not pretend they are.
  ok("every number is labelled with the brain that produced it",
     html.includes(">claude<") && html.includes(">codex<"));

  // Not measured is not the same as did nothing, and a zero would say the wrong one.
  ok("an agent whose channel is off is told apart from one that did nothing",
     html.includes("Sin datos: su canal no"), html.slice(-240));

  // A subscription has no price per token; printing a 0 next to a million tokens reads
  // as free rather than as not-measured.
  ok("and on a subscription it says it is measuring work, not money",
     html.includes("no hay precio por token"));

  // The window picker is the only control on the page. It was wired through a helper
  // that belongs to another panel's closure, so clicking a day did nothing at all -
  // and the whole section threw on the way in.
  const days = document.querySelectorAll("#panel .useDays");
  ok("the window picker offers the three windows", days.length === 3, days.length);
  CALLS.length = 0;
  const week = days.filter((b) => b.getAttribute("data-d") === "7")[0];
  ok("and the seven-day button is one of them", !!week);
  if (week) {
    week.onclick();
    await new Promise((r) => setTimeout(r, 0));
    ok("choosing a window counts that window",
       CALLS.some((c) => c.route === "stats/usage" && c.body.days === 7),
       JSON.stringify(CALLS.map((c) => c.route + ":" + c.body.days)));
  }
}

report();

function report() {
  console.log("\n%d passed, %d failed", PASS, FAILED.length);
  for (const f of FAILED) console.log("  - " + f);
  process.exit(FAILED.length ? 1 : 0);
}
