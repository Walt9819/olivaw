/* Hermes onboarding wizard — front-end. Talks to the local wizard server. */
(function () {
  "use strict";

  var TOKEN = new URLSearchParams(location.search).get("t") || "";
  var LS = "hermes_wizard_state_v1";

  // « The Foundation was established... to serve as a nucleus of the Second Empire. »
  try {
    console.log("%c R. Daneel Olivaw ", "background:#5b5bd6;color:#fff;padding:2px 8px;border-radius:6px;font-weight:700");
    console.log("%c« Psychohistory dealt not with man, but with man-masses. » — Hari Seldon, Foundation",
      "color:#8a63e8");
  } catch (e) {}

  var S = load() || {
    step: 0, provider: "claude-code",
    claude: "", node: "", hermes: "", hermes_config: "", python: "",
    install_dir: "", workspace: "", wsSuggested: "", tokenCleaned: "",
    repo: "Walt9819/olivaw",
    brainOk: false, hermesOk: false,
    identity: { agent_name: "", owner_name: "", purpose: "", business: "", approach: "" },
    usecases: [],
    token: "", owner_id: "", chat_id: "", owner_username: "", bot_username: "",
    maintainer_id: "", tavily_key: "", applied: false, applyResult: null,
    agent: { mode: "default", slug: "default" },
    smtp: { provider: "gmail", host: "", port: 587, user: "", password: "", from_addr: "", secure: "starttls", to_addr: "" }
  };
  if (!S.agent) S.agent = { mode: "default", slug: "default" };
  // Two ways to look at the same machine, and the owner is almost always in one of them:
  // "agentes" is the roster - faces, one page each - and "equipo" is how they are wired
  // to each other. They used to be one list, which meant scrolling past six team-wide
  // settings to reach the fourth agent. Remembered, because switching back to find your
  // place gone is the thing that makes a toggle annoying.
  if (S.nav !== "equipo") S.nav = "agentes";
  if (!S.smtp) S.smtp = { provider: "gmail", port: 587, secure: "starttls" };
  delete S.rescue_history;   // conversations now live on disk, not in localStorage
  // One-time code used to bind ownership to the exact account that sends it (anti-hijack).
  if (!S.owner_code) {
    var _cs = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", _c = "OLIVAW-";
    for (var _i = 0; _i < 4; _i++) _c += _cs[Math.floor(Math.random() * _cs.length)];
    S.owner_code = _c;
  }
  var META = { providers: [], usecases: [], starters: [], default_provider: "claude-code",
    recommended_provider: "claude-code", hermes: {},
    agents: { default: null, extra: [] }, smtp_providers: [], image_options: [], google_presets: {} };

  function save() { try { localStorage.setItem(LS, JSON.stringify(S)); } catch (e) {} }
  function load() { try { return JSON.parse(localStorage.getItem(LS)); } catch (e) { return null; } }

  function api(route, body) {
    return fetch("/api/" + route, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Wizard-Token": TOKEN },
      body: JSON.stringify(body || {})
    }).then(function (r) { return r.json(); }).then(function (out) {
      // An Olivaw that updated underneath this window. Not this panel's problem - the
      // whole window is out of date - so it is said once, at the top, rather than as
      // whichever error the panel that happened to ask would have drawn.
      if (out && out.stale_console) staleConsole(out.detail || "");
      // And the same thing worked out from this side, which is the only way it can be
      // worked out at all for a console old enough to predate the server-side check.
      // This file is read off disk on every request, so the page is always today's; a
      // route the page knows about coming back "unknown" can only mean the process
      // answering it is older than the page. No cooperation needed from a process that
      // is, by definition, not running the code that would cooperate.
      else if (out && out.ok === false && /ruta desconocida/i.test(out.detail || "")) {
        staleConsole("Esta ventana es más nueva que el Olivaw que le responde.");
      }
      // The same window a day later: the port is still the console's, but the key in
      // the address is from the session that opened it. Said once at the top, because
      // it is true of the whole window - panel by panel it reads as "everything is
      // broken" when the remedy is to open the console again.
      else if (out && out.ok === false && /no autorizado/i.test(out.detail || "")) {
        staleConsole("Esta ventana se abrió con una clave de antes.");
      }
      return out;
    });
  }

  // `detail` is the one sentence about WHY, and it differs: Olivaw updated underneath
  // this window, or this page is newer than the process answering it, or the key in
  // the address is from a previous session. What to do about it is the same in all
  // three, and it is not "reload": the address in the bar - key and all - is exactly
  // what is out of date, so sending it again changes nothing. Opening the console from
  // its icon is where a fresh address comes from.
  function staleConsole(detail) {
    if (el("staleBar")) return;
    var bar = document.createElement("div");
    bar.id = "staleBar";
    bar.className = "card pad";
    bar.style.cssText = "position:fixed;left:16px;right:16px;top:16px;z-index:9999;" +
      "border:1px solid var(--warn, #c98a00)";
    bar.innerHTML = "<b>Esta ventana ya no est\u00e1 al d\u00eda.</b>" +
      '<p class="small muted" style="margin:6px 0 10px">' + esc(detail) +
      " Ci\u00e9rrala y vuelve a abrir Olivaw desde su icono: hasta entonces, algunas " +
      "cosas de esta p\u00e1gina no van a funcionar.</p>";
    document.body.appendChild(bar);
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }
  function el(id) { return document.getElementById(id); }
  function toast(msg) {
    var t = el("toast"); t.textContent = msg; t.classList.add("show");
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.classList.remove("show"); }, 2600);
  }

  // ── steps ──────────────────────────────────────────────────────────────
  var STEPS = [
    { id: "welcome", label: "Inicio", render: rWelcome, enter: eWelcome },
    { id: "provider", label: "El cerebro", render: rProvider, enter: eProvider },
    { id: "hermes", label: "Hermes", render: rHermes, enter: eHermes },
    { id: "agent", label: "Tu agente", render: rAgent, enter: eAgent },
    { id: "channel", label: "Tu canal", render: rChannel, enter: eChannel },
    { id: "finish", label: "Activar", render: rFinish, enter: eFinish },
    { id: "channels", label: "Más canales", render: rChannels, enter: eChannels }
  ];

  function stepDone(i) {
    switch (STEPS[i].id) {
      case "welcome": return S.step > 0;
      case "provider": return !!S.brainOk;
      case "hermes": return !!S.hermesOk;
      case "agent": return !!(S.identity.agent_name || "").trim();
      case "channel": return !!S.owner_id;
      case "finish": return !!S.applied;
      case "channels": return !!S.applied;
    }
    return false;
  }

  function renderStepper() {
    var ol = el("stepper"); ol.innerHTML = "";
    STEPS.forEach(function (s, i) {
      var li = document.createElement("li");
      var done = stepDone(i), active = i === S.step;
      li.className = "step" + (active ? " active" : "") + (done ? " done" : "") +
        (i <= maxReachable() ? " clickable" : "");
      li.innerHTML = '<span class="num">' + (done && !active ? "✓" : (i + 1)) +
        '</span><span class="lbl">' + esc(s.label) + "</span>";
      if (i <= maxReachable()) li.onclick = function () { go(i); };
      ol.appendChild(li);
    });
  }
  function maxReachable() { return Math.min(STEPS.length - 1, (S._max || 0)); }

  function render() {
    var con = S.view === "console";
    document.body.classList[con ? "add" : "remove"]("console");
    el("stepper").hidden = con;
    el("navTree").hidden = !con;
    if (el("navPill")) el("navPill").hidden = !con;
    if (el("navSearch")) el("navSearch").hidden = !con;
    if (el("closeBtn")) el("closeBtn").hidden = !con;
    if (el("toConsole")) el("toConsole").hidden = con || !hasAnyAgent();
    if (el("brandSub"))
      el("brandSub").textContent = con ? "Tus agentes" : "Asistente de configuración";
    document.title = con ? "Olivaw — tus agentes" : "Olivaw — configura tu agente";
    if (con) {
      renderTree();
      el("panel").innerHTML = renderConsole();
      var sec = curSec();
      if (sec.wire) sec.wire();
      // Every panel below is el()-guarded, so this wires whatever this page happens to
      // show and skips the rest.
      eChannels();
      wireSecCards();
      save();
      return;
    }
    renderStepper();
    el("panel").innerHTML = STEPS[S.step].render();
    el("navProgress").textContent = "Paso " + (S.step + 1) + " de " + STEPS.length;
    el("navBack").style.visibility = S.step === 0 ? "hidden" : "visible";
    var next = el("navNext");
    next.textContent = S.step === STEPS.length - 1
      ? (hasAnyAgent() ? "Ir a mis agentes →" : "Cerrar asistente") : "Continuar →";
    STEPS[S.step].enter();
    save();
  }

  function go(i) {
    if (i < 0 || i > STEPS.length - 1) return;
    S.step = i; S._max = Math.max(S._max || 0, i);
    document.querySelector(".panel-wrap").scrollTop = 0;
    render();
  }

  el("navBack").onclick = function () { go(S.step - 1); };
  el("navNext").onclick = function () {
    if (S.step === STEPS.length - 1) {
      // Setup is over. Hand over to the console rather than to a dead tab: from here on
      // every question is "which agent, and what about it" - which is what it answers.
      if (hasAnyAgent()) {
        goSec("home", (S.applyResult && S.applyResult.agent && S.applyResult.agent.slug) || S.sel);
        return;
      }
      closeWizard(); return;
    }
    go(S.step + 1);
  };
  if (el("closeBtn")) el("closeBtn").onclick = closeWizard;
  if (el("toConsole")) el("toConsole").onclick = function () { goSec(S.sec || "home"); };

  function closeWizard() {
    api("shutdown", {});
    document.body.innerHTML =
      '<div style="display:grid;place-items:center;height:100vh;text-align:center;font-family:sans-serif">' +
      '<div><div style="font-size:52px">👋</div><h2>Puedes cerrar esta pestaña.</h2>' +
      '<p style="color:#888">Tu agente ya está configurándose en segundo plano.</p></div></div>';
  }

  // -- the console: agents first ---------------------------------------------
  // The wizard is a straight line - brain, Hermes, identity, channel, activate - and that
  // is exactly right the first time. It is wrong every time after, because almost
  // everything on its last page belongs to ONE agent and the sidebar never said which
  // one. So once agents exist, the sidebar stops listing installation steps and starts
  // listing agents: you pick one, its own settings appear underneath it, and the few
  // things that really are shared by the whole machine are grouped apart and labelled.
  function allAgents() {
    var ag = META.agents || {};
    return (ag.default ? [ag.default] : []).concat(ag.extra || []);
  }
  function agentBySlug(slug) {
    var all = allAgents(), i;
    for (i = 0; i < all.length; i++) if (all[i].slug === slug) return all[i];
    return null;
  }
  // The selected agent. Everything per-agent on screen resolves through here, so a wrong
  // answer would quietly configure somebody else's agent.
  function curAgent() { return agentBySlug(S.sel || "default") || allAgents()[0] || null; }
  function isAgentSec(sec) { return sec.scope === "agent"; }
  function isTeamSec(sec) { return sec.scope !== "agent" && sec.scope !== "dash"; }
  function curSec() {
    for (var i = 0; i < CONSOLE.length; i++) if (CONSOLE[i].id === S.sec) return CONSOLE[i];
    return CONSOLE[0];
  }
  function agentLabel(a) { return (a && (a.name || a.slug)) || "Tu agente"; }

  // -- a face per agent -------------------------------------------------------
  // The sidebar used to be a dot and a line of text for each agent, which reads as a list
  // of settings. They are workers, and a worker is recognised by face before the name is
  // read - so every agent has one, and it is never empty: initials on its own colour is
  // the floor, not a placeholder.
  //
  // That colour is the SAME one its Chrome window wears (wizard/avatars.py asks
  // browser_label for it), so the green face here and the green-framed window on the
  // taskbar are visibly one agent.
  var FACE_EMOJI = ["\u{1F916}", "\u{1F4BC}", "\u{1F4CA}", "\u{1F4DA}", "\u{1F50D}",
                    "\u{1F3A8}", "\u{1F527}", "\u{1F4E3}", "\u{1F3E5}", "\u{1F4C8}",
                    "\u{1F5C2}", "\u2699\uFE0F", "\u{1F680}", "\u{1F9ED}",
                    "\u{1F514}", "\u{1F4DD}"];
  var FACE_HEX = ["#5B7CFA", "#1E9E6A", "#D2803A", "#B45EC9",
                  "#CF5A72", "#2A9DB5", "#8A8F3C", "#C2543F"];

  // The same two letters wizard/avatars.py picks. Duplicated on purpose, and only for
  // the instant after a rename: asking the server for them would mean a round trip to
  // redraw a circle, and the next ordinary refresh brings its own answer anyway.
  function initialsOf(name) {
    var skip = { de: 1, del: 1, la: 1, el: 1, los: 1, las: 1, y: 1, the: 1, of: 1 };
    var words = String(name || "").split(/[\s_\-.]+/).filter(Boolean);
    var big = words.filter(function (w) { return !skip[w.toLowerCase()]; });
    if (!big.length) big = words;
    if (!big.length) return "?";
    if (big.length === 1) return big[0].slice(0, 2).toUpperCase();
    return (big[0].slice(0, 1) + big[1].slice(0, 1)).toUpperCase();
  }

  function faceOf(a) {
    var f = (a && a.look) || {};
    return { kind: f.kind || "initials", hex: avHex(f.hex),
             initials: f.initials || (a && agentLabel(a).slice(0, 2).toUpperCase()) || "?",
             emoji: f.emoji || "", v: f.v || 0 };
  }
  // The server only ever writes #RRGGBB, and this is still checked here: the value is
  // interpolated into a style attribute, which is the one place where trusting an upstream
  // string is how a colour becomes a payload.
  function avHex(v) { return /^#[0-9A-Fa-f]{6}$/.test(v || "") ? v : "#5B7CFA"; }

  function avatarHtml(a, cls) {
    var f = faceOf(a), slug = (a && a.slug) || "";
    var open = '<span class="av ' + (cls || "") + '" style="background:' + f.hex + '">';
    if (f.kind === "image") {
      return open + '<img src="/api/avatar?slug=' + encodeURIComponent(slug) +
        "&t=" + encodeURIComponent(TOKEN) + "&v=" + (f.v | 0) +
        '" alt="" draggable="false"></span>';
    }
    if (f.kind === "emoji") return open + '<span class="avem">' + esc(f.emoji) + "</span></span>";
    return open + '<span class="avin">' + esc(f.initials) + "</span></span>";
  }

  // A section is one page in the console, so its accordion is a click for nothing. Only
  // the outermost <details> goes: the fine-print folds inside it are still worth folding.
  function unfold(html) {
    var i = html.indexOf("<details");
    if (i < 0) return html;
    var a = html.indexOf("<summary>", i), b = html.indexOf("</summary>", a);
    if (a < 0 || b < 0) return html;
    var body = html.slice(b + "</summary>".length);
    var j = body.lastIndexOf("</details>");
    if (j >= 0) body = body.slice(0, j) + body.slice(j + "</details>".length);
    return html.slice(0, i) + body;
  }

  var CONSOLE = [
    // Machine-wide, and FIRST: the brain's login lives here, and an expired one silences
    // every agent at once. Scope "dash" keeps it out of both the per-agent list and the
    // team list, because it belongs above both.
    { id: "panel", scope: "dash", icon: "📊", label: "Panel",
      title: "Panel de Olivaw",
      lead: "Cómo está todo, de un vistazo: la sesión del cerebro, tus agentes y el equipo.",
      render: secDash, wire: eDash },
    { id: "home", scope: "agent", icon: "🏠", label: "Resumen",
      blurb: "Cómo está y qué puedes hacer con él",
      render: secAgentHome, wire: eAgentHome },
    // The same card the Resumen shows, on its own page: "where is Telegram?" was a real
    // question, and the answer cannot be "scroll down the front page".
    { id: "estado-canales", scope: "agent", icon: "📶", label: "Telegram y estado",
      blurb: "¿Está conectado? Reconectar",
      title: "Cómo le hablan",
      lead: "El estado de cada canal de este agente — su bot de Telegram, WhatsApp y los " +
            "demás — y qué hacer si alguno falla.",
      render: function () { return connCard().replace("<h2>Cómo le hablan</h2>", ""); },
      wire: loadConn },
    // WhatsApp gets its own page rather than a <details> among five others: it is the
    // channel with STATE the owner needs to see (is it connected? which numbers?) and the
    // only one that can have several accounts on one agent.
    { id: "whatsapp", scope: "agent", icon: "💬", label: "WhatsApp",
      blurb: "Números conectados y estado",
      title: "WhatsApp de este agente",
      lead: "Un agente puede atender <b>varios números a la vez</b> con las mismas " +
            "instrucciones. Cada línea tiene su propia sesión y su propia lista de quién " +
            "puede escribirle.",
      render: secNumbers, wire: eNumbers },
    { id: "grupos", scope: "agent", icon: "👥", label: "Grupos de Telegram",
      blurb: "Lee el grupo, contesta si lo etiquetan",
      title: "Este agente en grupos de Telegram",
      lead: "Agrégalo a un grupo y <b>lee todo lo que se dice</b>, pero solo contesta " +
            "cuando alguien lo <b>etiqueta</b> (@) o le responde.",
      render: secTgGroups, wire: eTgGroups },
    { id: "hablar", scope: "agent", icon: "🖥️", label: "Háblale desde aquí",
      blurb: "Sin pasar por Telegram",
      title: "Háblale desde esta pantalla",
      lead: "El mismo agente que te contesta por Telegram — con su memoria, sus " +
            "habilidades y su forma de ser. Sólo que aquí, sin teléfono.",
      render: secTalk, wire: eTalk },
    // Its OWN routines, on its own page. The machine-wide list is still there under
    // "El equipo" - this is the same jobs seen from the one agent that runs them, which
    // is where the owner is standing when she wonders why this one messages her at 3am.
    { id: "tareas", scope: "agent", icon: "🌙", label: "Lo que hace solo",
      blurb: "Sus tareas programadas",
      title: "Lo que hace solo",
      lead: "Las tareas que este agente ejecuta sin que se lo pidas, y <b>cuánto ruido " +
            "hace cada una</b> cuando termina.",
      render: secAgentTasks },
    { id: "canales", scope: "agent", icon: "🔗", label: "Otros canales",
      blurb: "Correo, Slack, webhooks",
      title: "Por dónde más puede hablarle la gente",
      lead: "Telegram y WhatsApp tienen su propia página. Aquí van los demás — y cada uno " +
            "queda guardado en <b>este</b> agente, no en los otros.",
      render: function () {
        return secGoogle() + secSlack() + secWebhook() + secSmtp();
      } },
    { id: "gasto", scope: "agent", icon: "⏱️", label: "Conversación y gasto",
      blurb: "Cada cuánto empieza de cero",
      title: "Cuánto dura cada conversación",
      render: function () { return unfold(secPolicy()) + secGrouping() + secLimits(); } },
    { id: "recuerdos", scope: "agent", icon: "🗂️", label: "Recordar conversaciones",
      blurb: "Que retome un hilo anterior",
      title: "Que recuerde y retome lo hablado",
      render: function () { return unfold(secHistory()); } },
    { id: "habilidades", scope: "agent", icon: "🧰", label: "Lo que sabe hacer",
      blurb: "Navegador, imágenes y conectores",
      title: "Lo que este agente sabe hacer",
      lead: "Navegar por internet, generar imágenes y conectarse a herramientas externas.",
      render: function () { return secBrowser() + secImages() + secMcp(); } },
    // The same map as "El equipo", seen from one agent. Here because that is where the
    // owner is standing when the question comes up - she has just created an agent and is
    // looking at its page wondering why nobody talks to it.
    { id: "conexiones", scope: "agent", icon: "🤝", label: "Con quién habla",
      blurb: "Sus conexiones con los demás",
      title: "Con quién habla este agente",
      lead: "Qué otros agentes puede consultar, cuáles pueden consultarle a él, y " +
            "<b>qué le dice a cada uno cuándo escribir</b>. Cada sentido lleva su propia " +
            "instrucción: son dos encargos distintos, no uno repetido.",
      render: secAgentTeam, wire: eAgentTeam },

    { id: "entre-agentes", scope: "team", icon: "🗺️", label: "El equipo",
      title: "El equipo: quién habla con quién",
      lead: "Tus agentes saben cosas distintas, y a veces el que recibe la pregunta no es " +
            "el que tiene la respuesta. Aquí decides <b>quién puede preguntarle a quién, " +
            "y para qué</b>. No es una recomendación: es la puerta — lo que no esté " +
            "dibujado aquí, se rechaza.",
      render: secTeam, wire: eTeam },
    { id: "rutinas", scope: "team", icon: "🌙", label: "Rutinas automáticas",
      title: "Rutinas automáticas",
      lead: "Igual que una persona: de madrugada repasa el día y guarda lo que importa; " +
            "los domingos revisa su semana y se corrige. " +
            "<span class=\"muted\">Se programan para el agente principal.</span>",
      render: function () { return secRoutines(true); } },
    { id: "conversaciones", scope: "team", icon: "💬", label: "Conversaciones",
      title: "Conversaciones de todos tus agentes",
      lead: "Lo que está trabajando ahora, lo nuevo para ti y lo reciente — por Telegram, " +
            "WhatsApp, el teléfono o aquí. Las rutinas tienen su propio lugar.",
      render: secInbox, wire: eInbox },
    { id: "resultados", scope: "team", icon: "🗂️", label: "Resultados de rutinas",
      title: "Lo que producen tus rutinas",
      lead: "Cada rutina con su historial, aparte de las conversaciones. Marca dos " +
            "resultados para compararlos lado a lado.",
      render: secResults, wire: eResults },
    { id: "propuestas", scope: "team", icon: "💡", label: "Lo que propone",
      title: "Lo que Olivaw propone",
      lead: "Cuando ve algo que podría hacer por ti, lo propone aquí y espera. No construye " +
            "nada sin tu sí — y lo que descartes no vuelve a proponerlo.",
      render: function () { return secProposals(true); } },
    { id: "llaves", scope: "agent", icon: "🔑", label: "Llaves y contraseñas",
      blurb: "Para entrar en sitios por ti",
      title: "Las llaves que este agente puede usar",
      lead: "Para entrar en sitios por ti — Google, un banco, un panel — sin que la " +
            "contraseña pase nunca por la conversación. Tú la escribes aquí una vez; " +
            "él la usa sin verla, sólo en el sitio para el que es, y cada uso queda " +
            "anotado abajo.",
      render: secCreds, wire: eCreds },
    { id: "uso", scope: "team", icon: "📊", label: "Cuánto trabajan",
      title: "Cuánto trabaja cada agente",
      lead: "Conversaciones, mensajes, herramientas y tokens — por agente y por equipo. Lo cuenta Hermes, que lleva la misma ficha de cada conversación sea cual sea el cerebro detrás, así que aquí salen igual Claude Code y Codex.",
      render: secUsage, wire: eUsage },
    { id: "memoria", scope: "team", icon: "📓", label: "Leer su memoria",
      title: "Su memoria, en Obsidian",
      lead: "Lo que tu agente recuerda son notas de texto. En Obsidian puedes leerlas, " +
            "corregirlas y ver cómo se conectan.",
      render: function () { return secVault(true); } },
    { id: "mudanza", scope: "team", icon: "📦", label: "Respaldo y mudanza",
      title: "Todo Olivaw en una carpeta",
      lead: "Guarda a tus agentes en una sola carpeta que puedes copiar a una memoria USB, " +
            "a tu nube o a una computadora nueva — y desde ahí traerlos de vuelta.",
      render: secPortable, wire: ePortable },
    { id: "respaldo", scope: "team", icon: "☁️", label: "Respaldo en GitHub",
      title: "Respaldo en GitHub",
      lead: "Cada noche, la carpeta de trabajo de cada agente y su diario del día se suben a " +
            "un repositorio <b>privado</b> de tu GitHub. Lo enciendes agente por agente.",
      render: secBackup, wire: eBackup },
    { id: "hq", scope: "team", icon: "🛟", label: "Olivaw HQ",
      title: "Olivaw HQ",
      lead: "El equipo que te acompaña con Olivaw. Con tu permiso, recibe un informe " +
            "semanal de cómo lo usas, para recomendarte mejoras, y su agente de soporte " +
            "te ayuda a cualquier hora. Tú decides qué se comparte y qué puede hacer.",
      render: secHq, wire: eHq },
    { id: "cerebro", scope: "team", icon: "⚙️", label: "El cerebro y Hermes",
      title: "El cerebro y el motor",
      lead: "Quién razona por tus agentes y qué ejecuta sus acciones. Es <b>compartido</b>: " +
            "lo que cambies aquí les afecta a todos.",
      render: secBrain, wire: eBrain },
    { id: "telefono", scope: "team", icon: "📱", label: "Tu teléfono",
      title: "Olivaw en tu teléfono",
      lead: "Enlaza un teléfono y lleva a tus agentes encima: verlos, hablarles, revisar " +
            "sus rutinas. Cada teléfono lleva sólo los permisos que le des, y puedes " +
            "quitárselos — o borrarlo — en cualquier momento.",
      render: secPhone, wire: ePhone },
    { id: "version", scope: "team", icon: "🔄", label: "Versión y actualizaciones",
      title: "Versión y actualizaciones",
      lead: "Olivaw se actualiza solo cuando nadie lo está usando. Aquí ves en qué " +
            "versión estás y puedes forzarlo si no quieres esperar.",
      render: secUpdate, wire: eUpdate }
  ];

  // -- how the menu is grouped ------------------------------------------------------
  // The sidebar used to be every page in the order it was written, eleven under an agent
  // and fourteen under the team, and the owner could not find "Grupos de Telegram" in it.
  // So pages sit under a few plain questions. A page missing from this table is not lost:
  // it lands under "Más", which is the cue to give it a home here.
  var SEC_GROUPS = {
    agent: [
      ["Cómo le hablan", ["estado-canales", "whatsapp", "grupos", "canales", "hablar"]],
      ["Qué sabe y qué hace", ["habilidades", "llaves", "tareas", "conexiones"]],
      ["Memoria y gasto", ["gasto", "recuerdos"]]
    ],
    team: [
      ["Lo que está pasando", ["conversaciones", "resultados", "propuestas", "uso"]],
      ["Cómo trabajan juntos", ["entre-agentes", "rutinas", "memoria"]],
      ["Tus datos", ["mudanza", "respaldo"]],
      ["Olivaw", ["cerebro", "telefono", "hq", "version"]]
    ]
  };
  // Words people actually type, beyond the label: what the page is ABOUT.
  var SEC_KEYS = {
    home: "nombre foto cara pausar reanudar eliminar borrar reconfigurar equipo estado",
    "estado-canales": "telegram bot token conectado reconectar desconectado canal whatsapp",
    whatsapp: "numero numeros qr linea telefono vincular",
    grupos: "telegram grupo grupos etiquetar etiqueta mencion arroba botfather privacidad " +
            "permisos personas bloquear",
    canales: "correo email gmail google calendar slack webhook smtp",
    hablar: "chat escribir conversar pantalla",
    habilidades: "navegador chrome imagenes fotos mcp conectores herramientas skills",
    llaves: "contrasena contrasenas password claves boveda login sitios",
    tareas: "cron programadas horario rutinas avisos",
    conexiones: "otros agentes intercom preguntar",
    gasto: "tokens limite limites sesion costo contexto agrupar mensajes",
    recuerdos: "historial memoria hilo retomar",
    "entre-agentes": "mapa equipos permisos quien habla",
    rutinas: "noche semanal dormir sueno memoria resumen",
    conversaciones: "pendientes bandeja nuevas recientes",
    resultados: "rutinas salidas comparar historial",
    propuestas: "sugerencias aprobar ideas",
    uso: "estadisticas tokens mensajes trabajo",
    memoria: "obsidian notas boveda",
    mudanza: "exportar importar usb copia carpeta mover",
    respaldo: "github backup nube",
    hq: "soporte ayuda informe reparaciones permisos",
    cerebro: "claude codex modelo login sesion motor hermes",
    telefono: "movil celular android app emparejar",
    version: "actualizar actualizacion update"
  };

  // [[title, [sections…]], …] for one half of the menu, in table order, leftovers last.
  function secGroups(scope) {
    var pick = scope === "agent" ? isAgentSec : isTeamSec;
    var mine = CONSOLE.filter(function (x) { return pick(x) && x.id !== "home"; });
    var byId = {}, used = {};
    mine.forEach(function (x) { byId[x.id] = x; });
    var out = [];
    (SEC_GROUPS[scope] || []).forEach(function (g) {
      var list = g[1].filter(function (id) { return byId[id]; })
        .map(function (id) { used[id] = 1; return byId[id]; });
      if (list.length) out.push([g[0], list]);
    });
    var rest = mine.filter(function (x) { return !used[x.id]; });
    if (rest.length) out.push(["Más", rest]);
    return out;
  }

  function fold(s) {
    return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }

  // Every page (and agent) whose words contain everything typed, best first: a hit in
  // the label beats a hit in the description beats a hit in the search words.
  function navSearch(q) {
    var words = fold(q).split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    var hits = [];
    CONSOLE.forEach(function (x) {
      var lab = fold(x.label), more = fold([x.blurb, x.title, x.lead].join(" ")
        .replace(/<[^>]+>/g, " ")), keys = fold(SEC_KEYS[x.id]);
      var all = lab + " " + more + " " + keys, score = 0, ok = true;
      words.forEach(function (w) {
        if (all.indexOf(w) < 0) { ok = false; return; }
        score += lab.indexOf(w) >= 0 ? 3 : (more.indexOf(w) >= 0 ? 2 : 1);
      });
      if (ok) hits.push({ sec: x, score: score });
    });
    allAgents().forEach(function (a) {
      var n = fold(agentLabel(a));
      if (words.every(function (w) { return n.indexOf(w) >= 0; }))
        hits.push({ agent: a, score: 4 });
    });
    hits.sort(function (a, b) { return b.score - a.score; });
    return hits.slice(0, 12);
  }

  function goSec(id, slug) {
    if (slug) S.sel = slug;
    S.sec = id; S.view = "console";
    for (var i = 0; i < CONSOLE.length; i++) {
      if (CONSOLE[i].id === id) { S.nav = navOf(CONSOLE[i]); break; }
    }
    save();
    var w = document.querySelector(".panel-wrap"); if (w) w.scrollTop = 0;
    render();
  }
  // Leaving the console for the wizard: creating an agent, or reconfiguring one.
  function enterSetup(step) {
    S.view = "setup"; S.step = step; S._max = Math.max(S._max || 0, step);
    save(); render();
  }

  function dotClass(a) {
    if (a.missing_profile) return "err";
    if (a.gateway_running === true) return "ok";
    if (a.gateway_running === false) return "off";
    return "unk";
  }

  // Which half of the console a section belongs to, so that jumping to one from anywhere
  // - a card on the dashboard, a button on a profile - also moves the pill. Landing on a
  // page the sidebar says you are not on is the kind of small lie that makes a UI feel
  // broken.
  function navOf(sec) { return isTeamSec(sec) ? "equipo" : "agentes"; }

  function renderNavPill() {
    var p = el("navPill");
    if (!p) return;
    var tabs = [["agentes", "👥", "Agentes"], ["equipo", "🗺️", "Equipo"]];
    p.innerHTML = tabs.map(function (t) {
      return '<button class="npb' + (S.nav === t[0] ? " on" : "") + '" data-nav="' + t[0] +
        '" role="tab" aria-selected="' + (S.nav === t[0]) + '">' +
        '<span class="npi">' + t[1] + "</span>" + esc(t[2]) + "</button>";
    }).join("");
    Array.prototype.forEach.call(p.querySelectorAll("[data-nav]"), function (b) {
      b.onclick = function () {
        var want = b.getAttribute("data-nav");
        if (S.nav === want) return;
        S.nav = want;
        // Switching halves lands on that half's front page rather than leaving the panel
        // showing a page the new list does not contain.
        S.sec = want === "equipo" ? "entre-agentes" : "home";
        save(); render();
      };
    });
  }

  function stateWord(a) {
    if (a.missing_profile) return "Le falta su perfil";
    if (a.gateway_running === true) return "Encendido";
    if (a.gateway_running === false) return "Pausado";
    return "No pude comprobarlo";
  }

  function treeAgentRow(a, cur, sec) {
    var on = !!(cur && a.slug === cur.slug);
    var html = '<div class="tnode' + (on ? " on" : "") + '">' +
      '<div class="tnode-top" data-agent="' + esc(a.slug) + '" tabindex="0">' +
      avatarHtml(a, "av-sm") +
      '<span class="tname">' + esc(agentLabel(a)) + '</span>' +
      (a.is_default ? '<span class="tflag">principal</span>' : '') +
      '<span class="tdot ' + dotClass(a) + '" title="' + esc(stateWord(a)) + '"></span></div>';
    if (on) {
      var kid = function (x) {
        return '<div class="tkid' + (x.id === sec.id ? " active" : "") +
          '" data-sec="' + x.id + '" tabindex="0"><span class="tico">' + x.icon +
          '</span>' + esc(x.label) + '</div>';
      };
      html += '<div class="tkids">' + kid(CONSOLE.filter(function (x) {
        return x.id === "home"; })[0]) +
        secGroups("agent").map(function (g) {
          return '<div class="tkgrp">' + esc(g[0]) + '</div>' + g[1].map(kid).join("");
        }).join("") + '</div>';
    }
    return html + '</div>';
  }

  // The search box lives outside the tree (index.html), so redrawing the tree on every
  // key never takes the cursor away from it.
  var NAVQ = { q: "" };
  function navClear() {
    NAVQ.q = "";
    var i = el("navSearch"); if (i) i.value = "";
  }
  function wireNavSearch() {
    var i = el("navSearch");
    if (!i || i._wired) return;
    i._wired = true;
    i.oninput = function () { NAVQ.q = i.value.trim(); renderTree(); };
    i.onkeydown = function (e) {
      if (e.key === "Escape") { navClear(); renderTree(); }
      if (e.key === "Enter") {
        var first = document.querySelector("#navTree .tkid.first");
        if (first) first.click();
      }
    };
  }

  function renderTree() {
    var t = el("navTree");
    if (!t) return;
    renderNavPill();
    var cur = curAgent(), sec = curSec(), html = "";
    html += CONSOLE.filter(function (x) { return x.scope === "dash"; }).map(function (x) {
      return '<div class="tkid flat top' + (x.id === sec.id ? " active" : "") +
        '" data-sec="' + x.id + '" tabindex="0"><span class="tico">' + x.icon + '</span>' +
        esc(x.label) + '</div>';
    }).join("");
    if (NAVQ.q) {
      var hits = navSearch(NAVQ.q);
      html += '<div class="tree-h">Resultados</div>';
      html += hits.length ? hits.map(function (h, i) {
        if (h.agent) {
          return '<div class="tkid flat' + (i === 0 ? " first" : "") + '" data-agent="' +
            esc(h.agent.slug) + '" tabindex="0">' + avatarHtml(h.agent, "av-sm") +
            '<span class="grow">' + esc(agentLabel(h.agent)) +
            '<span class="tkwhere">Agente</span></span></div>';
        }
        var where = isAgentSec(h.sec) ? "De " + agentLabel(cur)
          : (h.sec.scope === "dash" ? "Panel" : "Todo el equipo");
        return '<div class="tkid flat' + (i === 0 ? " first" : "") + '" data-sec="' +
          h.sec.id + '" tabindex="0"><span class="tico">' + h.sec.icon + '</span>' +
          '<span class="grow">' + esc(h.sec.label) + '<span class="tkwhere">' +
          esc(where) + '</span></span></div>';
      }).join("") : '<div class="muted small" style="padding:6px 10px">Nada con eso. ' +
        'Prueba otra palabra: «telegram», «correo», «respaldo»…</div>';
    } else if (S.nav === "equipo") {
      // "not an agent section" would now also catch the dashboard, which already has its
      // own entry above. Team sections are the ones that are neither.
      secGroups("team").forEach(function (g) {
        html += '<div class="tree-h">' + esc(g[0]) + '</div>';
        html += g[1].map(function (x) {
          return '<div class="tkid flat' + (x.id === sec.id ? " active" : "") +
            '" data-sec="' + x.id + '" tabindex="0"><span class="tico">' + x.icon +
            '</span>' + esc(x.label) + '</div>';
        }).join("");
      });
    } else {
      html += '<div class="tree-h">Tus agentes</div>';
      allAgents().forEach(function (a) { html += treeAgentRow(a, cur, sec); });
      html += '<div class="tnew" id="treeNew" tabindex="0">➕ Crear un agente nuevo</div>';
    }
    t.innerHTML = html;

    function act(node, fn) {
      node.onclick = fn;
      node.onkeydown = function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fn(); }
      };
    }
    Array.prototype.forEach.call(t.querySelectorAll("[data-agent]"), function (n) {
      act(n, function () {
        navClear();
        // Keep the section when switching agents: comparing the same panel across two
        // agents is one click, not four.
        goSec(isAgentSec(curSec()) ? curSec().id : "home", n.getAttribute("data-agent"));
      });
    });
    Array.prototype.forEach.call(t.querySelectorAll("[data-sec]"), function (n) {
      act(n, function () { navClear(); goSec(n.getAttribute("data-sec")); });
    });
    wireNavSearch();
    var nb = el("treeNew");
    if (nb) act(nb, function () {
      resetAgentFields();
      S.agent = { mode: "new", isolate_claude: false };
      enterSetup(1);
    });
  }

  // -- the agent's own front page ---------------------------------------------
  // -- the agent's own page: a profile, not an index of settings ---------------
  // What changed and why: this page used to open with a heading and a list of facts, and
  // everything that identifies the agent - its name, its face, which team it is in - was
  // either elsewhere or nowhere. An owner with seven of them was reading a configuration
  // screen when what she wanted was to look at a worker and see who it is.
  function secAgentHome() {
    var a = curAgent();
    if (!a) {
      return '<h1>Todavía no hay ningún agente</h1><p class="lead">Crea el primero desde ' +
        '«Crear un agente nuevo».</p>';
    }
    var owner = (a.owners && a.owners[0]) ? (a.owners[0].name || a.owners[0].user_id) : "";
    var warn = "";
    if (a.missing_profile) {
      warn = '<div class="callout warn"><b>Le falta su perfil.</b> Su configuración de Hermes ' +
        'ya no está en este equipo, así que no puede arrancar. Pulsa «Restaurar» para volver ' +
        'a escribirla.</div>';
    } else if (a.gateway_running === false) {
      warn = '<div class="callout warn"><b>Está pausado.</b> No le llega ningún mensaje, por ' +
        'ningún canal, hasta que lo reanudes.</div>';
    } else if (a.paused) {
      // Before "cannot think": a bridge out of quota still answers its health check, and
      // the true sentence here is the one that says when it comes back.
      warn = '<div class="callout warn"><b>En pausa por su límite de uso.</b> Se reinicia ' +
        esc(a.paused.when) + '; a esa hora retoma sola lo que quedó pendiente. Los ' +
        'mensajes que le lleguen mientras tanto reciben ese mismo aviso.</div>';
    } else if (a.gateway_running === true && a.bridge_up === false) {
      warn = '<div class="callout warn"><b>Escucha, pero no puede pensar.</b> Está atendiendo ' +
        'mensajes y su puente con el cerebro no responde en el puerto ' + esc(a.port) + '. ' +
        'Si no se arregla solo, usa 🆘 abajo a la izquierda.</div>';
    }
    var facts = "";
    facts += sumline(a.gateway_running === true ? "🟢" : (a.gateway_running === false ? "⏸️" : "❔"),
      "Estado", a.gateway_running === true ? "Encendido, atendiendo mensajes"
        : a.gateway_running === false ? "Pausado" : "No pude comprobarlo");
    facts += sumline("🧠", "Su cerebro",
      a.bridge_up ? "Conectado (puente en el puerto " + a.port + ")"
                  : "El puente del puerto " + a.port + " no responde");
    facts += sumline("👤", "Quién puede darle órdenes", owner || "Nadie todavía");
    if (a.workspace) facts += sumline("📁", "Su carpeta de trabajo", a.workspace);
    facts += sumline("🧩", "Su perfil de Hermes", a.profile || a.slug);

    var actions = '<button class="btn btn-soft btn-sm" data-act="reconfigure" data-slug="' +
      esc(a.slug) + '">Reconfigurar</button>';
    if (!a.is_default) {
      if (a.missing_profile)
        actions += ' <button class="btn btn-soft btn-sm" data-act="restore" data-slug="' +
          esc(a.slug) + '">Restaurar</button>';
      actions += (a.gateway_running
        ? ' <button class="btn btn-soft btn-sm" data-act="stop" data-slug="' + esc(a.slug) + '">Pausar</button>'
        : ' <button class="btn btn-soft btn-sm" data-act="start" data-slug="' + esc(a.slug) + '">Reanudar</button>');
      actions += ' <button class="btn btn-soft btn-sm" data-act="reset" data-slug="' + esc(a.slug) +
        '" style="color:var(--err)">Eliminar</button>';
    }
    var grid = secGroups("agent").map(function (g) {
      return '<h3 class="secgrp">' + esc(g[0]) + '</h3><div class="secgrid">' +
        g[1].map(function (x) {
          return '<div class="seccard" data-sec="' + x.id + '" tabindex="0">' +
            '<span class="secico">' + x.icon + '</span>' +
            '<b>' + esc(x.label) + '</b>' +
            '<span class="muted small">' + esc(x.blurb || "") + '</span></div>';
        }).join("") + '</div>';
    }).join("");

    return profileHead(a) + faceBox(a) + nameBox(a) + warn +
      '<div class="card pad"><ul class="filelist">' + facts + '</ul>' +
      '<div class="row" style="margin-top:12px">' + actions + '</div>' +
      '<span class="pill" data-pill="' + esc(a.slug) + '" style="display:none;margin-top:8px"></span></div>' +
      connCard() +
      '<h2>¿Qué quieres ajustar de ' + esc(agentLabel(a)) + '?</h2>' + grid;
  }

  // ── how the agent is reachable, always on screen ─────────────────────────────
  // The owner could not tell whether WhatsApp was connected: the state existed, but only
  // inside the setup flow, behind a <details>, next to a button that started a pairing.
  // So it is a card on the agent's own front page now, and it paints from local state
  // first (instant) and then refines with what Telegram itself says. One server call for
  // all of it - see wizard/connections.py - so two panels cannot disagree.
  function connCard() {
    return '<h2>Cómo le hablan</h2>' +
      '<div class="card pad" id="connCard"><span class="muted small">Comprobando…</span></div>';
  }

  // Which row is open, and the last full answer. Kept outside the paint because the card
  // paints twice - once from disk, once from the network - and a row the owner opened must
  // not close under her hand when the slow pass lands.
  var CONN = { open: "", snap: null, logs: null };

  function connDot(state) {
    var m = { ok: ["dot-ok", "Conectado"], warn: ["dot-warn", "Atención"],
              off: ["dot-off", "Sin configurar"], checking: ["dot-wait", "Comprobando"] };
    var v = m[state] || m.off;
    return '<span class="cdot ' + v[0] + '" title="' + v[1] + '"></span>';
  }

  // What to DO about each verdict, in the row that reports it. The detail sentence says
  // what is true; this says what the owner's next move is - and, where it matters more,
  // which move not to make. telegram_down is the one worth reading twice: the fix that
  // suggests itself is a new token, and taking it destroys the working one.
  var CONN_FIX = {
    token_rejected: "Abre @BotFather, envía <code>/token</code>, elige este bot y pega aquí " +
      "el token nuevo. El anterior dejó de servir en cuanto generaste otro.",
    token_rejected_log: "Pulsa «Reconectar»: el motor arrancará otra vez y tomará el token " +
      "que hay ahora.",
    telegram_down: "No hay nada que arreglar en este equipo y <b>no generes un token nuevo</b>: " +
      "el actual sirve. Reconectar tampoco cambia nada — el motor ya reintenta solo cada " +
      "pocos minutos. Vuelve a comprobar dentro de un rato.",
    telegram_busy: "Espera unos minutos y vuelve a comprobar. No toques el token.",
    telegram_slow: "Es Telegram, no tu conexión. Vuelve a comprobar dentro de un rato; el " +
      "motor sigue reintentando por su cuenta.",
    telegram_refused: "Vuelve a comprobar en un rato. Si sigue igual, el registro de abajo " +
      "dice exactamente qué contesta Telegram.",
    webhook_set: "Ese bot tiene un webhook puesto y por eso no recibe nada por aquí. " +
      "Quítalo (o usa otro bot) y vuelve a comprobar.",
    gateway_down: "El motor de este agente no está corriendo: pulsa «Reconectar».",
    no_token: "Este agente todavía no tiene bot. Ábrelo en «Telegram» y pega el token.",
    unreachable: "Este equipo no pudo hablar con Telegram. Comprueba la conexión y vuelve " +
      "a intentarlo.",
    unreachable_tls: "Lo resuelve tu departamento de sistemas: instalar el certificado raíz " +
      "de la empresa en Windows, o excluir api.telegram.org de la inspección.",
    unreachable_network: "Es la red o el DNS de este equipo, no el token."
  };

  function connFacts(rows) {
    return '<ul class="cfacts">' + rows.filter(Boolean).map(function (r) {
      return '<li><span class="ck">' + esc(r[0]) + '</span><span class="cv">' +
        (r[2] ? r[1] : esc(r[1])) + '</span></li>';
    }).join("") + '</ul>';
  }

  function connBtn(id, label, primary) {
    return '<button class="btn ' + (primary ? "btn-primary" : "btn-soft") +
      ' btn-xs" data-conn="' + id + '">' + esc(label) + '</button>';
  }

  // Every row ends in the same two questions - what do I know about this channel, and what
  // can I press. Built per channel rather than generically: "reconnect" means a gateway
  // restart for three of them and nothing at all for the brain, and a button that is there
  // for symmetry is a button that lies.
  function connBody(label, snap) {
    var acts = "", facts = "", note = "";
    if (label === "Telegram") {
      var tg = snap.telegram || {};
      note = CONN_FIX[tg.state] || "";
      facts = connFacts([
        tg.bot ? ["Bot", "@" + tg.bot] : ["Bot", "sin bot configurado"],
        ["Motor", snap.gateway && snap.gateway.running === true ? "encendido"
          : (snap.gateway && snap.gateway.running === false ? "detenido" : "sin comprobar")],
        ["Dueño", tg.has_owner ? "solo tú puedes darle órdenes 🔒"
          : "abierto: cualquiera que lo encuentre puede escribirle"],
        ["Avisos programados", tg.has_home ? "tienen canal a donde llegar"
          : "sin canal principal"],
        tg.api_up ? ["Telegram desde este equipo", "responde ✓"] : null
      ]);
      acts = connBtn("reconnect", "Reconectar", !tg.ok) + connBtn("recheck", "Volver a comprobar") +
        connBtn("logs", "Ver el registro") + connBtn("go:canales", "Cambiar el token");
    } else if (label === "WhatsApp") {
      var wa = snap.whatsapp || {};
      facts = '<ul class="cfacts">' + (wa.numbers || []).map(function (n) {
        var st = !n.linked ? "off" : (n.connected ? "ok" : ("live" in n ? "warn" : "ok"));
        var say = !n.linked ? "sin vincular"
          : (n.connected ? "conectado" : ("live" in n ? "vinculado, pero sin conexión ahora"
                                                      : "vinculado"));
        return '<li><span class="ck">' + connDot(st) + esc(n.label) + '</span>' +
          '<span class="cv">' + esc(say) + '</span></li>';
      }).join("") + '</ul>';
      if (wa.probed && !wa.live_count) {
        note = "El teléfono sigue vinculado: no hace falta volver a escanear nada. Lo que " +
          "está caído es la conexión, y «Reconectar» la levanta.";
      }
      acts = connBtn("reconnect", "Reconectar", !!(wa.probed && !wa.live_count)) +
        connBtn("recheck", "Volver a comprobar") +
        connBtn("go:whatsapp", wa.linked_count ? "Administrar los números" : "Vincular un número");
    } else if (label === "Desde esta pantalla") {
      var tk = snap.talk || {};
      facts = connFacts([
        ["Activado", tk.enabled ? "sí" : "no"],
        ["Escuchando", tk.ready ? "sí" : (tk.checking ? "comprobando…" : "no")]
      ]);
      acts = (tk.enabled && !tk.ready ? connBtn("reconnect", "Reconectar", true) : "") +
        connBtn("recheck", "Volver a comprobar") + connBtn("go:hablar", "Abrir el chat");
    } else {
      var br = snap.brain || {}, bg = snap.bridge || {};
      facts = connFacts([
        ["Cerebro", br.label || "—"],
        ["Según", br.source_label || "—"],
        ["Puede pensar", br.available ? "sí" : "no"],
        bg.port ? ["Su puente", (bg.up ? "responde en el puerto " : "no responde en el puerto ") +
          bg.port + (bg.version ? " (v" + bg.version + ")" : "")] : null
      ]);
      // No "reconnect" here on purpose: the brain's bridge is the supervisor's to restart,
      // and what actually fails is the session behind it - which is the front page's
      // button, because it is shared by every agent on this machine.
      acts = connBtn("session", "Revisar la sesión", !br.available) +
        connBtn("recheck", "Volver a comprobar") + connBtn("go:cerebro", "Abrir el cerebro");
    }
    return '<div class="cbody">' +
      (note ? '<div class="callout warn small">' + note + '</div>' : "") +
      facts + '<div class="row cacts">' + acts + '</div>' +
      (CONN.open === label && CONN.logs ? connLogs() : "") + '</div>';
  }

  function connLogs() {
    var d = CONN.logs;
    if (!d.lines || !d.lines.length) {
      return '<div class="small muted" style="margin-top:8px">El registro no tiene avisos ' +
        'recientes de este agente.</div>';
    }
    return '<div class="loglist">' + d.lines.map(function (l) {
      return '<div class="logline"><span class="lts">' + esc(l.ts.slice(5, 16)) + '</span>' +
        '<span class="llv ' + (l.level === "ERROR" || l.level === "CRITICAL" ? "err" : "warn") +
        '">' + esc(l.logger) + '</span><span class="ltx">' + esc(l.text) + '</span></div>';
    }).join("") + '</div>';
  }

  function paintConn(snap) {
    var box = el("connCard");
    if (!box) return;
    if (!snap || !snap.channels) {
      box.innerHTML = '<span class="muted small">No pude comprobarlo.</span>';
      return;
    }
    CONN.snap = snap;
    // The jump link stays on the collapsed row. "Revisar" opens the diagnosis and the
    // buttons; "abrir" is still the one-click way to the page that configures the channel,
    // and burying it behind the toggle would have taken away a working path to add one.
    var jump = { "Telegram": "canales", "WhatsApp": "whatsapp",
                 "Desde esta pantalla": "hablar" };
    box.innerHTML = '<ul class="connlist">' + snap.channels.map(function (c) {
      var open = CONN.open === c.label;
      // The brain row is the one that does not link anywhere agent-scoped: it is shared.
      var go = ' <a href="#" class="clink" data-goto="' + (jump[c.label] || "cerebro") +
        '">abrir</a>';
      return '<li' + (open ? ' class="copen"' : '') + '>' +
        connDot(c.state) + '<span class="cico">' + c.icon + '</span>' +
        '<div class="chead"><b>' + esc(c.label) + '</b>' +
        '<button class="cmore" data-row="' + esc(c.label) + '" aria-expanded="' + open + '">' +
        (open ? "ocultar" : "revisar") + '</button></div>' +
        '<span class="muted small cdet">' + esc(c.detail || "") + go + '</span>' +
        (open ? connBody(c.label, snap) : "") + '</li>';
    }).join("") + '</ul>' +
      '<div class="row connacts">' +
      '<button class="btn btn-soft btn-sm" data-conn="reconnect">🔌 Reconectar</button>' +
      '<button class="btn btn-soft btn-sm" data-conn="recheck">Revisar todo</button>' +
      '<span class="pill" id="connPill" style="display:none"></span></div>' +
      (snap.fast ? '<div class="small muted" style="margin-top:8px">Comprobando con ' +
        'Telegram…</div>' : '');
    wireConn(box);
  }

  function wireConn(box) {
    Array.prototype.forEach.call(box.querySelectorAll("[data-goto]"), function (n) {
      n.onclick = function (e) { e.preventDefault(); goSec(n.getAttribute("data-goto")); };
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-row]"), function (n) {
      n.onclick = function () {
        var want = n.getAttribute("data-row");
        CONN.open = (CONN.open === want) ? "" : want;
        CONN.logs = null;
        paintConn(CONN.snap);
      };
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-conn]"), function (n) {
      n.onclick = function () { connAct(n.getAttribute("data-conn"), n); };
    });
  }

  function connPill(cls, text) {
    var p = el("connPill");
    if (!p) return;
    p.style.display = "inline-flex";
    p.className = "pill " + cls;
    p.innerHTML = (cls === "load" ? '<span class="spinner"></span>' : "") + esc(text);
  }

  function connAct(what, btn) {
    var prof = targetProfile();
    if (what.indexOf("go:") === 0) { goSec(what.slice(3)); return; }
    // The session is one login for the whole machine, and the front page is where it is
    // reported and renewed. Sending the owner there beats a second button that would have
    // to keep its own copy of that state in an agent's panel.
    if (what === "session") { goSec("panel"); return; }
    if (what === "logs") {
      btn.disabled = true;
      api("connections/logs", { profile: prof }).then(function (d) {
        CONN.logs = d || { lines: [] };
        paintConn(CONN.snap);
      });
      return;
    }
    if (what === "recheck") {
      connPill("load", "Comprobando…");
      api("connections/status", { profile: prof }).then(function (s) {
        paintConn(s);
        connPill(connBad(s) ? "err" : "ok", connBad(s) || "Todo responde");
      });
      return;
    }
    if (what === "reconnect") {
      connPill("load", "Reconectando… puede tardar un minuto");
      // Everything on this card is about to be re-measured by the server, so the buttons
      // go dead rather than let a second restart overlap the first.
      Array.prototype.forEach.call(document.querySelectorAll("#connCard [data-conn]"),
        function (b) { b.disabled = true; });
      api("connections/reconnect", { profile: prof }).then(function (r) {
        if (r && r.report) paintConn(r.report);
        connPill(r && r.ok && !connBad(r.report) ? "ok" : "err",
                 (r && r.detail) || "No pude reconectarlo.");
        setTimeout(refreshAgents, 400);
      }).catch(function () { connPill("err", "No pude reconectarlo."); });
    }
  }

  // The short version of "and is it actually working", for the pill. Returns the name of
  // what is still wrong, or "" - so a restart that fixed the gateway and not the channel
  // cannot report itself as a success.
  function connBad(snap) {
    var bad = ((snap && snap.channels) || []).filter(function (c) { return c.state === "warn"; })
      .map(function (c) { return c.label; });
    return bad.length ? ("Sigue sin conectar: " + bad.join(", ")) : "";
  }

  function loadConn() {
    var prof = targetProfile();
    CONN.logs = null;
    // Two passes on purpose: the fast one answers from files and paints at once, the slow
    // one asks Telegram whether the token still works. A single slow call would leave the
    // card saying "Comprobando…" for as long as the network takes.
    api("connections/status", { profile: prof, fast: true }).then(paintConn)
      .then(function () { return api("connections/status", { profile: prof }); })
      .then(paintConn)
      .catch(function () { paintConn(null); });
  }

  function profileHead(a) {
    return '<div class="agprof">' +
      '<div class="agfacewrap">' + avatarHtml(a, "av-xl") +
      '<button class="agcam" id="agFace" title="Cambiar su foto" ' +
      'aria-label="Cambiar su foto">📷</button></div>' +
      '<div class="agid">' +
      '<div class="agnamerow"><h1 id="agH1">' + esc(agentLabel(a)) + '</h1>' +
      '<button class="agpen" id="agRename" title="Cambiar su nombre" ' +
      'aria-label="Cambiar su nombre">✏️</button>' +
      (a.is_default ? '<span class="badge">principal</span>' : '') + '</div>' +
      '<div class="agsub"><span class="tdot ' + dotClass(a) + '"></span>' +
      esc(stateWord(a)) +
      // Filled in by intercom/status, which is the same call the map panel makes: one
      // source for which team an agent is in, so the chip and the map cannot disagree.
      '<span class="agteam" id="agTeamChip"></span></div>' +
      '<div class="row agacts">' +
      '<button class="btn btn-primary btn-sm" data-sec="hablar">💬 Hablar con ' +
      (a.is_default ? "él" : "ella o él") + '</button>' +
      '<button class="btn btn-soft btn-sm" data-sec="tareas">🌙 Lo que hace solo</button>' +
      '<button class="btn btn-soft btn-sm" data-sec="habilidades">🧰 Lo que sabe hacer</button>' +
      '</div></div></div>';
  }

  // The face picker. Inline rather than a modal: there is no overlay system in this
  // console except the help desk, and a face is chosen in two clicks - a dialog would be
  // more machinery than the task.
  function faceBox(a) {
    var f = faceOf(a);
    return '<div class="card pad agedit" id="agFaceBox" hidden>' +
      '<div class="row" style="justify-content:space-between">' +
      '<b>Su foto</b>' +
      '<button class="btn btn-ghost btn-sm" id="agFaceClose" aria-label="Cerrar">✕</button></div>' +
      '<p class="muted small">Sube una imagen, elige un símbolo, o déjalo en sus iniciales. ' +
      'El color es el mismo que lleva su ventana de Chrome, para que se reconozcan a la vez.</p>' +
      '<div class="row" style="gap:8px;flex-wrap:wrap">' +
      '<label class="btn btn-soft btn-sm" for="agFaceFile">🖼️ Subir una imagen</label>' +
      '<input type="file" id="agFaceFile" accept="image/png,image/jpeg,image/gif,image/webp" ' +
      'style="display:none">' +
      '<button class="btn btn-ghost btn-sm" id="agFaceClear">Volver a sus iniciales</button>' +
      '<span class="pill" id="agFacePill" style="display:none"></span></div>' +
      '<div class="flab">Un símbolo</div><div class="fgrid">' +
      FACE_EMOJI.map(function (e) {
        return '<button class="fem' + (f.kind === "emoji" && f.emoji === e ? " on" : "") +
          '" data-em="' + esc(e) + '" title="Usar este símbolo">' + esc(e) + '</button>';
      }).join("") + '</div>' +
      '<div class="flab">Su color</div><div class="fgrid">' +
      FACE_HEX.map(function (c) {
        return '<button class="fsw' + (f.hex.toUpperCase() === c ? " on" : "") +
          '" data-col="' + c + '" style="background:' + c + '" title="' + c + '"></button>';
      }).join("") + '</div></div>';
  }

  // Renaming is not a label change, and the sentence under the box says so: the same name
  // is written into its prompt, into what the other agents call it and into how it signs
  // on Telegram. See wizard/renaming.py.
  function nameBox(a) {
    return '<div class="card pad agedit" id="agNameBox" hidden>' +
      '<div class="row" style="justify-content:space-between">' +
      '<b>Su nombre</b>' +
      '<button class="btn btn-ghost btn-sm" id="agNameClose" aria-label="Cerrar">✕</button></div>' +
      '<input id="agNameInput" maxlength="40" value="' + esc(agentLabel(a)) + '" ' +
      'style="margin-top:8px">' +
      '<p class="muted small">Se lo cambio en los cuatro sitios donde lleva su nombre: en ' +
      'esta lista, en <b>sus propias instrucciones</b> (así que sabrá que se llama así y ' +
      'que antes se llamaba de otra forma), en lo que le dicen los demás agentes, y en ' +
      'cómo firma cuando te escribe él primero.</p>' +
      '<div class="row"><button class="btn btn-primary btn-sm" id="agNameSave">Guardar</button>' +
      '<span class="pill" id="agNamePill" style="display:none"></span></div></div>';
  }

  function eAgentHome() {
    wireAgentActions();
    loadConn();
    wireFace();
    wireRename();
    api("intercom/status", {}).then(paintAgentChip);
  }

  // -- which team this agent is in, changeable from here ----------------------
  function paintAgentChip(st) {
    var chip = el("agTeamChip");
    if (!chip) return;
    var a = curAgent(), t = (st && st.team) || {};
    var me = null;
    (t.agents || []).forEach(function (x) { if (a && x.slug === a.slug) me = x; });
    var groups = t.teams || [];
    if (!me) { chip.innerHTML = ""; return; }
    if (!groups.length) {
      chip.innerHTML = '<span class="agteam-none">Sin equipos todavía · ' +
        '<a href="#" data-sec="entre-agentes">crear uno</a></span>';
      wireSecCards();
      return;
    }
    chip.innerHTML = '<label class="agteam-l">Equipo</label>' +
      '<select id="agTeamSel">' + tmTeamOpts(groups, me.team || "") + "</select>";
    var sel = el("agTeamSel");
    sel.onchange = function () {
      sel.disabled = true;
      api("teams/assign", { slug: a.slug, team: sel.value }).then(function (r) {
        sel.disabled = false;
        if (r && r.ok) { toast("Listo"); api("intercom/status", {}).then(paintAgentChip); }
        else { toast((r && r.detail) || "No pude moverlo"); }
      });
    };
  }

  // -- the face -----------------------------------------------------------------
  function wireFace() {
    var btn = el("agFace"), box = el("agFaceBox");
    if (!btn || !box) return;
    var a = curAgent();
    btn.onclick = function () { box.hidden = !box.hidden; };
    if (el("agFaceClose")) el("agFaceClose").onclick = function () { box.hidden = true; };

    function send(body, msg) {
      var pill = el("agFacePill");
      if (pill) pill.style.display = "inline-flex";
      return runTest(btn, pill, function () {
        return api("avatar/set", Object.assign({ slug: a.slug }, body));
      }, msg || "Guardando…").then(function (r) {
        // Patch the agent we just changed rather than refetching every agent on the
        // machine: the reply IS the server's answer for this one, and a full refresh
        // costs a Hermes call per profile - measured at tens of seconds, all of it
        // spinner, for a write that had already finished.
        if (r && r.ok && r.look) {
          var row = agentBySlug(a.slug);
          if (row) row.look = r.look;
          render();            // the sidebar, the header and the picker all show the face
        }
        return r;
      });
    }

    var file = el("agFaceFile");
    if (file) file.onchange = function () {
      var f = file.files && file.files[0];
      if (!f) return;
      // Checked here as well as on the server: a 12MB photo should be refused before it
      // is read into memory and base64'd, not after.
      if (f.size > 5 * 1024 * 1024) { toast("Esa imagen pesa más de 5 MB."); file.value = ""; return; }
      var fr = new FileReader();
      fr.onload = function () {
        send({ data: String(fr.result || "").split(",").pop() }, "Subiendo…");
        file.value = "";
      };
      fr.onerror = function () { toast("No pude leer ese archivo."); file.value = ""; };
      fr.readAsDataURL(f);
    };
    if (el("agFaceClear")) el("agFaceClear").onclick = function () { send({ clear: true }); };
    Array.prototype.forEach.call(box.querySelectorAll("[data-em]"), function (b) {
      b.onclick = function () {
        var cur = faceOf(curAgent());
        // Clicking the symbol it already wears takes it off, which is the only way back to
        // initials without hunting for the other button.
        var em = b.getAttribute("data-em");
        send({ emoji: (cur.kind === "emoji" && cur.emoji === em) ? "" : em });
      };
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-col]"), function (b) {
      b.onclick = function () { send({ color: b.getAttribute("data-col") }); };
    });
  }

  // -- the name -----------------------------------------------------------------
  function wireRename() {
    var btn = el("agRename"), box = el("agNameBox");
    if (!btn || !box) return;
    var a = curAgent();
    btn.onclick = function () {
      box.hidden = !box.hidden;
      if (!box.hidden && el("agNameInput")) el("agNameInput").focus();
    };
    if (el("agNameClose")) el("agNameClose").onclick = function () { box.hidden = true; };
    var save = el("agNameSave"), input = el("agNameInput");
    if (!save || !input) return;
    function go() {
      var name = (input.value || "").trim();
      if (!name) { toast("El nombre no puede quedar vacío."); return; }
      if (name === agentLabel(a)) { box.hidden = true; return; }
      var pill = el("agNamePill");
      if (pill) pill.style.display = "inline-flex";
      runTest(save, pill, function () {
        return api("agent/rename", { slug: a.slug, name: name });
      }, "Cambiándolo en todas partes…").then(function (r) {
        if (!(r && r.ok)) return;
        var row = agentBySlug(a.slug);
        // Same reason as the face. Its initials follow the name, so they are recomputed
        // here rather than left showing the old ones until the next refresh.
        if (row) {
          row.name = r.name;
          if (row.look) row.look = Object.assign({}, row.look, { initials: initialsOf(r.name) });
        }
        // Say what did NOT land rather than a bare "listo": a rename whose .env write
        // failed leaves the agent still signing with the old name, and that is worth
        // knowing before she wonders why.
        toast((r.failed && r.failed.length)
          ? "Renombrado, pero no pude: " + r.failed.join(", ")
          : "Ahora se llama " + r.name);
        render();
      });
    }
    save.onclick = go;
    input.onkeydown = function (e) { if (e.key === "Enter") { e.preventDefault(); go(); } };
  }

  // -- its own scheduled routines ---------------------------------------------
  function secAgentTasks() {
    return '<div id="cronBox" class="card pad"><span class="muted small">Revisando…</span></div>';
  }

  // Shared by the console's front page and the wizard's agent list, so pausing an agent
  // does the same thing (and says the same thing) in both.
  function wireAgentActions() {
    Array.prototype.forEach.call(document.querySelectorAll("#panel [data-act]"), function (b) {
      b.onclick = function () {
        var act = b.getAttribute("data-act"), slug = b.getAttribute("data-slug");
        if (act === "reconfigure") {
          var a = agentBySlug(slug) || {};
          S.agent = { mode: a.is_default ? "default" : "reconfigure", slug: slug,
                      port: a.port, workspace: a.workspace, name: a.name };
          if (!a.is_default) { resetAgentFields(); }  // reconfiguring an extra: fresh inputs
          enterSetup(1); return;
        }
        if (act === "reset" && !confirm("¿Eliminar este agente por completo? Se borra su perfil, memoria y datos. No se puede deshacer.")) return;
        var pill = document.querySelector('[data-pill="' + slug + '"]');
        if (pill) { pill.style.display = "inline-flex"; }
        runTest(b, pill, function () { return api("agent/action", { slug: slug, action: act }); })
          .then(function () { setTimeout(refreshAgents, 400); });
      };
    });
  }
  function wireSecCards() {
    Array.prototype.forEach.call(document.querySelectorAll("#panel [data-sec]"), function (n) {
      var jump = function () { goSec(n.getAttribute("data-sec")); };
      n.onclick = jump;
      n.onkeydown = function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); jump(); }
      };
    });
  }

  // -- the shared brain and engine, read-only unless you ask to redo it -------
  function secBrain() {
    return '' +
      '<div id="brainBox" class="card pad"><span class="muted small">Comprobando…</span></div>' +
      '<div class="row" style="margin-top:12px">' +
      '<button class="btn btn-soft btn-sm" id="brainRecheck">Volver a comprobar</button>' +
      '<button class="btn btn-soft btn-sm" id="brainRedo">Rehacer esta parte</button></div>' +
      '<p class="muted small" style="margin-top:10px">«Rehacer esta parte» te lleva a los ' +
      'pasos del asistente para el cerebro y Hermes. No borra ni cambia ningún agente.</p>';
  }
  function eBrain() {
    function paint(html) { var b = el("brainBox"); if (b) b.innerHTML = html; }
    function load() {
      paint('<span class="muted small">Comprobando…</span>');
      Promise.all([api("provider/check", brainBody()), api("check", { what: "hermes" })])
        .then(function (r) {
          var br = r[0] || {}, hm = r[1] || {};
          paint('<ul class="filelist">' +
            sumline(br.ok ? "✅" : "⚠️", cliLabel(),
                    br.ok ? (br.path || br.detail || "listo") : (br.detail || "no lo encontré")) +
            sumline(hm.ok ? "✅" : "⚠️", "Hermes",
                    hm.ok ? (hm.path || hm.detail || "listo") : (hm.detail || "no lo encontré")) +
            '</ul>');
        });
    }
    if (el("brainRecheck")) el("brainRecheck").onclick = load;
    if (el("brainRedo")) el("brainRedo").onclick = function () { enterSetup(1); };
    load();
  }

  // ── the phone ───────────────────────────────
  // Pairing is a code on this screen typed into the phone, and two words on both screens
  // that have to match. The words are computed from the certificate each side is actually
  // holding, which is what makes them worth comparing: somebody sitting in the middle of
  // the wifi would have to present a different certificate, and a different certificate
  // produces different words.
  var PHONE = { st: null, offer: null, left: 0, timer: 0 };

  function secPhone() {
    return '' +
      '<div id="phBox" class="card pad"><span class="muted small">Comprobando\u2026</span></div>' +
      '<div id="phPair" style="margin-top:12px"></div>' +
      '<div id="phDevs" style="margin-top:14px"></div>' +
      '<div id="phAway" style="margin-top:14px"></div>';
  }

  function capRow(dev, cap, labels) {
    var on = (dev.caps || []).indexOf(cap) >= 0;
    var hard = (cap === "navegador" || cap === "config");
    return '<label class="swrow" data-dev="' + esc(dev.id) + '" data-cap="' + esc(cap) + '">' +
      '<input type="checkbox" ' + (on ? "checked" : "") + (cap === "ver" ? " disabled" : "") + '>' +
      '<span>' + esc(labels[cap] || cap) + (hard ? ' <b class="warn">\u00b7 con cuidado</b>' : '') +
      '</span></label>';
  }

  function since(ts) {
    if (!ts) return "nunca";
    var m = Math.round((Date.now() / 1000 - ts) / 60);
    if (m < 2) return "ahora mismo";
    if (m < 60) return "hace " + m + " min";
    var h = Math.round(m / 60);
    if (h < 48) return "hace " + h + " h";
    return "hace " + Math.round(h / 24) + " d\u00edas";
  }

  function paintPhone(st) {
    PHONE.st = st;
    var box = el("phBox");
    if (!box) return;
    if (!st || !st.ok) { box.innerHTML = "No pude comprobarlo."; return; }
    var rows = [];
    rows.push(st.enabled
      ? sumline("\u2705", "Acceso desde el tel\u00e9fono", "activado")
      : sumline("\u23f8\ufe0f", "Acceso desde el tel\u00e9fono",
                "apagado \u2014 nadie puede conectarse"));
    if (st.enabled) {
      rows.push(sumline(st.running ? "\ud83d\udfe2" : "\u26a0\ufe0f", "La puerta",
                        st.running ? "abierta en el puerto " + st.port
                                   : "a\u00fan no abierta (espera unos segundos)"));
      if ((st.addresses || []).length)
        rows.push(sumline("\ud83c\udfe0", "Direcci\u00f3n en tu wifi",
                          st.addresses.join(", ") + ":" + st.port));
      if (st.code)
        rows.push(sumline("\ud83d\udd10", "Las dos palabras de este ordenador", st.code));
      var fw = st.firewall || {};
      if (fw.known && !fw.open)
        rows.push(sumline("\u26a0\ufe0f", "Firewall de Windows",
                          "est\u00e1 bloqueando el puerto"));
      var rl = st.relay || {};
      rows.push(rl.on
        ? sumline(rl.connected ? "\ud83c\udf0d" : "\u26a0\ufe0f", "Fuera de casa",
                  rl.connected ? "conectado al punto de encuentro"
                               : ("sin conectar" + (rl.detail ? " \u00b7 " + rl.detail : "")))
        : sumline("\ud83c\udfe0", "Fuera de casa",
                  "no configurado \u2014 s\u00f3lo funciona en tu wifi"));
    }
    box.innerHTML = '<ul class="filelist">' + rows.join("") + '</ul>' +
      '<div class="row" style="margin-top:10px">' +
      '<button class="btn btn-sm ' + (st.enabled ? "btn-soft" : "btn-primary") +
      '" id="phToggle">' + (st.enabled ? "Apagar el acceso" : "Activar el acceso") +
      '</button>' +
      (st.enabled ? '<button class="btn btn-primary btn-sm" id="phLink">' +
                    'Enlazar un tel\u00e9fono</button>' : '') +
      ((st.firewall && st.firewall.known && !st.firewall.open && st.enabled)
        ? '<button class="btn btn-soft btn-sm" id="phFw">Desbloquear en Windows</button>' : '') +
      '</div>';

    var devs = el("phDevs");
    var list = st.devices || [];
    if (!st.enabled) { devs.innerHTML = ""; }
    else if (!list.length) {
      devs.innerHTML = '<div class="card pad muted small">' +
        'Todav\u00eda no hay ning\u00fan tel\u00e9fono enlazado.</div>';
    } else {
      devs.innerHTML = '<b class="small">Tel\u00e9fonos enlazados</b>' +
        list.map(function (d) {
          return '<div class="card pad" style="margin-top:8px">' +
            '<div class="row" style="justify-content:space-between;align-items:center">' +
            '<div><b>' + esc(d.name) + '</b> ' +
            '<span class="muted small">' + esc(d.platform || "") + ' \u00b7 ' +
            since(d.last_seen) + '</span></div>' +
            '<button class="btn btn-soft btn-sm" data-revoke="' + esc(d.id) + '">' +
            'Quitar</button></div>' +
            '<div class="fgrid" style="margin-top:8px">' +
            (st.caps || []).map(function (c) { return capRow(d, c, st.labels || {}); }).join("") +
            '</div></div>';
        }).join("");
    }

    var away = el("phAway");
    if (!st.enabled) { away.innerHTML = ""; return; }
    var rl = st.relay || {};
    away.innerHTML = '<div class="card pad">' +
      '<b class="small">Fuera de casa</b>' +
      '<div class="small muted" style="margin-top:6px">' +
      'En tu wifi no hace falta nada m\u00e1s. Para usarlo con datos m\u00f3viles, ' +
      'tu ordenador tiene que poder encontrarse con el tel\u00e9fono en un punto ' +
      'intermedio. Ese punto <b>no puede leer nada</b>: lo que pasa por \u00e9l va ' +
      'cifrado de extremo a extremo entre tu tel\u00e9fono y este ordenador.</div>' +
      '<div class="row" style="margin-top:8px">' +
      '<input id="phRelay" class="inp" style="flex:1" placeholder="wss://\u2026" value="' +
      esc(rl.url || "") + '">' +
      '<button class="btn btn-soft btn-sm" id="phRelaySave">' +
      (rl.on ? "Desactivar" : "Activar") + '</button></div></div>';
  }

  function paintOffer() {
    var box = el("phPair");
    if (!box) return;
    var o = PHONE.offer;
    if (!o) { box.innerHTML = ""; return; }
    var st = PHONE.st || {};
    box.innerHTML = '<div class="card pad">' +
      '<b>En el tel\u00e9fono, abre Olivaw y escribe:</b>' +
      '<div class="pairgrid">' +
      '<div><span class="muted small">Direcci\u00f3n</span><div class="paircode">' +
      esc((o.addresses || [])[0] || "") + ':' + esc(o.port || "") + '</div></div>' +
      '<div><span class="muted small">C\u00f3digo</span><div class="paircode">' +
      esc(o.pin) + '</div></div>' +
      '<div><span class="muted small">Debe decir</span><div class="paircode">' +
      esc(o.code || st.code || "") + '</div></div></div>' +
      '<div class="small muted" style="margin-top:8px">Si el tel\u00e9fono muestra otras ' +
      'dos palabras, <b>no contin\u00faes</b>: no estar\u00edas hablando con este ordenador. ' +
      'El c\u00f3digo caduca en <span id="phLeft">' + PHONE.left + '</span> s.</div>' +
      '<div class="row" style="margin-top:8px">' +
      '<button class="btn btn-soft btn-sm" id="phCancel">Cancelar</button></div></div>';
  }

  function ePhone() {
    function refresh() {
      return api("phone/status").then(function (st) { paintPhone(st); return st; });
    }
    refresh();

    function tick() {
      PHONE.left--;
      var sp = el("phLeft");
      if (sp) sp.textContent = PHONE.left;
      if (PHONE.left <= 0) {
        clearInterval(PHONE.timer); PHONE.offer = null; paintOffer(); refresh();
      }
    }

    document.addEventListener("click", function (ev) {
      var t = ev.target;
      if (!document.body.contains(t)) return;
      if (t.id === "phToggle") {
        var on = !(PHONE.st && PHONE.st.enabled);
        t.disabled = true;
        api("phone/enable", { on: on }).then(function () {
          PHONE.offer = null; paintOffer(); refresh();
          toast(on ? "Acceso activado" : "Acceso apagado");
        });
      } else if (t.id === "phLink") {
        t.disabled = true;
        api("phone/offer").then(function (o) {
          t.disabled = false;
          if (!o.ok) { toast(o.detail || "No pude abrir el enlace"); return; }
          PHONE.offer = o; PHONE.left = o.expires_in || 180;
          paintOffer(); refresh();
          clearInterval(PHONE.timer);
          PHONE.timer = setInterval(tick, 1000);
          // The phone appearing in the list is the only confirmation that matters.
          var watch = setInterval(function () {
            if (!PHONE.offer) { clearInterval(watch); return; }
            refresh().then(function (st) {
              var n = ((st && st.devices) || []).length;
              if (n > (PHONE._was || 0)) {
                clearInterval(watch); clearInterval(PHONE.timer);
                PHONE.offer = null; paintOffer();
                toast("Tel\u00e9fono enlazado");
              }
            });
          }, 2500);
          PHONE._was = ((PHONE.st && PHONE.st.devices) || []).length;
        });
      } else if (t.id === "phCancel") {
        clearInterval(PHONE.timer); PHONE.offer = null; paintOffer();
        api("phone/cancel").then(refresh);
      } else if (t.id === "phFw") {
        t.disabled = true; t.textContent = "Pidiendo permiso\u2026";
        api("phone/firewall").then(function (r) {
          toast(r.ok ? "Desbloqueado" : (r.detail || "No se pudo"));
          refresh();
        });
      } else if (t.id === "phRelaySave") {
        var inp = el("phRelay");
        var want = !((PHONE.st || {}).relay || {}).on;
        t.disabled = true;
        api("phone/relay", { url: inp ? inp.value.trim() : "", on: want })
          .then(function () { refresh(); toast(want ? "Activado" : "Desactivado"); });
      } else if (t.getAttribute && t.getAttribute("data-revoke")) {
        var id = t.getAttribute("data-revoke");
        t.disabled = true;
        api("phone/revoke", { id: id }).then(function (r) {
          toast(r.ok ? "Tel\u00e9fono quitado" : (r.detail || "No se pudo"));
          refresh();
        });
      }
    });

    document.addEventListener("change", function (ev) {
      var lab = ev.target.closest ? ev.target.closest(".swrow") : null;
      if (!lab || !lab.getAttribute("data-dev")) return;
      var id = lab.getAttribute("data-dev");
      var dev = ((PHONE.st || {}).devices || []).filter(function (d) { return d.id === id; })[0];
      if (!dev) return;
      var caps = [];
      var rows = lab.parentNode.querySelectorAll(".swrow");
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].querySelector("input").checked) caps.push(rows[i].getAttribute("data-cap"));
      }
      api("phone/caps", { id: id, caps: caps }).then(function (r) {
        if (r.ok) { dev.caps = r.caps; toast("Permisos guardados"); }
        else toast(r.detail || "No se pudo");
      });
    });
  }

  // ── version + updates ─────────────────────────────────────────────────────
  // Updating is the supervisor's job (it owns the bridges), so this panel only reads its
  // state and asks. The one state worth designing for is the bad one: a supervisor that
  // is not running means nothing ever checks, and no amount of pressing helps until it is.
  function secUpdate() {
    return '' +
      '<div id="updBox" class="card pad"><span class="muted small">Comprobando…</span></div>' +
      '<div class="row" style="margin-top:12px">' +
      '<button class="btn btn-primary btn-sm" id="updNow">Actualizar ahora</button>' +
      '<button class="btn btn-soft btn-sm" id="updCheck">Buscar actualizaciones</button></div>' +
      chLine("updPill") +
      '<div id="updLog" class="small muted" style="margin-top:10px"></div>';
  }

  function eUpdate() {
    var pill = el("updPill");
    function paint(st) {
      var box = el("updBox");
      if (!box) return;
      if (!st || !st.ok) { box.innerHTML = "No pude comprobarlo."; return; }
      var rows = [];
      rows.push(sumline("📦", "Versión instalada", st.current || "?"));
      if (st.latest)
        rows.push(sumline(st.available ? "🔄" : "✅",
                          st.available ? "Hay una más nueva" : "Es la última",
                          st.latest));
      else if (st.error)
        rows.push(sumline("⚠️", "No pude preguntarle a GitHub", esc(st.error)));
      // The honest headline: without a supervisor nothing checks and nothing installs.
      rows.push(st.supervisor_running
        ? sumline("✅", "Servicio en segundo plano", "encendido")
        : sumline("⚠️", "Servicio en segundo plano",
                  st.supervisor_known
                    ? "apagado — sin él no se actualiza solo"
                    : "no lo sé (versión anterior a este aviso)"));
      rows.push(st.auto_update
        ? sumline("🌙", "Se actualiza solo",
                  "cuando nadie lo usa" + (st.rest_text ? ", o " + esc(st.rest_text) : ""))
        : sumline("⏸️", "Se actualiza solo", "desactivado"));
      box.innerHTML = '<ul class="filelist">' + rows.join("") + '</ul>' +
        (st.available && st.changelog
          ? '<div class="hr"></div><b class="small">Qué trae la ' + esc(st.latest) +
            '</b><div class="small muted" style="margin-top:6px;white-space:pre-wrap">' +
            esc(st.changelog) + '</div>'
          : "");
      var lg = el("updLog");
      if (lg) {
        var r = st.result;
        lg.innerHTML = st.pending
          ? "⏳ Pedido enviado; el servicio lo aplica en unos segundos."
          : (r ? (r.ok ? "✓ " : "✕ ") + esc(r.detail || "") : "");
      }
      var b = el("updNow");
      if (b) b.textContent = st.available ? "Actualizar ahora" : "Reinstalar esta versión";
      if (b) b.disabled = !st.available && !st.error;
    }
    function load(force) {
      return api(force ? "update/check" : "update/status", {}).then(function (st) {
        paint(st); paintVersion(st); return st;
      });
    }
    if (el("updCheck")) el("updCheck").onclick = function () {
      pill.style.display = "inline-flex";
      runTest(this, pill, function () {
        return load(true).then(function (st) {
          return { ok: true, detail: st && st.available
            ? "Hay una nueva: " + st.latest : "Ya estás al día (" + (st && st.current) + ")" };
        });
      }, "Preguntando a GitHub…");
    };
    if (el("updNow")) el("updNow").onclick = function () {
      pill.style.display = "inline-flex";
      runTest(this, pill, function () { return api("update/apply", {}); }, "Pidiéndolo…")
        .then(function () {
          // The supervisor works on its own clock (~15s a loop), so watch for the result
          // rather than reporting success the moment the request file is written.
          var tries = 0;
          (function poll() {
            load().then(function (st) {
              tries++;
              if (st && (st.pending || (!st.result && tries < 12))) setTimeout(poll, 5000);
            });
          })();
        });
    };
    if (el("updBox")) load(false);
  }

  // The sidebar's version line. Painted from META at boot and refreshed by any update
  // check, so it is right in the wizard too — where there is no console section at all.
  function paintVersion(st) {
    var num = el("verNum"), badge = el("verBadge");
    var cur = (st && st.current) || META.version || "";
    if (num) num.textContent = cur ? "Olivaw v" + cur : "";
    if (!badge) return;
    var avail = !!(st && st.available);
    badge.hidden = !avail;
    if (avail) {
      badge.textContent = "Actualizar a " + st.latest;
      badge.title = "Hay una versión nueva (" + st.latest + ")";
      badge.onclick = function () { goSec("version"); };
    }
  }

  function renderConsole() {
    var sec = curSec(), a = curAgent();
    if (sec.id === "home") return sec.render();
    var head = isAgentSec(sec)
      ? '<div class="eyebrow">' + esc(agentLabel(a)) + ' <span class="muted">· ' +
        esc(sec.label) + '</span></div>'
      : '<div class="eyebrow">De todo el equipo <span class="muted">· compartido</span></div>';
    return head + (sec.title ? '<h1>' + sec.title + '</h1>' : '') +
      (sec.lead ? '<p class="lead">' + sec.lead + '</p>' : '') + sec.render();
  }

  // ── shared test-button helper ────────────────────────────────────────────
  // btn/pill are optional: some actions are started by a gesture on the map rather than by
  // a button, and an action with nowhere to show a spinner should still run.
  function runTest(btn, pill, fn, loading) {
    var sink = { disabled: false, className: "", textContent: "", innerHTML: "",
                 style: {} };
    btn = btn || sink; pill = pill || sink;
    btn.disabled = true;
    pill.className = "pill load";
    pill.innerHTML = '<span class="spinner"></span>' + (loading || "Probando…");
    return Promise.resolve().then(fn).then(function (r) {
      var ok = r && r.ok;
      pill.className = "pill " + (ok ? "ok" : "err");
      pill.textContent = (ok ? "✓ " : "✕ ") + ((r && r.detail) || (ok ? "Listo" : "Falló"));
      return r || { ok: false };
    }).catch(function (e) {
      pill.className = "pill err"; pill.textContent = "✕ " + e; return { ok: false };
    }).finally(function () { btn.disabled = false; });
  }

  // ── step 0: welcome ───────────────────────────────────────────────────────
  function hasAnyAgent() {
    var a = META.agents || {};
    return !!(a.default || (a.extra && a.extra.length));
  }

  function rWelcome() {
    // If agents already exist on this machine, show the manager. Otherwise, the intro.
    if (hasAnyAgent()) return rAgentManager();
    return '' +
      '<div class="eyebrow">Bienvenido</div>' +
      '<h1>Vamos a darle vida a tu agente</h1>' +
      '<p class="lead">En unos minutos tendrás un asistente propio que piensa con IA, ' +
      'vive en tu computadora y te responde por Telegram. No necesitas saber programar: ' +
      'te guío paso a paso y probamos cada parte para que nada quede a medias.</p>' +
      '<div class="card pad">' +
      '<div class="row" style="align-items:flex-start;gap:18px">' +
      guideItem("🧠", "Elegimos su cerebro", "Claude Code será quien razona por tu agente.") +
      '</div><div class="hr"></div>' +
      '<div class="row" style="align-items:flex-start;gap:18px">' +
      guideItem("🔌", "Conectamos Hermes", "El motor que ejecuta las acciones.") +
      '</div><div class="hr"></div>' +
      '<div class="row" style="align-items:flex-start;gap:18px">' +
      guideItem("✨", "Le damos personalidad", "Nombre, propósito y para qué lo vas a usar.") +
      '</div><div class="hr"></div>' +
      '<div class="row" style="align-items:flex-start;gap:18px">' +
      guideItem("💬", "Lo conectamos a ti", "Tu Telegram será el único que pueda darle órdenes.") +
      '</div></div>' +
      '<p class="muted small">Todo ocurre localmente en tu equipo. Nada se envía a ningún servidor nuestro.</p>';
  }

  function agentCard(a) {
    var pills = [];
    if (a.gateway_running === true) pills.push('<span class="pill ok" style="margin:0">● activo</span>');
    else if (a.gateway_running === false) pills.push('<span class="pill warn" style="margin:0">● pausado</span>');
    if (a.bridge_up) pills.push('<span class="pill ok" style="margin:0">puente ✓</span>');
    if (a.missing_profile) pills.push('<span class="pill err" style="margin:0">perfil ausente</span>');
    var owner = (a.owners && a.owners[0]) ? (a.owners[0].name || a.owners[0].user_id) : null;
    var meta = [];
    if (a.port) meta.push("puerto " + esc(a.port));
    if (owner) meta.push("dueño " + esc(owner));
    if (a.profile && !a.is_default) meta.push("perfil " + esc(a.profile));
    var actions = '<button class="btn btn-soft btn-sm" data-act="reconfigure" data-slug="' + esc(a.slug) + '">Reconfigurar</button>';
    if (!a.is_default) {
      if (a.missing_profile)
        actions += ' <button class="btn btn-soft btn-sm" data-act="restore" data-slug="' + esc(a.slug) + '">Restaurar</button>';
      actions += (a.gateway_running
        ? ' <button class="btn btn-soft btn-sm" data-act="stop" data-slug="' + esc(a.slug) + '">Pausar</button>'
        : ' <button class="btn btn-soft btn-sm" data-act="start" data-slug="' + esc(a.slug) + '">Reanudar</button>');
      actions += ' <button class="btn btn-soft btn-sm" data-act="reset" data-slug="' + esc(a.slug) + '" style="color:var(--err)">Eliminar</button>';
    }
    return '<div class="card"><div class="row" style="justify-content:space-between">' +
      '<div class="grow"><b>' + esc(a.name || a.slug) + '</b> ' +
      (a.is_default ? '<span class="badge">principal</span>' : '') +
      '<div class="muted small">' + esc(meta.join(" · ")) + '</div></div>' +
      '<div class="row" style="gap:6px">' + pills.join("") + '</div></div>' +
      '<div class="row" style="margin-top:10px">' + actions + '</div>' +
      '<span class="pill" data-pill="' + esc(a.slug) + '" style="display:none;margin-top:8px"></span></div>';
  }

  function rAgentManager() {
    var ag = META.agents || {};
    var cards = "";
    if (ag.default) cards += agentCard(ag.default);
    (ag.extra || []).forEach(function (a) { cards += agentCard(a); });
    return '' +
      '<div class="eyebrow">Tus agentes</div>' +
      '<h1>Agentes en esta computadora</h1>' +
      '<p class="lead">Puedes reconfigurar uno, pausarlo, o crear <b>uno nuevo totalmente ' +
      'aislado</b> (su propio perfil, puerto, memoria y bot). Cada agente es independiente.</p>' +
      cards +
      '<div class="card pad" style="text-align:center;border-style:dashed">' +
      '<b>➕ Crear un agente nuevo</b>' +
      '<p class="muted small" style="margin:6px 0 12px">Aislado del resto: su propia identidad, ' +
      'canal y datos. Ideal para otra persona, otro negocio u otro propósito.</p>' +
      '<label class="row" style="justify-content:center;gap:8px;font-size:13px;cursor:pointer">' +
      '<input type="checkbox" id="isoClaude"> <span class="muted">Usar una cuenta de Claude distinta para este agente</span></label>' +
      '<div style="margin-top:12px"><button class="btn btn-primary" id="btnNewAgent">Crear agente nuevo</button></div>' +
      '</div>';
  }

  function resetAgentFields() {
    S.brainOk = false; S.hermesOk = true;   // shared prereqs already satisfied when agents exist
    S.identity = { agent_name: "", owner_name: "", purpose: "", business: "", approach: "" };
    S.usecases = []; S.starter = "";
    S.token = ""; S.owner_id = ""; S.chat_id = ""; S.owner_username = ""; S.bot_username = "";
    S.applied = false; S.applyResult = null;
    S.team = null;        // the next agent gets asked again, not the last one's answer
  }

  function refreshAgents() {
    return api("agents/list", {}).then(function (r) {
      if (r && r.ok) { META.agents = { default: r.default, extra: r.extra || [] }; render(); }
    });
  }

  function eWelcome() {
    if (!hasAnyAgent()) return;
    var newBtn = el("btnNewAgent");
    if (newBtn) newBtn.onclick = function () {
      resetAgentFields();
      S.agent = { mode: "new", isolate_claude: !!(el("isoClaude") && el("isoClaude").checked) };
      enterSetup(1);
    };
    wireAgentActions();
  }
  function guideItem(ic, t, d) {
    return '<div style="font-size:26px">' + ic + '</div><div class="grow"><b>' + esc(t) +
      '</b><div class="muted small">' + esc(d) + "</div></div>";
  }

  // ── step 1: provider ──────────────────────────────────────────────────────
  function rProvider() {
    var opts = META.providers.map(function (p) {
      var sel = p.id === S.provider ? " sel" : "";
      var dis = p.status !== "ready" ? " disabled" : "";
      // Two brains are ready now, so "recommended" has to mean the default one specifically -
      // otherwise both cards claim it and the badge stops meaning anything.
      var badge = p.status !== "ready"
        ? '<span class="badge soon">Próximamente</span>'
        : (p.id === META.recommended_provider
            ? '<span class="badge">Recomendado</span>'
            : '<span class="badge alt">Disponible</span>');
      // Say which one this machine is already set up for, so switching is a deliberate act.
      if (p.status === "ready" && p.id === META.default_provider &&
          p.id !== META.recommended_provider) {
        badge += ' <span class="badge alt">En uso</span>';
      }
      return '<div class="opt' + sel + dis + '" data-pid="' + p.id + '">' +
        '<div class="ic">' + esc(p.label[0]) + '</div>' +
        '<div class="grow"><div class="row" style="justify-content:space-between">' +
        '<span class="ttl">' + esc(p.label) + '</span>' + badge + '</div>' +
        '<div class="muted small">' + esc(p.tagline) + '</div></div></div>';
    }).join("");

    var p = provider();
    var steps = (p.steps || []).map(function (g) {
      var link = g.link ? ' <a href="' + esc(g.link) + '" target="_blank" rel="noopener noreferrer">abrir</a>' : "";
      return '<div class="g"><div class="gn"></div><div class="gt"><b>' + esc(g.title) +
        "</b> — " + esc(g.body) + link + "</div></div>";
    }).join("");

    return '' +
      '<div class="eyebrow">Paso 1 · El cerebro</div>' +
      '<h1>Elige quién piensa por tu agente</h1>' +
      '<p class="lead">El cerebro es el modelo de IA que razona. Puedes usar <b>Claude Code</b> ' +
      '(el recomendado) o <b>Codex</b> de OpenAI: en ambos casos con tu suscripción, sin claves ' +
      'de API. Todo lo demás de Olivaw funciona igual con cualquiera de los dos.</p>' +
      '<div class="opt-grid" id="provOpts">' + opts + '</div>' +
      '<div class="callout"><b>Necesitas una cuenta de pago.</b> ' + esc(p.paid_note) +
      ' &nbsp;<a href="' + esc(p.download_url) + '" target="_blank" rel="noopener noreferrer">Descargar</a> · ' +
      '<a href="' + esc(p.help_url) + '" target="_blank" rel="noopener noreferrer">Ayuda oficial</a></div>' +
      '<div class="guide">' + steps + '</div>' +
      '<div class="card pad">' +
      '<b>1 · Conecta tu cuenta de ' + esc(cliLabel()) + '</b>' +
      '<p class="muted small">Un clic abre una ventana para iniciar sesión con tu cuenta. ' +
      'Solo se hace una vez. ' + esc(p.login_hint) + '</p>' +
      '<div class="row">' +
      '<button class="btn btn-primary" id="btnLogin">Iniciar sesión en ' + esc(cliLabel()) +
      '</button>' +
      '<button class="btn btn-soft btn-sm" id="btnLoginStatus">Ya inicié sesión</button>' +
      '<span id="pillLogin" class="pill" style="display:none"></span></div>' +
      '<details style="margin-top:12px"><summary>Opciones avanzadas</summary>' +
      '<label class="field" style="margin-top:8px"><span class="lab">Ruta de ' +
      esc(cliLabel()) + ' <span class="hint">(la detectamos sola)</span></span>' +
      '<input type="text" id="claudePath" placeholder="' + esc(cliKey()) + '" value="' +
      esc(cliPath()) + '"></label>' +
      '<div class="row">' +
      '<button class="btn btn-soft btn-sm" id="btnNode">Verificar Node.js</button>' +
      '<button class="btn btn-soft btn-sm" id="btnInstall">Instalar ' + esc(cliLabel()) +
      '</button>' +
      '<button class="btn btn-soft btn-sm" id="btnCheckClaude">Verificar ' + esc(cliLabel()) +
      '</button>' +
      '</div><div id="pillProv" class="pill load" style="display:none"></div></details>' +
      '</div>' +
      '<div class="card pad">' +
      '<b>2 · La prueba clave</b><p class="muted small">Enviamos un mensaje real a tu agente. ' +
      'Si responde, todo lo demás funcionará.</p>' +
      '<div class="row"><button class="btn btn-primary" id="btnBrain">Probar el cerebro</button>' +
      '<span id="pillBrain" class="pill" style="display:none"></span></div></div>';
  }
  function provider() {
    return META.providers.filter(function (p) { return p.id === S.provider; })[0] ||
      META.providers[0] || { steps: [], paid_note: "", download_url: "#", help_url: "#",
                             login_hint: "", cli_key: "claude", cli_label: "Claude Code" };
  }
  // The CLI path lives under the provider's own key, so switching brain does not lose the other
  // one's path, and the back end can look up whichever it needs.
  function cliKey() { return provider().cli_key || "claude"; }
  function cliLabel() { return provider().cli_label || provider().label || "el cerebro"; }
  function cliPath() { return S[cliKey()] || ""; }
  function setCliPath(v) { S[cliKey()] = v; save(); }
  function brainBody(extra) {
    var b = { provider: S.provider, claude: S.claude || "", codex: S.codex || "" };
    for (var k in (extra || {})) b[k] = extra[k];
    return b;
  }
  function eProvider() {
    Array.prototype.forEach.call(document.querySelectorAll("#provOpts .opt"), function (o) {
      o.onclick = function () {
        var pid = o.getAttribute("data-pid");
        var p = META.providers.filter(function (x) { return x.id === pid; })[0];
        if (!p || p.status !== "ready") { toast("Ese proveedor aún no está disponible."); return; }
        if (pid !== S.provider) S.brainOk = false;   // a different brain has not been tested
        S.provider = pid; S.providerPicked = true; save(); render(); renderStepper();
      };
    });
    var cp = el("claudePath");
    if (cp) cp.oninput = function () { setCliPath(cp.value.trim()); };
    // One-click Claude sign-in (opens the OAuth flow in a terminal).
    var pillLogin = el("pillLogin");
    if (el("btnLogin")) el("btnLogin").onclick = function () {
      pillLogin.style.display = "inline-flex";
      runTest(this, pillLogin, function () { return api("provider/login", brainBody()); }, "Abriendo…")
        .then(function (r) { if (r && r.ok) toast("Completa el inicio de sesión en la ventana, luego pulsa «Ya inicié sesión»."); });
    };
    if (el("btnLoginStatus")) el("btnLoginStatus").onclick = function () {
      pillLogin.style.display = "inline-flex";
      runTest(this, pillLogin, function () { return api("provider/login-status", brainBody()); }, "Comprobando…");
    };
    var pill = el("pillProv");
    if (el("btnNode")) el("btnNode").onclick = function () {
      pill.style.display = "inline-flex";
      runTest(this, pill, function () { return api("check", { what: "node" }); });
    };
    if (el("btnInstall")) el("btnInstall").onclick = function () {
      pill.style.display = "inline-flex";
      runTest(this, pill, function () { return api("provider/install", brainBody()); }, "Instalando…");
    };
    if (el("btnCheckClaude")) el("btnCheckClaude").onclick = function () {
      pill.style.display = "inline-flex";
      runTest(this, pill, function () {
        return api("provider/check", brainBody());
      }).then(function (r) {
        if (r.ok && r.path) {
          setCliPath(r.path);
          if (el("claudePath")) el("claudePath").value = r.path;
        }
      });
    };
    var pb = el("pillBrain");
    el("btnBrain").onclick = function () {
      pb.style.display = "inline-flex";
      runTest(this, pb, function () {
        return api("test-brain", brainBody({ workspace: S.workspace || S.wsSuggested }));
      }, "Despertando al cerebro… (puede tardar)").then(function (r) {
        S.brainOk = !!(r && r.ok); save(); renderStepper();
        if (S.brainOk) toast("¡El cerebro está vivo! 🧠");
      });
    };
  }

  // ── step 2: hermes ────────────────────────────────────────────────────────
  function rHermes() {
    return '' +
      '<div class="eyebrow">Paso 2 · Hermes</div>' +
      '<h1>El motor de tu agente</h1>' +
      '<p class="lead">Hermes es lo que le da manos a tu agente: envía mensajes, maneja archivos, ' +
      'busca en la web y más. <b>Ya quedó instalado y configurado por ti</b> durante la instalación — ' +
      'no tienes que responder ninguna pregunta ni tocar ajustes.</p>' +
      '<div class="card"><div class="row" style="justify-content:space-between">' +
      '<div class="grow"><b>Comprobar que está listo</b>' +
      '<div class="muted small">Solo confirmamos que responde. Este asistente se encarga del resto.</div></div>' +
      '<button class="btn btn-primary" id="btnHermes">Comprobar</button></div>' +
      '<div id="pillHermes" class="pill" style="display:none;margin-top:8px"></div></div>' +
      '<p class="muted small">Todo lo técnico de Hermes lo ajusta este asistente al final. Continúa cuando el check esté en verde.</p>';
  }
  function eHermes() {
    var pill = el("pillHermes");
    if (el("btnHermes")) el("btnHermes").onclick = function () {
      pill.style.display = "inline-flex";
      runTest(this, pill, function () { return api("check", { what: "hermes" }); }).then(function (r) {
        S.hermesOk = !!(r && r.ok); if (r && r.path) S.hermes = r.path; save(); renderStepper();
      });
    };
  }

  // ── step 3: agent identity + use-cases ─────────────────────────────────────
  function rAgent() {
    var id = S.identity;
    var chips = META.usecases.map(function (u) {
      var sel = S.usecases.indexOf(u.id) >= 0 ? " sel" : "";
      return '<div class="chip' + sel + '" data-uid="' + u.id + '">' +
        '<div class="cic">' + u.icon + '</div><div class="grow">' +
        '<div class="cttl">' + esc(u.label) + '</div>' +
        '<div class="cblurb">' + esc(u.blurb) + '</div></div></div>';
    }).join("");
    return '' +
      '<div class="eyebrow">Paso 3 · Tu agente</div>' +
      '<h1>Dale personalidad y un propósito</h1>' +
      '<p class="lead">Con esto tu agente arranca “templado”: ya sabe quién es, para qué existe ' +
      'y qué tareas domina. No empezará de cero.</p>' +
      // «Ayúdame a escribirlo»: her words in, the form filled in as a suggestion.
      '<div class="card pad" style="margin-bottom:14px"><b>✨ ¿No sabes qué poner? Cuéntamelo ' +
      'con tus palabras</b><div class="muted small" style="margin:4px 0 8px">Por ejemplo: ' +
      '«Soy dentista. Quiero que conteste a mis pacientes por WhatsApp, les agende citas y ' +
      'me avise si algo es urgente.» Yo lleno el formulario y tú lo corriges.</div>' +
      '<textarea id="agDraftIn" rows="3" placeholder="Qué quieres que haga, para quién, por ' +
      'dónde te escriben…"></textarea><div class="row" style="margin-top:8px">' +
      '<button class="btn btn-soft btn-sm" id="agDraft">Ayúdame a escribirlo</button>' +
      '<span class="muted small grow" id="agDraftOut"></span></div></div>' +
      starterChips() +
      '<div class="card pad">' +
      field("agent_name", "¿Cómo se llama tu agente?", "Daneel", id.agent_name) +
      field("purpose", "¿Para qué existe?", "En una frase. Ej: “Me ayuda a coordinar a mi equipo y clientes.”", id.purpose, true) +
      field("business", "Contexto: tu negocio, persona o sitio web (opcional)", "Ej: iGalenus, salud digital, igalenus.com", id.business, true) +
      field("approach", "¿Por dónde debería empezar? (opcional)", "Ej: “Familiarízate con iGalenus por su web e industria.”", id.approach, true) +
      '</div>' +
      // Where the agent's files live. Asked here, while the agent is being created, rather
      // than left in an advanced fold: it decides where her own notes end up, what gets
      // backed up, and what a sync client will fight over.
      '<h2>¿Dónde trabajará?</h2>' +
      '<div class="card pad">' +
      '<p class="small muted" style="margin-top:0">Tu agente necesita una carpeta donde ' +
      '<b>trabajar</b>. Es la que abre por defecto: ahí lee y escribe los archivos que le ' +
      'pidas, lo que descargue o genere, y lo que organice para ti.</p>' +
      '<p class="small muted">No es donde se guarda su configuración — de eso se encarga ' +
      'Olivaw por su cuenta. Esta es la carpeta que <b>tú</b> abrirás para ver su trabajo, ' +
      'y la que querrás <b>respaldar</b>. Si ya tienes una carpeta con el material con el ' +
      'que quieres que trabaje, elígela. Si no, deja la recomendada: se puede cambiar ' +
      'después.</p>' +
      '<label class="field" style="margin-top:12px"><span class="lab">Carpeta de trabajo</span>' +
      '<input type="text" id="wsPath" placeholder="' + esc(S.wsSuggested || "") + '" value="' +
      esc(S.workspace || "") + '"></label>' +
      '<div class="row">' +
      '<button class="btn btn-soft btn-sm" id="wsPick">Elegir carpeta…</button>' +
      '<button class="btn btn-ghost btn-sm" id="wsDefault">Usar la recomendada</button>' +
      '</div><div id="wsInfo" style="margin-top:10px"></div></div>' +

      agentConnectCard() +

      '<h2>¿En qué lo usarás? <span class="muted small">(elige una o varias)</span></h2>' +
      '<div class="chips" id="ucChips">' + chips + '</div>' +
      '<div class="card" style="margin-top:16px"><div class="row">' +
      '<button class="btn btn-soft btn-sm" id="btnPreview">Previsualizar sus instrucciones</button>' +
      '<span class="muted small">Verás el archivo que guía a tu agente.</span></div>' +
      '<div id="previewWrap" style="display:none;margin-top:12px"><pre id="previewMd"></pre></div></div>';
  }
  // Starter agents by industry (starters.py): one pick fills in what the agent is for,
  // where to start and the abilities that kind of business uses. The routines it lists
  // are proposed by the agent itself in its first conversations, never created here.
  function starterChips() {
    if (!(META.starters || []).length) return "";
    return '<h2>¿Qué tipo de negocio es? <span class="muted small">(opcional)</span></h2>' +
      '<div class="chips" id="stChips">' + META.starters.map(function (s) {
        var sel = S.starter === s.id ? " sel" : "";
        return '<div class="chip' + sel + '" data-sid="' + esc(s.id) + '" title="' +
          esc("Rutinas que te propondrá: " + (s.routines || []).join(" · ")) + '">' +
          '<div class="cic">' + s.icon + '</div><div class="grow">' +
          '<div class="cttl">' + esc(s.label) + '</div>' +
          '<div class="cblurb">' + esc(s.blurb) + '</div></div></div>';
      }).join("") + '</div><div class="muted small" style="margin:6px 0 14px">Tu agente ' +
      'llega sabiendo cómo funciona ese tipo de negocio, y en sus primeras conversaciones ' +
      'te propone las rutinas que suelen servir. Sólo crea las que le digas que sí.</div>';
  }

  function pickStarter(sid, fill) {
    var prev = S.starter;
    if (prev) {
      var i = S.usecases.indexOf(prev);
      if (i >= 0) S.usecases.splice(i, 1);
    }
    S.starter = (prev === sid && !fill) ? "" : sid;
    var st = (META.starters || []).filter(function (s) { return s.id === S.starter; })[0];
    if (st) {
      [st.id].concat(st["with"] || []).forEach(function (u) {
        if (S.usecases.indexOf(u) < 0) S.usecases.push(u);
      });
      if (!(S.identity.purpose || "").trim()) S.identity.purpose = st.purpose;
      if (!(S.identity.approach || "").trim()) S.identity.approach = st.approach;
    }
    save();
  }

  // ── who the new agent will be able to ask ─────────────────────────────────
  // Asked here, while the agent is being created, because the alternative is what actually
  // happened on this machine: two agents arrived, were connected to nothing, and the owner
  // found out from the silence. Only shown when there is somebody to connect to, and only
  // when creating - an agent that already exists has its own panel, which knows its real
  // links instead of guessing them from here.
  function agentConnectCard() {
    if (!(S.agent && S.agent.mode === "new")) return "";
    var list = allAgents();
    if (!list.length) return "";
    if (!S.team || !S.team.asked) {
      S.team = { asked: true, connect: list.filter(function (a) { return a.is_default; })
                                           .map(function (a) { return a.slug; }) };
      save();
    }
    var picked = S.team.connect || [];
    var rows = list.map(function (a) {
      var on = picked.indexOf(a.slug) >= 0;
      return '<label class="connpick"><input type="checkbox" data-conn="' + esc(a.slug) +
        '"' + (on ? " checked" : "") + '><span class="grow"><b>' + esc(agentLabel(a)) +
        "</b>" + (a.is_default ? ' <span class="badge">principal</span>' : "") +
        "</span></label>";
    }).join("");
    return '<h2>¿Con quién podrá hablar?</h2>' +
      '<div class="card pad">' +
      '<p class="small muted" style="margin-top:0">Tus agentes pueden preguntarse cosas ' +
      'entre ellos cuando el que recibe la pregunta no es el que tiene la respuesta. ' +
      'Marca con quién quieres que <b>este</b> pueda hablar — en los dos sentidos. ' +
      'Podrás cambiarlo cuando quieras, y luego decirle a cada uno <i>cuándo</i> ' +
      'escribir.</p>' +
      '<div class="connpicks">' + rows + "</div>" +
      '<p class="small muted" style="margin:10px 0 0">Si no marcas ninguno, trabajará por ' +
      'su cuenta. Los demás agentes se quedan exactamente como están.</p></div>';
  }

  function field(key, lab, ph, val, area) {
    var input = area
      ? '<textarea data-k="' + key + '" placeholder="' + esc(ph) + '">' + esc(val) + '</textarea>'
      : '<input type="text" data-k="' + key + '" placeholder="' + esc(ph) + '" value="' + esc(val) + '">';
    return '<label class="field"><span class="lab">' + esc(lab) + '</span>' + input + '</label>';
  }
  function eAgent() {
    Array.prototype.forEach.call(document.querySelectorAll("#panel [data-k]"), function (inp) {
      inp.oninput = function () { S.identity[inp.getAttribute("data-k")] = inp.value; save(); renderStepper(); };
    });
    Array.prototype.forEach.call(document.querySelectorAll("#panel [data-conn]"),
      function (c) {
        c.onchange = function () {
          var slug = c.getAttribute("data-conn");
          if (!S.team) S.team = { asked: true, connect: [] };
          var list = S.team.connect || (S.team.connect = []);
          var i = list.indexOf(slug);
          if (c.checked && i < 0) list.push(slug);
          if (!c.checked && i >= 0) list.splice(i, 1);
          save();
        };
      });
    Array.prototype.forEach.call(document.querySelectorAll("#stChips .chip"), function (c) {
      c.onclick = function () { pickStarter(c.getAttribute("data-sid")); render(); };
    });
    if (el("agDraft")) el("agDraft").onclick = function () {
      var b = this, out = el("agDraftOut"), text = (el("agDraftIn").value || "").trim();
      b.disabled = true; out.textContent = "Pensándolo… (puede tardar un minuto)";
      api("agent/draft", { text: text }).then(function (r) {
        b.disabled = false;
        if (!r || !r.ok) { out.textContent = (r && r.detail) || "No pude."; return; }
        ["agent_name", "purpose", "business", "approach"].forEach(function (k) {
          if (r[k]) S.identity[k] = r[k];
        });
        (r.usecase_ids || []).forEach(function (u) {
          if (S.usecases.indexOf(u) < 0) S.usecases.push(u);
        });
        if (r.starter) pickStarter(r.starter, true);
        save(); render();
        toast("Listo: revisa lo que llené y cámbialo a tu gusto");
        var o = el("agDraftOut");
        if (o && r.tips && r.tips.length) o.textContent = "💡 " + r.tips.join(" · ");
      });
    };
    Array.prototype.forEach.call(document.querySelectorAll("#ucChips .chip"), function (c) {
      c.onclick = function () {
        var uid = c.getAttribute("data-uid"), i = S.usecases.indexOf(uid);
        if (i >= 0) { S.usecases.splice(i, 1); c.classList.remove("sel"); }
        else { S.usecases.push(uid); c.classList.add("sel"); }
        save();
      };
    });
    el("btnPreview").onclick = function () {
      var b = this; b.disabled = true;
      var identity = Object.assign({}, S.identity, { owner_id: S.owner_id });
      api("preview-prompt", { identity: identity, usecase_ids: S.usecases }).then(function (r) {
        b.disabled = false;
        if (r && r.ok) { el("previewWrap").style.display = "block"; el("previewMd").textContent = r.markdown; }
      });
    };

    // ── the agent's folder ───────────────────────────────────────────────────
    // Left empty on purpose when she does not care: the server falls back to the
    // recommended path, so "skip" is the default rather than an extra decision.
    function wsPaint(info) {
      var box = el("wsInfo"); if (!box) return;
      if (!info) { box.innerHTML = ""; return; }
      var out = "";
      if (!info.ok) {
        out = '<div class="callout small">⚠️ ' + esc(info.detail || "No se puede usar.") + '</div>';
      } else {
        var head = info.reused
          ? "✓ Ya hay un agente trabajando aquí. Seguirá con esos archivos."
          : (info.exists ? "✓ La carpeta existe." : "✓ Se creará al activar.");
        out = '<div class="callout small">' + esc(head) +
          (info.free ? ' <span class="muted">(' + esc(info.free) + ' libres)</span>' : "") +
          '<br><code class="small">' + esc(info.path) + '</code></div>';
      }
      (info.warnings || []).forEach(function (w) {
        out += '<div class="small muted" style="margin-top:6px">• ' + esc(w) + '</div>';
      });
      box.innerHTML = out;
    }

    function wsCheck() {
      var v = (el("wsPath") || {}).value || "";
      S.workspace = v.trim();
      save();
      if (!S.workspace) {
        // Nothing typed is a valid answer - show what that will actually mean.
        wsPaint({ ok: true, exists: false, path: S.wsSuggested || "",
                  warnings: ["Se usará la carpeta recomendada. Puedes cambiarla después."] });
        return;
      }
      api("workspace/inspect", { path: S.workspace }).then(wsPaint);
    }

    if (el("wsPath")) {
      var t = null;
      el("wsPath").oninput = function () { clearTimeout(t); t = setTimeout(wsCheck, 350); };
    }
    if (el("wsDefault")) el("wsDefault").onclick = function () {
      S.workspace = "";
      if (el("wsPath")) el("wsPath").value = "";
      save(); wsCheck();
    };
    if (el("wsPick")) el("wsPick").onclick = function () {
      var b = this; b.disabled = true; b.textContent = "Elige en la ventana…";
      api("workspace/pick", { start: S.workspace || S.wsSuggested || "" }).then(function (r) {
        b.disabled = false; b.textContent = "Elegir carpeta…";
        if (r && r.ok && r.path) {
          S.workspace = r.path;
          if (el("wsPath")) el("wsPath").value = r.path;
          save(); wsCheck();
        } else if (r && !r.cancelled && r.detail) {
          toast(r.detail);
        }
      });
    };

    // Name the suggestion after the agent, then show what the current answer means.
    api("workspace/suggest", { agent_name: (S.identity.agent_name || "") }).then(function (r) {
      if (r && r.ok) {
        S.wsSuggested = r.path;
        if (el("wsPath")) el("wsPath").placeholder = r.path;
        if (el("wsPick") && !r.picker) el("wsPick").style.display = "none";
        save();
      }
      wsCheck();
    });
  }

  // ── step 4: channel (Telegram, owner lock) ─────────────────────────────────
  function rChannel() {
    var botLink = S.bot_username ? "https://t.me/" + S.bot_username : "";
    return '' +
      '<div class="eyebrow">Paso 4 · Tu canal</div>' +
      '<h1>Conéctate como el dueño</h1>' +
      '<p class="lead">Telegram será tu línea directa con el agente. <b>Solo tu cuenta</b> podrá ' +
      'darle órdenes o cambiar su configuración — nadie más.</p>' +
      '<div class="callout small">No se puede crear un bot por API: se hace en un chat corto con ' +
      '<b>BotFather</b>. Yo me encargo de todo lo demás automáticamente en cuanto pegues el token — ' +
      'incluido el <b>candado de dueño</b> (queda escrito en Hermes al activar).</div>' +
      '<h2>1 · Crea tu bot con BotFather</h2>' +
      '<div class="guide">' +
      '<div class="g"><div class="gn"></div><div class="gt"><b>Abre BotFather</b> en Telegram ' +
      '<a href="https://t.me/BotFather" target="_blank" rel="noopener noreferrer">t.me/BotFather</a></div></div>' +
      '<div class="g"><div class="gn"></div><div class="gt">Envía <code>/newbot</code> y sigue las dos ' +
      'preguntas: un nombre y un usuario que termine en <code>bot</code>.</div></div>' +
      '<div class="g"><div class="gn"></div><div class="gt">Copia el <b>token</b> que te da (algo como ' +
      '<code>123456:ABC-...</code>) y pégalo aquí abajo.</div></div></div>' +
      '<div class="card">' +
      '<label class="field"><span class="lab">Token del bot</span>' +
      '<input type="password" id="tgToken" placeholder="123456789:AA..." value="' + esc(S.token) + '"></label>' +
      '<div class="row"><button class="btn btn-primary" id="btnValidate">Validar token</button>' +
      '<span id="pillTg" class="pill" style="display:none"></span></div>' +
      // Persistent confirmation. The pill that runTest writes is destroyed a moment later
      // by the render() that follows a successful validation, so on its own the success
      // message flashed and vanished - the token worked and the screen never said so.
      (S.bot_username
        ? '<div class="callout small" style="margin-top:12px">✅ Token válido. Tu bot es ' +
          '<b>@' + esc(S.bot_username) + '</b>' +
          (S.tokenCleaned ? ' <span class="muted">(limpiamos el texto que pegaste: ' +
            esc(S.tokenCleaned) + ')</span>' : "") +
          '<br><span class="muted">Sigue con el paso 2 para vincularte como dueño.</span></div>'
        : "") + '</div>' +

      '<h2>2 · Vincula tu cuenta como dueño</h2>' +
      '<div class="card"><p class="small muted" style="margin-top:0">' +
      'Para asegurar que <b>solo tú</b> quedes como dueño, abre tu bot y envíale este código exacto:</p>' +
      '<div class="callout" style="text-align:center;font-size:22px;letter-spacing:3px"><b>' + esc(S.owner_code) + '</b></div>' +
      '<p class="small muted">Luego pulsa «Vincularme». Solo la cuenta que envíe este código quedará como dueña.</p>' +
      (botLink ? '<a class="btn btn-soft btn-sm" href="' + botLink + '" target="_blank" rel="noopener noreferrer">Abrir mi bot</a> ' : "") +
      '<div class="row" style="margin-top:8px"><button class="btn btn-primary" id="btnCapture">Vincularme como dueño</button>' +
      '<span id="pillOwner" class="pill" style="display:none"></span></div>' +
      (S.owner_id ? '<div class="callout small" style="margin-top:12px">🔒 Dueño: <b>' + esc(S.owner_username || S.owner_id) +
        '</b> (id ' + esc(S.owner_id) + '). Será el único con control del agente.</div>' : "") +
      '</div>' +

      '<h2>3 · Personaliza y prueba</h2>' +
      '<div class="card"><div class="row">' +
      '<button class="btn btn-soft btn-sm" id="btnBrand">Personalizar el bot</button>' +
      '<button class="btn btn-soft btn-sm" id="btnTgTest">Enviar mensaje de prueba</button>' +
      '</div><div id="pillBrand" class="pill" style="display:none;margin-top:8px"></div></div>' +

      '<details><summary>Opciones avanzadas (repositorio, alertas)</summary>' +
      field2("repo", "Repositorio de actualizaciones", S.repo) +
      field2("maintainer_id", "Chat id para alertas de mantenimiento (opcional)", S.maintainer_id) +
      field2("install_dir", "Carpeta de instalación", S.install_dir) +
      '</details>';
  }
  function field2(key, lab, val) {
    return '<label class="field" style="margin-top:12px"><span class="lab">' + esc(lab) + '</span>' +
      '<input type="text" data-adv="' + key + '" value="' + esc(val || "") + '"></label>';
  }
  function eChannel() {
    var tok = el("tgToken"); tok.oninput = function () { S.token = tok.value.trim(); save(); };
    Array.prototype.forEach.call(document.querySelectorAll("#panel [data-adv]"), function (inp) {
      inp.oninput = function () { S[inp.getAttribute("data-adv")] = inp.value; save(); };
    });
    var pillTg = el("pillTg");
    el("btnValidate").onclick = function () {
      pillTg.style.display = "inline-flex";
      runTest(this, pillTg, function () { return api("telegram/validate", { token: S.token }); }).then(function (r) {
        if (r && r.ok) {
          // Keep the token the server actually authenticated with, not the raw paste.
          // A copy from BotFather often carries an invisible character; storing the raw
          // text would write a token into .env that looks right and authenticates nowhere.
          if (r.token) S.token = r.token;
          S.bot_username = r.username || "";
          S.tokenCleaned = (r.notes && r.notes.length) ? r.notes.join(" y ") : "";
          save(); render();
          toast("Token válido: @" + (r.username || "tu bot"));
        }
      });
    };
    var pillOwner = el("pillOwner");
    el("btnCapture").onclick = function () {
      pillOwner.style.display = "inline-flex";
      runTest(this, pillOwner, function () { return api("telegram/capture", { token: S.token, code: S.owner_code }); }).then(function (r) {
        if (r && r.ok) {
          S.owner_id = String(r.owner_id); S.chat_id = String(r.chat_id);
          S.owner_username = r.name || r.username || "";
          if (!S.identity.owner_name) S.identity.owner_name = r.name || r.username || "";
          save(); render();
          toast("Vinculado como dueño: " + (S.owner_username || S.owner_id));
        }
      });
    };
    var pillBrand = el("pillBrand");
    el("btnBrand").onclick = function () {
      pillBrand.style.display = "inline-flex";
      runTest(this, pillBrand, function () {
        return api("telegram/brand", { token: S.token, agent_name: S.identity.agent_name, purpose: S.identity.purpose });
      }, "Personalizando…");
    };
    el("btnTgTest").onclick = function () {
      pillBrand.style.display = "inline-flex";
      runTest(this, pillBrand, function () {
        return api("telegram/test", { token: S.token, chat_id: S.chat_id, agent_name: S.identity.agent_name });
      }, "Enviando…");
    };
  }

  // ── step 5: finish ──────────────────────────────────────────────────────
  function rFinish() {
    if (S.applied && S.applyResult) return rFinished(S.applyResult);
    var missing = [];
    if (!S.brainOk) missing.push("probar el cerebro (Paso 1)");
    if (!(S.identity.agent_name || "").trim()) missing.push("ponerle nombre a tu agente (Paso 3)");
    if (!S.owner_id) missing.push("vincular tu cuenta de Telegram (Paso 4)");
    var warn = missing.length
      ? '<div class="callout warn"><b>Antes de activar, te falta:</b><ul style="margin:6px 0 0">' +
        missing.map(function (m) { return "<li>" + esc(m) + "</li>"; }).join("") + "</ul></div>"
      : '<div class="callout"><b>Todo listo para activar.</b> Revisé el cerebro, el nombre y tu canal.</div>';
    return '' +
      '<div class="eyebrow">Paso 5 · Activación</div>' +
      '<h1>Todo junto</h1>' +
      '<p class="lead">Voy a escribir la configuración de tu agente y a encender el supervisor, ' +
      'que lo mantiene vivo y lo actualiza solo cuando no lo estés usando.</p>' +
      warn +
      '<div class="card pad"><b>Resumen</b><ul class="filelist">' +
      sumline("🧠", "Cerebro", cliLabel() + (S.brainOk ? " · probado ✓" : "")) +
      sumline("✨", "Agente", (S.identity.agent_name || "sin nombre") + (S.identity.purpose ? " — " + S.identity.purpose : "")) +
      sumline("🧩", "Habilidades", S.usecases.length ? String(S.usecases.length) + " seleccionadas" : "ninguna") +
      sumline("🔒", "Dueño", S.owner_id ? (S.owner_username || S.owner_id) + " (id " + S.owner_id + ")" : "sin vincular") +
      sumline("📁", "Carpeta", S.workspace || S.wsSuggested || "(predeterminada)") +
      '</ul></div>' +
      '<div class="row"><button class="btn btn-primary" id="btnApply">Aplicar y activar</button>' +
      '<span id="pillApply" class="pill" style="display:none"></span></div>';
  }
  function sumline(ic, k, v) {
    return "<li>" + ic + " <b>" + esc(k) + ":</b> <span class='muted'>" + esc(v) + "</span></li>";
  }
  // Did Telegram really connect? The wizard used to declare success once the files were written,
  // so a revoked token produced a green screen and a silent bot.
  function telegramVerdict(tg) {
    if (!tg || !tg.state) return "";
    var fixes = {
      token_rejected: "Abre @BotFather, envía <code>/token</code>, elige tu bot y pega aquí el " +
        "token nuevo. El anterior deja de servir en cuanto generas otro.",
      token_rejected_log: "Pulsa «Reiniciar el gateway» para que tome el token nuevo.",
      webhook_set: "Ese bot tiene un webhook puesto y por eso no recibe nada. Quítalo (o usa " +
        "otro bot) y vuelve a comprobar.",
      gateway_down: "El gateway no está corriendo. Pulsa «Reiniciar el gateway».",
      no_token: "Falta el token en este perfil: vuelve al paso de Telegram y pégalo.",
      unreachable: "No hubo forma de hablar con Telegram desde este equipo. Comprueba la " +
        "conexión y vuelve a intentarlo."
    };
    var good = tg.ok;
    var cls = good ? (tg.state === "connected" ? "" : "warn") : "warn";
    var title = good
      ? (tg.state === "connected" ? "Telegram conectado ✅" : "Telegram conectado, pero incompleto ⚠️")
      : "Telegram NO está funcionando ⚠️";
    var notes = (tg.notes || []).map(function (n) {
      return '<div class="muted small" style="margin-top:6px">ℹ️ ' + esc(n) + "</div>";
    }).join("");
    return '<div class="callout ' + cls + '" id="tgVerdict"><b>' + title + "</b> " +
      esc(tg.detail || "") +
      (fixes[tg.state] ? '<div style="margin-top:6px">' + fixes[tg.state] + "</div>" : "") +
      notes +
      '<div class="row" style="margin-top:10px;gap:8px">' +
      '<button class="btn btn-soft btn-sm" id="tgRecheck">Volver a comprobar</button>' +
      (good ? "" : '<button class="btn btn-soft btn-sm" id="tgRestart">Reiniciar el gateway</button>') +
      '<span id="tgPill" class="pill" style="display:none"></span></div></div>';
  }

  function wireTelegramVerdict() {
    var pill = el("tgPill");
    function recheck(after) {
      if (pill) { pill.style.display = "inline-flex"; pill.className = "pill load"; pill.textContent = "Comprobando…"; }
      api("telegram/health", { profile: targetProfile() }).then(function (tg) {
        if (S.applyResult) { S.applyResult.telegram = tg; save(); }
        render();
        if (tg && tg.ok) toast("Telegram conectado ✅");
      });
      if (after) after();
    }
    if (el("tgRecheck")) el("tgRecheck").onclick = function () { recheck(); };
    // connections/reconnect, not agent/action: this button used to send {action,profile} to
    // a route that reads {action,slug}, so the slug arrived empty, the server answered
    // "identificador inválido", and the only thing that ever happened was the word
    // "Reiniciando…" on the button. It then re-checked the unchanged gateway and reported
    // the same failure - which reads as "restarting did not help".
    if (el("tgRestart")) el("tgRestart").onclick = function () {
      var b = this; b.disabled = true; b.textContent = "Reiniciando…";
      api("connections/reconnect", { profile: targetProfile() }).then(function (r) {
        if (r && r.detail) toast(r.detail);
        recheck();
      });
    };
  }

  function rFinished(res) {
    var files = (res.written || []).map(function (f) { return "<li>📄 " + esc(f) + "</li>"; }).join("");
    var warns = (res.warnings || []).map(function (w) { return '<div class="callout warn small">' + esc(w) + "</div>"; }).join("");
    var tgBox = telegramVerdict(res.telegram);
    var botLink = S.bot_username ? "https://t.me/" + S.bot_username : "";
    // Owner-lock section depends on whether we configured Hermes natively.
    var lock;
    if (res.hermes_native) {
      var steps = ((res.hermes && res.hermes.steps) || [])
        .map(function (s) { return "<li>" + (s.ok ? "✅" : "⚠️") + " " + esc(s.name) + "</li>"; }).join("");
      lock = '<div class="callout"><b>Candado de dueño activado 🔒</b> — dejé escrito en Hermes que ' +
        '<b>solo tu cuenta</b> puede mandarle órdenes (TELEGRAM_ALLOWED_USERS), configuré el modelo ' +
        'y reinicié el gateway. No tienes que tocar ningún archivo.' +
        (steps ? '<ul class="filelist" style="margin-top:8px">' + steps + '</ul>' : '') + '</div>';
    } else {
      lock = '<div class="callout warn"><b>Candado de dueño 🔒</b> — no encontramos el comando ' +
        '<code>hermes</code>, así que dejé <code>hermes-config-snippet.yaml</code> listo para pegar ' +
        'en tu configuración cuando instales Hermes (incluye la restricción de dueño).</div>';
    }
    var newNote = "";
    if (S.agent && S.agent.mode === "new" && res.agent) {
      newNote = '<div class="callout"><b>Nuevo agente aislado creado 🧩</b> — «' +
        esc(res.agent.name || res.agent.slug) + '» corre en su propio perfil <code>' +
        esc(res.agent.profile || res.agent.slug) + '</code> y puerto <code>' +
        esc(res.agent.port) + '</code>, con su propia memoria y bot. No comparte nada con los demás.</div>';
    }
    // What the "¿con quién podrá hablar?" answer actually did. Said here rather than left
    // for her to discover, and with the half that is still missing named out loud: the
    // links exist, the reasons do not, and an agent with a link and no reason knows it may
    // write without knowing when.
    var teamNote = "";
    var tm = res.team || {};
    if ((tm.linked || []).length) {
      var who = tm.linked.map(function (s) {
        var a = agentBySlug(s);
        return a ? agentLabel(a) : s;
      });
      teamNote = '<div class="callout"><b>Conectado con el equipo 🤝</b> — puede hablar ' +
        'con <b>' + esc(who.join(", ")) + '</b>, en los dos sentidos.' +
        (tm.adopted ? " He anotado además las conexiones que ya existían entre tus otros " +
          "agentes, tal cual estaban." : "") +
        '<br>Falta lo importante: <b>cuándo</b> debe escribirle a cada uno. Eso es lo que ' +
        'hace que pregunte en el momento justo en vez de no preguntar nunca.' +
        '<div class="row" style="margin-top:10px">' +
        '<button class="btn btn-soft btn-sm" id="fnTeam">Escribirlo ahora</button>' +
        "</div></div>";
    } else if (tm.ok && tm.linked && !tm.linked.length) {
      teamNote = '<div class="callout"><b>Trabajará por su cuenta.</b> No lo conecté con ' +
        'ningún otro agente. Puedes cambiarlo cuando quieras en «Con quién habla».</div>';
    }
    // Isolated Claude account: needs a one-time login into ITS config dir.
    var isoNote = "";
    var cdir = res.agent && res.agent.claude_config_dir;
    if (cdir) {
      isoNote = '<div class="callout warn"><b>Cuenta de Claude separada 🔑</b> — este agente usa su ' +
        'propia sesión de Claude. Ábrela <b>una vez</b> en una terminal:<br>' +
        '<b>Windows:</b> <code>set CLAUDE_CONFIG_DIR=' + esc(cdir) + '</code> y luego <code>claude</code><br>' +
        '<b>Mac/Linux:</b> <code>CLAUDE_CONFIG_DIR="' + esc(cdir) + '" claude</code><br>' +
        'Inicia sesión con la cuenta de Claude que quieras para este agente.</div>';
    }
    return '' +
      '<div class="done-hero"><div class="big">🎉</div>' +
      '<h1>' + ((res.telegram && !res.telegram.ok) ? 'Casi listo' : '¡Tu agente está vivo!') + '</h1>' +
      '<p class="lead">' + ((res.telegram && !res.telegram.ok)
        ? 'Escribí todo y encendí el supervisor, pero falta un paso para que puedas hablarle.'
        : 'Ya escribí todo y encendí el supervisor. A partir de ahora se actualiza solo, ' +
          'en silencio, cuando no lo estés usando.') + '</p></div>' +
      // The verdict goes FIRST: "your agent is alive" is a lie if Telegram never connected,
      // and this is the screen where that lie used to be told.
      tgBox +
      newNote + teamNote + isoNote +
      (botLink ? '<div class="card pad" style="text-align:center"><b>Habla con tu agente ahora</b>' +
        '<p class="muted small">Abre tu bot en Telegram y salúdalo.</p>' +
        '<a class="btn btn-primary" href="' + botLink + '" target="_blank" rel="noopener noreferrer">Abrir ' +
        esc(S.identity.agent_name || "mi agente") + ' en Telegram</a></div>' : "") +
      '<h2>Últimos detalles</h2>' +
      lock +
      warns +
      '<details style="margin-top:12px"><summary>Archivos que creé</summary><ul class="filelist">' + files + '</ul></details>' +
      '<div class="guide" style="margin-top:16px">' +
      '<div class="g"><div class="gn"></div><div class="gt">Si aún no lo hiciste: abre una terminal y ejecuta ' +
      '<code>claude</code> para iniciar sesión una vez.</div></div>' +
      '<div class="g"><div class="gn"></div><div class="gt">Asegúrate de que el gateway de Hermes esté corriendo.</div></div>' +
      '<div class="g"><div class="gn"></div><div class="gt">Escríbele a tu bot: ¡ya piensa por ti!</div></div>' +
      '</div>' +
      '<div class="callout" style="margin-top:14px">➕ <b>Opcional:</b> pulsa «Continuar» para ' +
      'conectar más canales — WhatsApp, Slack, webhooks (Google Chat) y correo por SMTP.</div>';
  }
  function eFinish() {
    // The finished screen renders through here too (rFinish returns rFinished when applied),
    // so the verdict's buttons get wired on both passes.
    wireTelegramVerdict();
    if (el("fnTeam")) el("fnTeam").onclick = function () {
      var r = S.applyResult || {};
      goSec("conexiones", (r.agent && r.agent.slug) || S.sel);
    };
    var btn = el("btnApply"); if (!btn) return;
    var pill = el("pillApply");
    btn.onclick = function () {
      pill.style.display = "inline-flex";
      var payload = {
        provider: S.provider, claude: S.claude || "", codex: S.codex || "",
        install_dir: S.install_dir,
        workspace: S.workspace || S.wsSuggested || "", repo: S.repo, token: S.token, owner_id: S.owner_id,
        chat_id: S.chat_id, maintainer_id: S.maintainer_id, lang: "es",
        identity: S.identity, usecase_ids: S.usecases, tavily_key: S.tavily_key,
        hermes_config: S.hermes_config,
        agent: S.agent, bot_username: S.bot_username,
        // Only sent when the question was actually on screen: the server does nothing at
        // all without `asked`, so an older page or a one-agent machine changes no map.
        team: (S.team && S.team.asked) ? S.team : {}
      };
      runTest(btn, pill, function () {
        return api("apply", payload).then(function (r) {
          if (!r || !r.ok) return r;
          return api("finish", {}).then(function (f) {
            r.detail = f && f.ok ? "Configuración aplicada y supervisor iniciado."
              : "Configuración aplicada (inicia el supervisor manualmente).";
            return r;
          });
        });
      }, "Aplicando…").then(function (r) {
        if (r && r.ok) {
          S.applied = true; S.applyResult = r; S._max = STEPS.length - 1;
          if (r.agent && r.agent.slug) S.sel = r.agent.slug;
          save(); render();
          refreshAgents();   // the console's list must include what we just created
        }
      });
    };
  }

  // ── step 6: extra channels (optional) ─────────────────────────────────────
  // Which agent the panels on screen are about: the one selected in the console, or -
  // during setup - the one being installed. Null means the default agent, which is bare
  // hermes with no -p.
  function targetProfile() {
    if (S.view === "console") {
      var a = curAgent();
      return (a && !a.is_default) ? (a.profile || a.slug) : null;
    }
    if (S.agent && S.agent.mode === "new" && S.applyResult && S.applyResult.agent)
      return S.applyResult.agent.profile;
    if (S.agent && S.agent.mode === "reconfigure") return S.agent.slug;
    return null; // default agent -> bare hermes
  }
  // What to CALL the agent being configured. Only the browser needs it so far: with one
  // window per agent, the window has to say whose it is or they are indistinguishable.
  function targetName() {
    if (S.view === "console") return agentLabel(curAgent());
    if (S.applyResult && S.applyResult.agent && S.applyResult.agent.name)
      return S.applyResult.agent.name;
    return (S.agent && S.agent.name) || "";
  }
  function targetWorkspace() {
    if (S.view === "console") {
      var a = curAgent();
      if (a && a.workspace) return a.workspace;
    }
    if (S.applyResult && S.applyResult.agent && S.applyResult.agent.workspace)
      return S.applyResult.agent.workspace;
    return S.workspace || "";
  }
  function chLine(id) { return '<span id="' + id + '" class="pill" style="display:none;margin-top:8px"></span>'; }

  function rChannels() {
    if (!S.applied) {
      return '<div class="eyebrow">Paso 6 · Más canales</div><h1>Primero activa tu agente</h1>' +
        '<p class="lead">Vuelve al paso anterior y pulsa «Aplicar y activar». Luego podrás ' +
        'conectar WhatsApp, Slack, webhooks y correo.</p>';
    }
    return '' +
      '<div class="eyebrow">Paso 6 · Más canales <span class="muted">(opcional)</span></div>' +
      '<h1>¿Por dónde más pueden hablarle?</h1>' +
      '<p class="lead">Tu agente ya vive en Telegram. Aquí puedes darle más capacidades ' +
      '(imágenes, video), conectar herramientas externas, y sumar más canales. Todo es opcional.</p>' +
      SETUP_ORDER.map(function (fn) { return fn(); }).join("") +
      '<p class="muted small" style="margin-top:16px">Nada de esto es definitivo, y no hace ' +
      'falta dejarlo listo ahora: el botón de abajo te lleva a <b>tus agentes</b>, donde ' +
      'tienes todo esto otra vez, ordenado por agente, cuando lo necesites.</p>';
  }

  // Every section of the post-setup page, in the order the wizard shows them. The console
  // picks subsets of this same list, so a section only ever exists in one place.
  var SETUP_ORDER = [secPolicy, secBrowser, secHistory, secImages, secIntercom, secMcp, secWhatsApp, secGoogle, secSlack, secWebhook, secSmtp, secVault, secRoutines, secProposals];

  // Conversation lifetime. First, and open by default, because it is the single
  // biggest driver of what the agent costs to run — and Hermes' own default is the
  // expensive one: never restart, summarise at half a million tokens.
  // ── messages sent in a row ────────────────────────────────────────────────
  // People write in bursts. Without this the first of three messages starts a task on its
  // own, the second arrives mid-task and kills it, and Telegram says "⚡ Interrupting
  // current task" in English. Two halves, both set from here: a quiet window before the
  // agent starts (the Olivaw plugin), and "join, don't interrupt" while it works (Hermes'
  // steer mode). See wizard/olivaw_plugin.py.
  function secGrouping() {
    return '<details open style="margin-top:14px"><summary>💬 Mensajes seguidos</summary>' +
      '<p class="small muted">Cuando le escribes varios mensajes seguidos, <b>espera a que ' +
      'termines</b> y los toma como uno solo. Si ya está trabajando, lo que le mandas ' +
      '<b>se suma a la tarea en curso</b>: no la interrumpe ni te contesta «Interrupting ' +
      'current task».</p>' +
      '<div id="grpBox"><span class="muted small">Comprobando…</span></div></details>';
  }

  function grpPaint(st) {
    var box = el("grpBox");
    if (!box) return;
    var on = !!st.grouping, secs = st.group_seconds || 12;
    box.innerHTML =
      '<label class="row" style="gap:8px;align-items:center;margin:4px 0 10px">' +
      '<input type="checkbox" id="grpOn"' + (on ? " checked" : "") + '> ' +
      '<span>Juntar los mensajes que le mando seguidos</span></label>' +
      '<label class="field"><span class="lab">Segundos de espera después de tu último ' +
      'mensaje <span class="hint">3–60</span></span>' +
      '<input type="number" id="grpSecs" min="3" max="60" step="1" value="' + esc(secs) + '"' +
      (on ? "" : " disabled") + '></label>' +
      '<div class="small muted" style="margin:2px 0 10px">La espera aplica en Telegram. ' +
      'Lo de no interrumpir aplica en todos sus canales.</div>' +
      ((st.hermes_pending || []).length ? '<div class="callout small" style="margin-bottom:10px">' +
        'Guardado; se activa en cuanto el agente esté libre.</div>' : '') +
      '<div class="row"><button class="btn btn-primary btn-sm" id="grpSave">Guardar</button>' +
      '<span class="pill" id="grpPill" style="display:none"></span></div>';
    var cb = el("grpOn"), n = el("grpSecs");
    if (cb && n) cb.onchange = function () { n.disabled = !cb.checked; };
    var save = el("grpSave"), pill = el("grpPill");
    if (save) save.onclick = function () {
      var secsNow = cb && cb.checked ? (parseInt(n.value, 10) || 12) : 0;
      pill.style.display = "inline-flex";
      runTest(save, pill, function () {
        return api("grouping/set", { profile: targetProfile(), seconds: secsNow });
      }, "Guardando…").then(function () { loadGrouping(); });
    };
  }

  // ── when the brain's plan runs out ──────────────────────────────────────────
  // The agent says so in the chat, with the time it resets, and comes back to the task by
  // itself at that time. This card is the same promise seen from here: the switch, and each
  // continuation it has made - cancellable, like writing "no continúes" in the chat.
  function secLimits() {
    return '<details open style="margin-top:14px"><summary>⏸️ Si se le acaba el límite de uso</summary>' +
      '<p class="small muted">Cuando llega al límite de su plan (el de 5 horas o el semanal), ' +
      'te lo dice en el chat con la hora a la que se reinicia, y <b>a esa hora retoma sola la ' +
      'tarea</b> donde la dejó. No tienes que volver a escribirle. Si no quieres que siga, ' +
      'escríbele «no continúes» o cancélala aquí.</p>' +
      '<div id="limBox"><span class="muted small">Comprobando…</span></div></details>';
  }

  function limPaint(st) {
    var box = el("limBox");
    if (!box) return;
    var pend = st.pending || [];
    var rows = pend.map(function (r) {
      return '<li><span class="ck">' + esc(r.chat || r.platform || "Conversación") +
        ' <span class="muted">(' + esc(r.platform || "") + ')</span></span>' +
        '<span class="cv">retoma ' + esc(r.when || "") +
        (r.attempts > 1 ? ' · intento ' + esc(r.attempts) : '') +
        ' <button class="btn btn-soft btn-xs" data-limcancel="' + esc(r.session_key) +
        '">Cancelar</button></span></li>';
    }).join("");
    box.innerHTML =
      (st.paused ? '<div class="callout warn small" style="margin-bottom:10px"><b>Ahora ' +
        'mismo está en pausa.</b> Llegó a su límite de uso; se reinicia ' + esc(st.paused.when) +
        '.</div>' : '') +
      '<label class="row" style="gap:8px;align-items:center;margin:4px 0 10px">' +
      '<input type="checkbox" id="limAuto"' + (st.auto_continue ? " checked" : "") + '> ' +
      '<span>Retomar sola la tarea cuando se reinicie el límite</span></label>' +
      (pend.length ? '<div class="small" style="margin:6px 0"><b>Tareas que va a retomar</b></div>' +
        '<ul class="cfacts">' + rows + '</ul>'
        : '<div class="small muted">No tiene ninguna tarea pendiente de retomar.</div>') +
      '<span class="pill" id="limPill" style="display:none;margin-top:8px"></span>';
    var cb = el("limAuto"), pill = el("limPill");
    if (cb) cb.onchange = function () {
      pill.style.display = "inline-flex";
      runTest(null, pill, function () {
        return api("limits/set", { profile: targetProfile(), auto_continue: cb.checked });
      }, "Guardando…");
    };
    Array.prototype.forEach.call(box.querySelectorAll("[data-limcancel]"), function (b) {
      b.onclick = function () {
        b.disabled = true;
        api("limits/cancel", { profile: targetProfile(),
                               session_key: b.getAttribute("data-limcancel") })
          .then(function () { loadLimits(); });
      };
    });
  }

  function loadLimits() {
    if (!el("limBox")) return;
    api("limits/get", { profile: targetProfile() }).then(function (st) {
      if (st && st.ok) limPaint(st);
      else el("limBox").innerHTML = '<span class="muted small">No pude leer este ajuste.</span>';
    }).catch(function () {});
  }

  // ── Telegram groups ─────────────────────────────────────────────────────────
  // Read everything, answer when tagged. The agent's own plugin does the work and re-reads
  // groups.json by itself (wizard/tg_groups.py); this page only edits that file.
  var TGG_MODES = { full: "Permiso completo", chat: "Solo conversación", block: "Bloqueado" };

  function secTgGroups() {
    return '<div id="tggBox"><span class="muted small">Comprobando…</span></div>';
  }

  function tggModeSelect(attr, id, mode) {
    return '<select class="btn-xs" ' + attr + '="' + esc(id) + '">' +
      Object.keys(TGG_MODES).map(function (k) {
        return '<option value="' + k + '"' + (k === mode ? " selected" : "") + '>' +
          TGG_MODES[k] + '</option>';
      }).join("") + '</select>';
  }

  function tggPaint(st) {
    var box = el("tggBox");
    if (!box) return;
    if (!st.has_bot) {
      box.innerHTML = '<div class="callout small">Este agente todavía no tiene un bot de ' +
        'Telegram. Conéctalo primero y luego vuelve aquí.</div>';
      return;
    }
    var on = !!st.enabled;
    var groups = st.groups || [], users = st.users || [];
    var gRows = groups.map(function (g) {
      return '<li><span class="ck">' + esc(g.title) +
        (g.approved ? '' : ' <span class="chip">' + (g.new ? 'nuevo' : 'sin aprobar') + '</span>') +
        '</span><span class="cv">' +
        (g.approved
          ? tggModeSelect("data-tggmode", g.id, g.mode) +
            ' <button class="btn btn-soft btn-xs" data-tggforget="' + esc(g.id) + '">Quitar</button>'
          : '<button class="btn btn-primary btn-xs" data-tggapprove="' + esc(g.id) +
            '" data-title="' + esc(g.title) + '">Aprobar</button>') +
        '</span></li>';
    }).join("");
    var uRows = users.map(function (u) {
      return '<li><span class="ck">' + esc(u.name) + '</span><span class="cv">' +
        tggModeSelect("data-tgguser", u.id, u.mode) + '</span></li>';
    }).join("");
    box.innerHTML =
      '<label class="row" style="gap:8px;align-items:center;margin:4px 0 10px">' +
      '<input type="checkbox" id="tggOn"' + (on ? " checked" : "") + '> ' +
      '<span>Usar este agente en grupos de Telegram</span></label>' +
      (on && st.reads_all === false ? '<div class="callout warn small" style="margin-bottom:10px">' +
        '<b>Telegram todavía no le deja leer el grupo.</b> Hoy solo ve los mensajes donde lo ' +
        'etiquetan. Para que lea todo: en Telegram abre <b>@BotFather</b> → /mybots → ' +
        (st.bot ? '<b>@' + esc(st.bot) + '</b>' : 'este bot') + ' → Bot Settings → ' +
        '<b>Group Privacy → Turn off</b>. Después <b>sácalo y vuelve a agregarlo</b> a cada ' +
        'grupo. (Otra forma: hazlo administrador del grupo.)</div>' : '') +
      (on ? '<p class="small muted">Para empezar, agrégalo al grupo y <b>etiquétalo tú una ' +
        'vez</b> (escribe @' + esc(st.bot || "el_bot") + ' hola): así queda aprobado ese ' +
        'grupo. Los grupos donde lo agregó otra persona esperan a que los apruebes aquí.</p>' +
        '<div class="callout small" style="margin-bottom:10px">En un grupo aprobado, <b>cualquiera ' +
        'que lo etiquete puede pedirle lo mismo que tú</b> (archivos, navegador, tu ' +
        'computadora). La primera vez que alguien lo haga te aviso por Telegram para que ' +
        'decidas si lo limitas. <b>Solo conversación</b> = contesta pero no usa ninguna ' +
        'herramienta.</div>' +
        '<div class="small" style="margin:6px 0"><b>Grupos</b></div>' +
        (groups.length ? '<ul class="cfacts">' + gRows + '</ul>'
          : '<div class="small muted">Todavía no está en ningún grupo.</div>') +
        (users.length ? '<div class="small" style="margin:12px 0 6px"><b>Personas que le ' +
          'han pedido algo</b> <span class="muted">(aplica en todos sus grupos)</span></div>' +
          '<ul class="cfacts">' + uRows + '</ul>' : '')
        : '') +
      '<span class="pill" id="tggPill" style="display:none;margin-top:8px"></span>';
    var pill = el("tggPill");
    function send(payload) {
      payload.profile = targetProfile();
      pill.style.display = "inline-flex";
      return runTest(null, pill, function () { return api("tggroups/set", payload); },
        "Guardando…").then(function () { loadTgGroups(); });
    }
    var cb = el("tggOn");
    if (cb) cb.onchange = function () { send({ enabled: cb.checked }); };
    Array.prototype.forEach.call(box.querySelectorAll("[data-tggapprove]"), function (b) {
      b.onclick = function () {
        b.disabled = true;
        send({ chat: b.getAttribute("data-tggapprove"), approved: true,
               title: b.getAttribute("data-title") });
      };
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-tggforget]"), function (b) {
      b.onclick = function () {
        b.disabled = true;
        send({ chat: b.getAttribute("data-tggforget"), forget: true });
      };
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-tggmode]"), function (s) {
      s.onchange = function () { send({ chat: s.getAttribute("data-tggmode"), mode: s.value }); };
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-tgguser]"), function (s) {
      s.onchange = function () { send({ user: s.getAttribute("data-tgguser"), mode: s.value }); };
    });
  }

  function loadTgGroups() {
    if (!el("tggBox")) return;
    api("tggroups/get", { profile: targetProfile() }).then(function (st) {
      if (st && st.ok) tggPaint(st);
      else el("tggBox").innerHTML = '<span class="muted small">No pude leer este ajuste.</span>';
    }).catch(function () {});
  }

  function eTgGroups() { loadTgGroups(); }

  function loadGrouping() {
    if (!el("grpBox")) return;
    api("grouping/get", { profile: targetProfile() }).then(function (st) {
      if (st && st.ok) grpPaint(st);
      else el("grpBox").innerHTML = '<span class="muted small">No pude leer este ajuste.</span>';
    }).catch(function () {});
  }

  function secPolicy() {
    return '' +
      '<details open><summary>⏱️ Duración de la conversación <span class="chip">gasto</span></summary>' +
      '<p class="small muted">Cada mensaje que le mandas arrastra <b>toda la conversación anterior</b>. ' +
      'Si nunca empieza de cero, cada respuesta cuesta más que la anterior y te quedas sin saldo en ' +
      'días. Aquí decides cada cuánto <b>empieza una conversación nueva</b> y cuándo <b>resume</b> ' +
      'lo hablado para seguir sin cargarlo todo.</p>' +
      '<div id="polWarn"></div>' +
      '<div id="polPresets"></div>' +
      '<div class="callout small" id="polSummary" style="margin-top:10px"></div>' +
      '<details style="margin-top:10px"><summary>Ajustes finos</summary>' +
      '<label class="field" style="margin-top:8px"><span class="lab">Cuándo empieza de cero</span>' +
      '<select id="polMode">' +
      '<option value="both">Por inactividad y cada madrugada</option>' +
      '<option value="idle">Sólo por inactividad</option>' +
      '<option value="daily">Sólo cada madrugada</option>' +
      '<option value="none">Nunca (sólo resume)</option></select></label>' +
      '<label class="field"><span class="lab">Minutos sin hablar antes de empezar de cero ' +
      '<span class="hint">150 = 2½ h</span></span>' +
      '<input type="number" id="polIdle" min="15" max="10080" step="15"></label>' +
      '<label class="field"><span class="lab">Hora del reinicio diario <span class="hint">0–23</span></span>' +
      '<input type="number" id="polHour" min="0" max="23" step="1"></label>' +
      '<label class="field"><span class="lab">Resumir al llegar al … % de su memoria ' +
      '<span class="hint">más bajo = más barato</span></span>' +
      '<input type="number" id="polPct" min="3" max="90" step="1"></label>' +
      '</details>' +
      '<div class="row" style="margin-top:10px">' +
      '<button class="btn btn-primary btn-sm" id="polSave">Guardar duración</button></div>' +
      chLine("polPill") + '</details>';
  }

  // Which browser the agent drives. It ALWAYS has browser tools; this only decides
  // whether they move an invisible Chromium or a window the owner can watch.
  function secBrowser() {
    return '' +
      '<details><summary>🌐 Navegador</summary>' +
      '<p class="small muted">Tu agente ya sabe navegar por internet — abrir páginas, leer, ' +
      'hacer clic, llenar formularios. Aquí eliges <b>en qué navegador</b>.</p>' +
      '<div id="brwBox" class="small muted">Comprobando…</div>' +
      '<div class="row" style="margin-top:10px">' +
      '<button class="btn btn-primary btn-sm" id="brwOn">Usar un navegador real</button>' +
      '<button class="btn btn-soft btn-sm" id="brwOff">Volver al invisible</button></div>' +
      '<p class="small muted" style="margin-top:8px">El navegador real se abre <b>sin tus ' +
      'sesiones</b>, y no es un capricho nuestro: desde Chrome 136, el modo que permite ' +
      'controlarlo <b>sólo funciona con un perfil aparte</b>, y ese perfil usa otra clave de ' +
      'cifrado a propósito — por eso copiar tu perfil tampoco traería tus sesiones. Entra ' +
      'una vez a lo que necesite y queda guardado ahí para siempre.</p>' +
      '<p class="small muted"><b>Cada agente abre su propia ventana.</b> Antes compartían ' +
      'una y se pisaban: si dos navegaban a la vez, el segundo le cambiaba la página al ' +
      'primero. Ahora cada uno tiene la suya, con sus pestañas y sus sesiones — así que la ' +
      'sesión que inicies aquí vale para <b>este</b> agente, no para los demás. La primera ' +
      'pestaña de cada ventana te dice de quién es.</p>' +
      chLine("brwPill") +

      '<div class="hr"></div><b class="small">¿Y usar tu Chrome de siempre, ya con sesión?</b>' +
      '<p class="small muted">Sí se puede, por otra vía: tu agente le <b>encarga</b> la tarea ' +
      'a Claude Code, que sí está conectado a tu navegador de siempre, y se queda con la ' +
      'respuesta. No hay que iniciar sesión en nada.</p>' +
      '<div id="brwDeleg" class="small muted">Comprobando…</div>' +
      '<div class="row" style="margin-top:8px">' +
      '<button class="btn btn-soft btn-sm" id="brwDelegTest">Probar de verdad ' +
      '<span class="muted">(tarda ~1 min)</span></button></div>' +
      chLine("brwDelegPill") + '</details>';
  }

  // Conversation memory / history (resume past conversations)
  function secHistory() {
    return '' +
      '<details open><summary>🧠 Memoria de conversaciones (recordar y retomar)</summary>' +
      '<p class="small muted">Deja que tu agente <b>recuerde y retome</b> conversaciones pasadas: ' +
      'busca en su historial, continúa un hilo anterior o empieza uno nuevo cuando aplica. ' +
      'En Telegram esto requiere activar «Session Search» (por defecto solo está en la CLI).</p>' +
      '<div class="row"><button class="btn btn-soft btn-sm" id="histStatus">Ver estado</button>' +
      '<button class="btn btn-primary btn-sm" id="histEnable">Activar memoria</button>' +
      '<button class="btn btn-soft btn-sm" id="histList">Ver conversaciones recientes</button></div>' +
      '<div id="histBox" style="margin-top:8px"></div>' +
      chLine("histPill") + '</details>';
  }

  // Capabilities: image / video generation
  function secImages() {
    return '' +
      '<details><summary>🎨 Generación de imágenes y video</summary>' +
      '<p class="small muted">Activa la generación en Hermes (se abre una ventana para elegir ' +
      'proveedor y su clave). Opciones gratis o con tu cuenta de Google:</p>' +
      (META.image_options || []).map(function (o) {
        return '<div class="row" style="gap:8px;align-items:flex-start;margin-bottom:6px">' +
          '<span>' + (o.free ? '🆓' : '💳') + '</span><div class="grow"><b class="small">' +
          esc(o.label) + '</b><div class="muted small">' + esc(o.note) +
          (o.link ? ' <a href="' + esc(o.link) + '" target="_blank" rel="noopener noreferrer">abrir</a>' : '') +
          '</div></div></div>';
      }).join("") +
      '<div id="imgRoutes" style="margin-top:10px"></div>' +
      '<div class="row" style="margin-top:8px"><button class="btn btn-soft btn-sm" id="capImg">Configurar imágenes en Hermes</button></div>' +
      chLine("capPill") + '</details>';
  }

  // Agents talking to agents. Off is a real answer, so both buttons are here.
  // ── the team map: who may talk to whom ──────────────────────────────────────
  // Server-owned, and more strictly than anything else on this screen. These links are
  // what teams.py enforces inside the gate, so a copy cached in this page would be a
  // picture of permissions the gate had already stopped agreeing with - the one kind of
  // stale a page like this must never be. Every edit answers with the WHOLE state and
  // repaints from it, so what is drawn is always what is enforced.
  var TEAM = { st: null, edit: null, adding: false, card: "", note: "",
               linkFrom: "", drag: null, prop: null, _tap: 0 };

  function tmShort(s, n) {
    s = String(s || "");
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
  }
  function tmPad(n) { return (n < 10 ? "0" : "") + n; }
  function tmHours(h) { return tmPad(h.from) + ":00–" + tmPad(h.to) + ":00"; }
  function tmArrow(ln) { return ln.both ? "⇄" : "→"; }

  // The picture. Agents on a ring, links between them, arrows showing direction.
  // Deliberately drawn by hand instead of pulling in a graph library: this page ships
  // offline inside the kit, and a layout engine would be a dependency and a stylesheet
  // for a diagram that never has more than a handful of nodes.
  // Teammates next to each other on the ring. Without this the hull behind a team is a
  // star across the middle of the diagram instead of an arc around one side of it, which
  // is worse than drawing nothing.
  function tmOrder(st) {
    var ags = st.agents || [];
    var by = {}, out = [], seen = {};
    ags.forEach(function (a) { by[a.slug] = a; });
    (st.teams || []).forEach(function (g) {
      (g.members || []).forEach(function (s) {
        if (by[s] && !seen[s]) { seen[s] = 1; out.push(by[s]); }
      });
    });
    // Everyone else, in roster order. An agent in no team is not left out of the picture
    // - that is the whole bug: it would be the one agent you could never connect.
    ags.forEach(function (a) { if (!seen[a.slug]) out.push(a); });
    return out;
  }

  function teamSvg(st) {
    var ags = tmOrder(st);
    if (ags.length < 2) return "";
    var W = 620, H = 330, cx = W / 2, cy = H / 2, NW = 152, NH = 48;
    var at = {}, order = [];
    ags.forEach(function (a, i) {
      var x, y;
      if (ags.length === 2) { x = i ? W - 100 : 100; y = cy; }
      else {
        var ang = -Math.PI / 2 + i * 2 * Math.PI / ags.length;
        x = cx + Math.cos(ang) * (cx - NW / 2 - 10);
        y = cy + Math.sin(ang) * (cy - NH / 2 - 18);
      }
      at[a.slug] = { a: a, x: x, y: y };
      order.push(a.slug);
    });
    // Where a line should stop so the arrowhead lands on the box edge instead of
    // disappearing underneath it.
    function edge(p, dx, dy) {
      var hw = NW / 2 + 6, hh = NH / 2 + 6;
      var tx = dx ? hw / Math.abs(dx) : 1e9, ty = dy ? hh / Math.abs(dy) : 1e9;
      var t = Math.min(tx, ty);
      return [p.x + dx * t, p.y + dy * t];
    }
    // Six agents and seventeen links is a real team, and every link drawing its sentence
    // turns the middle of the diagram into overlapping grey text. Past that point the
    // sentences live in the list below and in each link's tooltip; the one being edited
    // keeps its label, so clicking a line still tells you which one you picked.
    var dense = (st.links || []).length > 6;
    var wires = (st.links || []).map(function (ln, i) {
      var A = at[ln.from], B = at[ln.to];
      if (!A || !B) return "";              // a link to an agent that is gone
      var dx = B.x - A.x, dy = B.y - A.y;
      var p1 = edge(A, dx, dy), p2 = edge(B, -dx, -dy);
      var mx = (p1[0] + p2[0]) / 2, my = (p1[1] + p2[1]) / 2;
      var cls = "tmlk" + (ln.enabled ? "" : " off") + (TEAM.edit === i ? " sel" : "") +
                (ln.implied ? " implied" : "");
      // Both lanes in the tooltip, named by reader. On a dense map this is where the
      // sentences are, so it has to carry the pair and not a single ambiguous line.
      var tip = ln.from_name + "  " + tmArrow(ln) + "  " + ln.to_name +
        (ln.why ? "\n" + ln.from_name + " → " + ln.to_name + ": " + ln.why : "") +
        (ln.both && ln.why_back
          ? "\n" + ln.to_name + " → " + ln.from_name + ": " + ln.why_back : "") +
        (ln.enabled ? "" : "\n(en pausa)") +
        (ln.hours ? "\n" + tmHours(ln.hours) : "");
      var xy = ' x1="' + p1[0].toFixed(1) + '" y1="' + p1[1].toFixed(1) +
               '" x2="' + p2[0].toFixed(1) + '" y2="' + p2[1].toFixed(1) + '"';
      // An implied link is not a row anyone can edit, so it gets no index, no tab stop and
      // no button role - clicking it would open the editor for whatever link happened to
      // sit at that position in a list it is not part of.
      return '<g class="' + cls + '"' +
        (ln.implied ? "" : ' data-lk="' + i + '" tabindex="0" role="button"') + ">" +
        '<title>' + esc(tip) + '</title>' +
        // A 1px line is a 1px click target. This fat invisible one is what you actually hit.
        '<line class="tmhit"' + xy + '/>' +
        '<line class="tmwire"' + xy + ' marker-end="url(#tmEnd)"' +
          (ln.both ? ' marker-start="url(#tmStart)"' : '') + '/>' +
        (ln.why && (!dense || TEAM.edit === i)
          ? '<text class="tmwhy" x="' + mx.toFixed(1) + '" y="' +
            (my - 7).toFixed(1) + '">' + esc(tmShort(ln.why, 22)) + '</text>' : '') +
        '</g>';
    }).join("");
    // Which team's colour each box wears. The band alone is not enough: a team of ONE is
    // a dot at the node's own centre, and the box sits on top of it - so the commonest
    // shape of team (a product with a single agent on it) showed no colour anywhere.
    var tint = {};
    (st.teams || []).forEach(function (g, gi) {
      (g.members || []).forEach(function (s) { tint[s] = gi % 6; });
    });
    var boxes = order.map(function (slug) {
      var p = at[slug], a = p.a;
      var cls = "tmnd" + (tint[slug] === undefined ? "" : " tc" + tint[slug]) +
                (TEAM.card === a.slug ? " sel" : "") +
                (TEAM.linkFrom === a.slug ? " arm" : "") +
                (a.isolated ? " lone" : "") +
                (a.reachable === false ? " dim" : "");
      return '<g class="' + cls + '" data-ag="' + esc(a.slug) + '" tabindex="0" ' +
        'role="button"><title>' + esc(a.name + " — " +
          (a.role || "sin ficha") +
          (a.team_name ? " — equipo " + a.team_name : "") +
          (a.isolated ? " (sin conexiones)" : "") +
          (a.reachable === false ? " (no se le puede llamar desde aquí)" : "")) +
        '</title>' +
        '<rect x="' + (p.x - NW / 2) + '" y="' + (p.y - NH / 2) + '" width="' + NW +
          '" height="' + NH + '" rx="12"/>' +
        '<text class="tmnm" x="' + p.x + '" y="' + (p.y - 4) + '">' +
          esc(tmShort(a.name, 18)) + '</text>' +
        '<text class="tmrl" x="' + p.x + '" y="' + (p.y + 13) + '">' +
          esc(a.role ? tmShort(a.role, 26) : "sin ficha") + '</text></g>';
    }).join("");
    // One soft band per team, drawn UNDER everything: a fat round-capped polyline through
    // its members' centres. Cheap, and with the ring ordered by team it reads as a hull
    // around that side of the diagram. A team of one is a zero-length segment, which a
    // round cap renders as a dot - so a lone agent still shows which team it is in.
    var hulls = (st.teams || []).map(function (g, gi) {
      var pts = (g.members || []).map(function (s) { return at[s]; })
        .filter(function (p) { return p; });
      if (!pts.length) return "";
      var d = pts.map(function (p, i) {
        return (i ? "L" : "M") + p.x.toFixed(1) + " " + p.y.toFixed(1);
      }).join(" ");
      if (pts.length === 1) d += " L" + pts[0].x.toFixed(1) + " " + pts[0].y.toFixed(1);
      return '<path class="tmteam c' + (gi % 6) + '" d="' + d + '">' +
        '<title>' + esc(g.name) + '</title></path>';
    }).join("");
    // Two markers rather than one with orient="auto-start-reverse": the reversed form is
    // newer, and a wrong-way arrowhead on a two-way link is a lie about who may call whom.
    return '<svg class="teamsvg" viewBox="0 0 ' + W + ' ' + H + '" role="img" ' +
      'aria-label="Mapa del equipo: quién puede hablar con quién"><defs>' +
      '<marker id="tmEnd" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" ' +
        'markerHeight="6.5" orient="auto"><path d="M0,0 L10,5 L0,10 z"/></marker>' +
      '<marker id="tmStart" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="6.5" ' +
        'markerHeight="6.5" orient="auto"><path d="M10,0 L0,5 L10,10 z"/></marker>' +
      '</defs>' + hulls + wires + boxes + '</svg>';
  }

  // ── the teams panel ───────────────────────────────────────────────────────
  // Everything here only ever edits member lists and names. It cannot write a link, and
  // it cannot remove one: grouping and permission are two different decisions, and a page
  // that quietly made one while the owner was making the other is the failure this whole
  // screen is built to avoid.
  function tmTeamOpts(teams, cur) {
    return '<option value=""' + (cur ? "" : " selected") + '>Sin equipo</option>' +
      (teams || []).map(function (g) {
        return '<option value="' + esc(g.id) + '"' + (g.id === cur ? " selected" : "") +
          ">" + esc(g.name) + "</option>";
      }).join("");
  }

  function tmMemberChips(list, by, teams) {
    if (!list.length) {
      return '<span class="muted small">— nadie todavía —</span>';
    }
    return list.map(function (s) {
      var a = by[s];
      if (!a) return "";
      return '<span class="tmchip"><b>' + esc(a.name) + "</b>" +
        '<select class="tmAsg" data-s="' + esc(a.slug) + '" ' +
        'title="Mover a otro equipo">' + tmTeamOpts(teams, a.team || "") +
        "</select></span>";
    }).join("");
  }

  function tmGroupsHtml(t) {
    var ags = t.agents || [];
    if (ags.length < 2) {
      return '<span class="muted small">Con un solo agente todavía no hay nada que ' +
        "agrupar. En cuanto crees otro, aquí puedes repartirlos.</span>";
    }
    var teams = t.teams || [];
    var by = {};
    ags.forEach(function (a) { by[a.slug] = a; });
    var loose = (t.unassigned || []).filter(function (s) { return by[s]; });

    var rows = teams.map(function (g, gi) {
      return '<div class="tmgrp"><div class="row" style="align-items:center;gap:8px">' +
        '<span class="tmdot c' + (gi % 6) + '"></span>' +
        // A mark for the team, which the phone shows beside every agent in it. One
        // emoji wide: it has to be legible at twelve pixels in a list, and anything
        // longer stops being a mark and becomes a second name.
        '<input type="text" class="tmGIcon" data-g="' + esc(g.id) + '" maxlength="8" ' +
        'value="' + esc(g.icon || "") + '" title="Un emoji para el equipo" ' +
        'placeholder="🙂" aria-label="S\u00edmbolo del equipo" ' +
        'style="width:3.2em;text-align:center">' +
        '<input type="text" class="tmGName" data-g="' + esc(g.id) + '" maxlength="40" ' +
        'value="' + esc(g.name) + '" aria-label="Nombre del equipo">' +
        '<span class="muted small">' + g.count +
        (g.count === 1 ? " agente" : " agentes") + "</span>" +
        '<button class="btn btn-ghost btn-sm tmGDel" data-g="' + esc(g.id) +
        '">Quitar</button></div>' +
        '<div class="tmchips">' + tmMemberChips(g.members, by, teams) + "</div></div>";
    }).join("");

    // The bucket that keeps the map drawable. It is NOT an error state and is not styled
    // as one: an agent that belongs nowhere is a perfectly ordinary agent, it is just not
    // filed yet - and on a machine that had agents before it had teams, that is all of
    // them.
    var looseRow = loose.length
      ? '<div class="tmgrp loose"><div class="row" style="align-items:center;gap:8px">' +
        '<span class="tmdot off"></span><b>Sin equipo</b> ' +
        '<span class="muted small">' + loose.length +
        (loose.length === 1 ? " agente" : " agentes") + "</span></div>" +
        '<div class="tmchips">' + tmMemberChips(loose, by, teams) + "</div></div>"
      : "";

    var empty = !teams.length
      ? '<p class="muted small" style="margin:0 0 10px">Todavía no hay equipos: tus ' +
        ags.length + ' agentes están juntos en <b>Sin equipo</b>. Se ven y se conectan ' +
        'igual que siempre — crear uno sólo sirve para ordenarlos en el mapa.</p>'
      : "";

    return empty + rows + looseRow +
      '<div class="row" style="margin-top:12px;gap:8px;align-items:center">' +
      '<input type="text" id="tmGNew" maxlength="40" placeholder="Ej: iGalenus" ' +
      'style="max-width:260px">' +
      '<button class="btn btn-soft btn-sm" id="tmGAdd">+ Crear equipo</button></div>';
  }

  // The legend under the picture: which colour is which team. Put here rather than as a
  // label on each node because a 48px box already carries a name and a role, and a third
  // line turns the diagram into a wall of six-point text.
  // ── how much work has been done ──────────────────────────────────────────────
  //
  // ── the owner's keys ──────────────────────────────────────────
  //
  // This panel is the ONLY place a password is typed, and it is served from
  // 127.0.0.1 on the machine that will use it. The value goes straight into the
  // system's keychain; nothing sends it anywhere, and nothing can read it back - not
  // this page, not the agent, not the phone. What comes back here afterwards is the
  // row describing it: the site, the account, what it stores, when it was last used.
  var KEYS = { st: null, busy: false, open: "" };

  function keysRow(c) {
    var bits = [];
    if (c.username) bits.push("cuenta " + esc(c.username));
    else if (c.secret_username) bits.push("cuenta guardada");
    if (c.url) bits.push(esc(c.url.replace(/^https?:\/\//, "").replace(/\/$/, "")));
    bits.push("guarda " + esc((c.fields || []).join(", ")));
    if (c.last_used) bits.push("usada " + whenAgo(c.last_used));
    else bits.push("sin usar todavía");
    return '<div class="userow"><div class="row" style="align-items:center;gap:8px">' +
      "<b>" + esc(c.label || c.platform) + "</b>" +
      '<span class="pill">' + esc(c.platform) + "</span>" +
      (c.confirm ? '<span class="pill">pide permiso</span>' : "") +
      '<span style="flex:1"></span>' +
      // The other half of "ask me first". Without a button the switch only ever said
      // no: the agent was told to ask, and there was nothing to press when it did.
      (c.confirm
        ? (c.allowed_until * 1000 > Date.now()
            ? '<span class="pill">permitida ahora</span>'
            : '<button class="btn btn-soft btn-sm keyAllow" data-p="' +
              esc(c.platform) + '">Permitir una vez</button>')
        : "") +
      '<button class="btn btn-ghost btn-sm keyEdit" data-p="' + esc(c.platform) +
      '">Cambiar</button>' +
      '<button class="btn btn-ghost btn-sm keyDel" data-p="' + esc(c.platform) +
      '">Borrar</button></div>' +
      '<p class="muted small" style="margin:6px 0 0">' + bits.join(" · ") + "</p></div>";
  }

  function whenAgo(secs) {
    var mins = Math.max(0, Math.round((Date.now() / 1000 - secs) / 60));
    if (mins < 60) return "hace " + mins + " min";
    if (mins < 1440) return "hace " + Math.round(mins / 60) + " h";
    return "hace " + Math.round(mins / 1440) + " d";
  }

  function keysForm(c) {
    c = c || {};
    var known = !!c.platform;
    return '<div class="card pad" id="keyForm">' +
      "<b class=\"small\">" + (known ? "Cambiar la llave de " + esc(c.platform)
                                     : "Añadir una llave") + "</b>" +
      '<label class="field"><span class="lab">¿De qué sitio es? ' +
      '<span class="hint">una palabra: google, github, banco</span></span>' +
      '<input type="text" id="kPlat" value="' + esc(c.platform || "") + '"' +
      (known ? " readonly" : "") + ' placeholder="google"></label>' +
      '<label class="field"><span class="lab">Cómo la llamas ' +
      '<span class="hint">para reconocerla en esta lista</span></span>' +
      '<input type="text" id="kLabel" value="' + esc(c.label || "") +
      '" placeholder="Google de Heraldo"></label>' +
      '<label class="field"><span class="lab">Página de acceso ' +
      '<span class="hint">la llave sólo se escribe en este sitio y en sus ' +
      'subdominios — es lo que impide que una página falsa se la lleve</span></span>' +
      '<input type="text" id="kUrl" value="' + esc(c.url || "") +
      '" placeholder="https://accounts.google.com/"></label>' +
      '<label class="field"><span class="lab">Usuario o correo</span>' +
      '<input type="text" id="kUser" value="' + esc(c.username || "") +
      '" placeholder="heraldo@igalenus.com" autocomplete="off"></label>' +
      '<label class="field"><span class="lab">Contraseña ' +
      '<span class="hint">' + (known ? "déjala vacía si no la cambias" :
                                       "se guarda en el llavero del sistema") +
      '</span></span>' +
      '<input type="password" id="kPass" autocomplete="new-password"></label>' +
      '<label class="field"><span class="lab">Código de 2 pasos ' +
      '<span class="hint">opcional: la clave larga que da el sitio al activar la ' +
      'verificación en dos pasos, para que pueda generar los 6 dígitos</span></span>' +
      '<input type="password" id="kTotp" autocomplete="off"></label>' +
      '<label class="row" style="gap:8px;align-items:center">' +
      '<input type="checkbox" id="kConfirm"' + (c.confirm ? " checked" : "") + ">" +
      '<span class="small">Pedirme permiso cada vez que la use ' +
      '<span class="hint">te lo pedir\u00e1 por su canal, y t\u00fa lo das aqu\u00ed con ' +
      '\u00abPermitir una vez\u00bb</span></span></label>' +
      '<div class="row" style="margin-top:10px">' +
      '<button class="btn btn-primary btn-sm" id="kSave">Guardar</button>' +
      '<button class="btn btn-ghost btn-sm" id="kCancel">Cancelar</button>' +
      '<span class="pill" id="kPill" style="display:none"></span></div></div>';
  }

  function secCreds() {
    var st = KEYS.st;
    if (!st) return '<p class="muted">Mirando…</p>';
    // Three states, and the middle one used to be missing: a request that FAILED said
    // "this computer has nowhere to keep them", which is alarming, wrong, and exactly
    // what an owner sees while an update is restarting the thing she is talking to.
    if (st.ok === false) {
      return '<div class="card pad"><b>No pude preguntarle por las llaves.</b>' +
        '<p class="small muted">' + esc(st.detail || "") + "</p>" +
        '<div class="row"><button class="btn btn-soft btn-sm" id="kRetry">' +
        "Probar otra vez</button></div></div>";
    }
    // No keystore of its own - a Linux server, most often. A passphrase is the way
    // forward there, and the only one: the key is made from it, lives in memory, and
    // the disk never sees it. The cost is that a reboot closes the vault until
    // somebody types it, and that is said here rather than discovered later.
    if (!st.keeper) {
      return '<div class="card pad"><b>Este equipo no tiene llavero propio.</b>' +
        '<p class="small muted">Windows, Mac y un Linux de escritorio traen uno; este ' +
        'no. Puedes ponerle una <b>contraseña maestra</b>: la clave se hace con ella ' +
        'y vive sólo en memoria, nunca en el disco. Cada vez que se reinicie el ' +
        'equipo tendrás que escribirla otra vez para que los agentes puedan usar las ' +
        'llaves.</p>' +
        '<label class="field"><span class="lab">Contraseña maestra ' +
        '<span class="hint">al menos 8 caracteres, y no hay forma de recuperarla</span>' +
        '</span><input type="password" id="kPhrase" autocomplete="new-password">' +
        '</label>' +
        '<div class="row"><button class="btn btn-primary btn-sm" id="kPhraseSet">' +
        'Poner esta contraseña</button>' +
        '<span class="pill" id="kPhrasePill" style="display:none"></span></div></div>';
    }
    // There IS a passphrase, and nobody has typed it since this computer started.
    if (st.lock && st.lock.configured && !st.lock.unlocked) {
      return '<div class="card pad"><b>Las llaves están cerradas.</b>' +
        '<p class="small muted">Este equipo las guarda con una contraseña maestra, y ' +
        'la clave no está en el disco: hay que escribirla una vez después de cada ' +
        'reinicio. Mientras tanto los agentes no pueden entrar en ningún sitio.</p>' +
        '<label class="field"><span class="lab">Contraseña maestra</span>' +
        '<input type="password" id="kPhrase" autocomplete="current-password"></label>' +
        '<div class="row"><button class="btn btn-primary btn-sm" id="kUnlock">' +
        'Abrir las llaves</button>' +
        '<span class="pill" id="kPhrasePill" style="display:none"></span></div></div>';
    }
    var list = (st.credentials || []).map(keysRow).join("");
    var audit = (st.audit || []).map(function (a) {
      return '<div class="row small" style="gap:8px">' +
        '<span class="muted" style="min-width:132px">' + esc(a.when.replace("T", " ")) +
        "</span><span>" + esc(a.platform) + " · " + esc(a.what) + "</span>" +
        '<span class="muted" style="flex:1">' + esc(a.where || "") + "</span>" +
        (a.ok ? "" : '<span class="pill">no</span>') + "</div>";
    }).join("");
    return (list ? list : '<p class="muted">Todavía no le has dejado ninguna llave.</p>') +
      (KEYS.open ? keysForm(KEYS.open === "+" ? null : keyOf(KEYS.open))
                 : '<div class="row" style="margin-top:10px">' +
                   '<button class="btn btn-soft btn-sm" id="kNew">Añadir una llave' +
                   "</button></div>") +
      (st.lock && st.lock.unlocked
        ? '<div class="row" style="margin-top:12px">' +
          '<span class="small muted" style="flex:1">Abiertas con la contraseña ' +
          'maestra en esta sesión.</span>' +
          '<button class="btn btn-ghost btn-sm" id="kLock">Cerrarlas ahora</button>' +
          "</div>"
        : "") +
      '<p class="muted small" style="margin-top:14px">Se guardan en: ' +
      esc(st.keeper_label) + ". El agente puede escribirlas en su navegador, " +
      "como mucho " + esc(String(st.uses_per_hour)) + " veces por hora, y sólo en " +
      "el sitio de cada una. No puede leerlas ni enseñárselas a nadie.</p>" +
      (audit ? "<h3>Últimos usos</h3>" + audit : "");
  }

  function keyOf(platform) {
    var rows = ((KEYS.st || {}).credentials) || [];
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].platform === platform) return rows[i];
    }
    return null;
  }

  function loadKeys() {
    if (KEYS.busy) return;
    KEYS.busy = true;
    api("creds/list", { profile: targetProfile() }).then(function (st) {
      KEYS.st = st;
    }).catch(function (e) {
      KEYS.st = { ok: false, detail: String(e && e.message || e) };
    }).then(function () {
      KEYS.busy = false;
      if (S.sec === "llaves") render();
    });
  }

  function eCreds() {
    if (!KEYS.st && !KEYS.busy) loadKeys();
    if (el("kPhraseSet")) el("kPhraseSet").onclick = function () {
      var phrase = (el("kPhrase") || {}).value || "";
      runTest(el("kPhraseSet"), el("kPhrasePill"), function () {
        return api("creds/passphrase", { do: "set", new: phrase }).then(function (r) {
          if (el("kPhrase")) el("kPhrase").value = "";
          if (r.ok) { KEYS.st = null; render(); loadKeys(); }
          return r;
        });
      }, "Guardando\u2026");
    };
    if (el("kUnlock")) el("kUnlock").onclick = function () {
      var phrase = (el("kPhrase") || {}).value || "";
      runTest(el("kUnlock"), el("kPhrasePill"), function () {
        return api("creds/unlock", { passphrase: phrase }).then(function (r) {
          if (el("kPhrase")) el("kPhrase").value = "";
          if (r.ok) { KEYS.st = null; render(); loadKeys(); }
          return r;
        });
      }, "Abriendo\u2026");
    };
    if (el("kLock")) el("kLock").onclick = function () {
      api("creds/lock", {}).then(function () {
        KEYS.st = null;
        render();
        loadKeys();
      });
    };
    if (el("kRetry")) el("kRetry").onclick = function () {
      KEYS.st = null;
      render();
      loadKeys();
    };
    if (el("kNew")) el("kNew").onclick = function () { KEYS.open = "+"; render(); };
    if (el("kCancel")) el("kCancel").onclick = function () { KEYS.open = ""; render(); };
    Array.prototype.forEach.call(
      document.querySelectorAll("#panel .keyEdit"), function (b) {
        b.onclick = function () {
          KEYS.open = b.getAttribute("data-p");
          render();
        };
      });
    Array.prototype.forEach.call(
      document.querySelectorAll("#panel .keyAllow"), function (b) {
        b.onclick = function () {
          api("creds/allow", { profile: targetProfile(),
                               platform: b.getAttribute("data-p") })
            .then(function (r) {
              toast(r.ok ? "Permitida para los pr\u00f3ximos minutos, una vez."
                         : (r.detail || "No pude permitirla."));
              loadKeys();
            });
        };
      });
    Array.prototype.forEach.call(
      document.querySelectorAll("#panel .keyDel"), function (b) {
        b.onclick = function () {
          var plat = b.getAttribute("data-p");
          api("creds/forget", { profile: targetProfile(), platform: plat })
            .then(function (r) {
              if (r.credentials) KEYS.st.credentials = r.credentials;
              KEYS.open = "";
              toast(r.ok ? "Borrada." : (r.detail || "No pude borrarla."));
              loadKeys();
            });
        };
      });
    if (el("kSave")) el("kSave").onclick = function () {
      var body = {
        profile: targetProfile(),
        platform: (el("kPlat") || {}).value || "",
        label: (el("kLabel") || {}).value || "",
        url: (el("kUrl") || {}).value || "",
        username: (el("kUser") || {}).value || "",
        password: (el("kPass") || {}).value || "",
        totp: (el("kTotp") || {}).value || "",
        confirm: !!(el("kConfirm") || {}).checked
      };
      if (!body.platform.trim()) { toast("¿De qué sitio es?"); return; }
      runTest(el("kSave"), el("kPill"), function () {
        return api("creds/save", body).then(function (r) {
          // Cleared the instant it has been handed over: a password sitting in a form
          // field is one screenshot, one shoulder, one 'inspect element' away.
          if (el("kPass")) el("kPass").value = "";
          if (el("kTotp")) el("kTotp").value = "";
          if (r.ok) { KEYS.open = ""; loadKeys(); }
          return r;
        });
      }, "Guardando…");
    };
  }

  // The numbers are Hermes': it keeps a row per conversation - messages, tool calls,
  // tokens in and out - the same way whichever brain is behind the bridge. So this
  // asks no brain anything, and Claude Code and Codex need no special case. What the
  // ENGINE is, is a property of the agent, read from Olivaw's own registry, so every
  // number is labelled with the process that actually produced it.
  var USE = { st: null, days: 30, busy: false };

  function useNum(n) {
    n = n || 0;
    if (n < 1000) return String(n);
    if (n < 1000000) return (n / 1000).toFixed(n >= 100000 ? 0 : 1) + " k";
    return (n / 1000000).toFixed(n >= 100000000 ? 0 : 1) + " M";
  }

  function useStat(label, value) {
    return '<div class="usestat"><b>' + esc(value) + '</b><span class="muted small">' +
      esc(label) + "</span></div>";
  }

  function useRow(r, label, extra) {
    return '<div class="userow"><div class="row" style="align-items:center;gap:8px">' +
      "<b>" + esc(label) + "</b>" + (extra || "") + "</div>" +
      '<div class="usestats">' +
      useStat("conversaciones", useNum(r.sessions)) +
      useStat("mensajes", useNum(r.message_count)) +
      useStat("herramientas", useNum(r.tool_call_count)) +
      useStat("tokens", useNum((r.input_tokens || 0) + (r.output_tokens || 0))) +
      "</div></div>";
  }

  function secUsage() {
    var st = USE.st;
    if (!st) return '<p class="muted">Contando…</p>';
    if (st.ok === false) return '<p class="muted">' + esc(st.detail || "Sin datos.") + "</p>";
    var pick = [7, 30, 90].map(function (d) {
      return '<button class="btn btn-sm ' + (USE.days === d ? "btn-soft" : "btn-ghost") +
        ' useDays" data-d="' + d + '">' + d + " d</button>";
    }).join(" ");

    var teams = (st.teams || []).map(function (t) {
      return useRow(t, (t.icon ? t.icon + " " : "") + t.name,
                    '<span class="muted small">' + (t.members || []).length +
                    ((t.members || []).length === 1 ? " agente" : " agentes") + "</span>");
    }).join("");

    // Busiest first: a list sorted by name makes you read all of it to find out who
    // is doing the work.
    var ags = (st.agents || []).slice().sort(function (a, b) {
      return (b.input_tokens || 0) - (a.input_tokens || 0);
    }).map(function (a) {
      var tag = '<span class="pill">' + esc(a.engine || "") + "</span>";
      if (!a.known) {
        return '<div class="userow"><div class="row" style="align-items:center;gap:8px">' +
          "<b>" + esc(a.name) + "</b>" + tag + "</div>" +
          '<p class="muted small" style="margin:6px 0 0">Sin datos: su canal no ' +
          'está encendido ahora mismo.</p></div>';
      }
      return useRow(a, a.name, tag);
    }).join("");

    // Said out loud rather than left as a zero next to two hundred million tokens,
    // which reads as free instead of as not-measured.
    var money = st.costed ? "" :
      '<p class="muted small">Con una suscripción no hay precio por token, así que ' +
      'esto mide trabajo hecho, no dinero.</p>';

    return '<div class="row" style="gap:6px;align-items:center;margin-bottom:10px">' +
      '<span class="muted small">Los últimos</span>' + pick + "</div>" + money +
      (teams ? "<h3>Equipos</h3>" + teams : "") +
      "<h3>Agentes</h3>" + ags;
  }

  function loadUsage() {
    if (USE.busy) return;
    USE.busy = true;
    api("stats/usage", { days: USE.days }).then(function (st) {
      USE.st = st;
    }).catch(function (e) {
      USE.st = { ok: false, detail: String(e && e.message || e) };
    }).then(function () {
      USE.busy = false;
      // Only when the owner is still looking at it: a slow count that lands after
      // they moved on should not yank the screen back.
      if (S.sec === "uso") render();
    });
  }

  function eUsage() {
    if (!USE.st && !USE.busy) loadUsage();
    // Spelled out: the short `each` helper belongs to wireTeam and is not in scope here.
    Array.prototype.forEach.call(document.querySelectorAll("#panel .useDays"), function (b) {
      b.onclick = function () {
        USE.days = parseInt(b.getAttribute("data-d"), 10) || 30;
        USE.st = null;
        render();
        loadUsage();
      };
    });
  }

  function tmLegend(t) {
    var teams = (t.teams || []).filter(function (g) { return g.count; });
    if (!teams.length) return "";
    return '<div class="tmkeys">' + teams.map(function (g, gi) {
      return '<span class="tmkey"><span class="tmdot c' + (gi % 6) + '"></span>' +
        esc(g.name) + "</span>";
    }).join("") +
      ((t.unassigned || []).length
        ? '<span class="tmkey"><span class="tmdot off"></span>Sin equipo</span>' : "") +
      "</div>";
  }

  function tmName(t, slug) {
    var ags = (t && t.agents) || [];
    for (var i = 0; i < ags.length; i++) if (ags[i].slug === slug) return ags[i].name;
    return slug;
  }

  function tmOptions(ags, cur) {
    return ags.map(function (a) {
      return '<option value="' + esc(a.slug) + '"' +
        (a.slug === cur ? " selected" : "") + ">" + esc(a.name) + "</option>";
    }).join("");
  }

  // The two instructions of one link. Which agent reads which is the whole point: a link
  // is a road with two lanes, and the sentence that tells the accountant when to ask the
  // developer about code is not the sentence that tells the developer when to ask the
  // accountant about money. One box for both is how this machine ended up telling Forja
  // that its reason to write to the finance agent was "cuestiones de código".
  function tmWhyPair(ln, dirNow) {
    var fwd = dirNow !== "rev", rev = dirNow !== "fwd";
    // Written out twice rather than through a helper that concatenates the id: the markup
    // check greps app.js for literal id="..." attributes, and an id assembled at runtime
    // reads to it as a handler bound to an element nothing renders.
    function lab(from, to) {
      return '<span class="lab">Cuando <b>' + esc(from) + '</b> le escribe a <b>' +
        esc(to) + '</b>, ¿por qué?</span>';
    }
    function note(from, on) {
      return on ? "Esto lo lee " + esc(from) + " en sus instrucciones."
                : "Este sentido está cerrado ahora mismo.";
    }
    var ph = '" placeholder="Ej: para preguntar precios antes de confirmar una cita">';
    return (ln.shared_why
        ? '<div class="callout warn small"><b>Los dos sentidos usan la misma frase.</b> ' +
          'Casi nunca es lo que quieres: <b>' + esc(ln.to_name) + '</b> está leyendo, ' +
          'como motivo para escribirle a <b>' + esc(ln.from_name) + '</b>, una frase ' +
          'escrita para el camino contrario. Escribe abajo la de vuelta, o pide que ' +
          'Olivaw las proponga.</div>'
        : "") +
      '<label class="field tmdir' + (fwd ? "" : " shut") + '" id="lkWhyBox">' +
      lab(ln.from_name, ln.to_name) +
      '<input type="text" id="lkWhy" maxlength="300" value="' + esc(ln.why || "") + ph +
      '</label><p class="small muted tmdirnote" id="lkWhyNote" ' +
      'style="margin:-6px 0 10px">' + note(ln.from_name, fwd) + "</p>" +
      '<label class="field tmdir' + (rev ? "" : " shut") + '" id="lkWhyBBox">' +
      lab(ln.to_name, ln.from_name) +
      '<input type="text" id="lkWhyB" maxlength="300" value="' +
      esc(ln.why_back || (ln.shared_why ? ln.why : "")) + ph +
      '</label><p class="small muted tmdirnote" id="lkWhyBNote" ' +
      'style="margin:-6px 0 10px">' + note(ln.to_name, rev) + "</p>";
  }

  // One open editor at a time, so these ids are unique by construction.
  function tmLinkForm(ln, ags) {
    var h = ln.hours || { from: 9, to: 18 };
    return '<div class="tmform">' +
      tmWhyPair(ln, ln.both ? "both" : "fwd") +
      '<label class="field"><span class="lab">Sentido</span><select id="lkDir">' +
      '<option value="fwd"' + (ln.both ? "" : " selected") + ">" +
        esc(ln.from_name + " → " + ln.to_name) + " (sólo en un sentido)</option>" +
      '<option value="rev">' + esc(ln.to_name + " → " + ln.from_name) +
        " (sólo en un sentido)</option>" +
      '<option value="both"' + (ln.both ? " selected" : "") + ">" +
        esc(ln.from_name + " ⇄ " + ln.to_name) + " (los dos pueden)</option>" +
      '</select></label>' +
      '<div class="row" style="gap:14px;align-items:center;flex-wrap:wrap">' +
      '<label class="small"><input type="checkbox" id="lkOn"' +
        (ln.enabled ? " checked" : "") + "> Activo</label>" +
      '<label class="small"><input type="checkbox" id="lkHOn"' +
        (ln.hours ? " checked" : "") + "> Sólo a ciertas horas</label>" +
      '<span class="small" id="lkHWrap"' + (ln.hours ? "" : ' style="display:none"') + '>' +
        'de <input type="number" id="lkH1" min="0" max="23" style="width:58px" value="' +
        h.from + '"> a <input type="number" id="lkH2" min="0" max="23" style="width:58px" ' +
        'value="' + h.to + '"></span></div>' +
      '<div class="row" style="gap:14px;align-items:center;margin-top:10px;flex-wrap:wrap">' +
      '<label class="small">Turnos por conversación <input type="number" id="lkTurns" ' +
        'min="0" max="40" style="width:70px" value="' + (ln.max_turns || "") +
        '" placeholder="por defecto"></label>' +
      '<label class="small">Llamadas por hora <input type="number" id="lkHour" min="0" ' +
        'max="500" style="width:80px" value="' + (ln.hourly_limit || "") +
        '" placeholder="por defecto"></label></div>' +
      '<p class="small muted" style="margin:8px 0 0">En blanco = usa los límites ' +
      'generales de abajo. Un límite aquí sólo puede ser más estricto, nunca más ' +
      'amplio.</p>' +
      '<div class="row" style="margin-top:12px">' +
      '<button class="btn btn-primary btn-sm" id="lkSave">Guardar</button>' +
      '<button class="btn btn-soft btn-sm" id="lkCancel">Cancelar</button>' +
      '<button class="btn btn-soft btn-sm" id="lkDel" style="margin-left:auto">' +
      'Quitar este enlace</button></div></div>';
  }

  // `pre` is where a drag landed, or the pair picked by double-clicking two agents. The
  // selects stay: dragging is the quick way in, not the only one, and a <select> is what
  // works with a keyboard and a screen reader.
  function tmAddForm(ags, pre) {
    pre = pre && pre.from ? pre : null;
    var a = pre ? pre.from : ags[0].slug;
    var b = pre ? pre.to : ags[1].slug;
    function nameOf(s) {
      for (var i = 0; i < ags.length; i++) if (ags[i].slug === s) return ags[i].name;
      return s;
    }
    return '<div class="tmform">' +
      (pre ? '<p class="small" style="margin:0 0 10px">Vas a conectar <b>' +
        esc(nameOf(a)) + '</b> con <b>' + esc(nameOf(b)) + '</b>.</p>' : "") +
      '<div class="row" style="gap:10px;align-items:end;flex-wrap:wrap">' +
      '<label class="field" style="flex:1;min-width:150px"><span class="lab">Quién ' +
      'pregunta</span><select id="adFrom">' + tmOptions(ags, a) +
      '</select></label>' +
      '<label class="field" style="flex:1;min-width:150px"><span class="lab">A quién</span>' +
      '<select id="adTo">' + tmOptions(ags, b) + '</select></label></div>' +
      '<label class="field"><span class="lab">¿Cuándo debería escribirle?</span>' +
      '<input type="text" id="adWhy" maxlength="300" ' +
      'placeholder="Ej: para preguntar precios y disponibilidad"></label>' +
      '<label class="small"><input type="checkbox" id="adBoth"> Que puedan los dos ' +
      'sentidos</label>' +
      '<div id="adBackWrap" style="display:none;margin-top:10px">' +
      '<label class="field"><span class="lab">Y al revés, ¿cuándo debería escribirle el ' +
      'otro?</span><input type="text" id="adWhyB" maxlength="300" ' +
      'placeholder="Otra razón, no la misma al revés"></label></div>' +
      '<p class="small muted" style="margin:6px 0 0">¿No sabes qué poner? Déjalo en ' +
      'blanco y pulsa <b>«Que Olivaw lo proponga»</b> más abajo: lee lo que hace cada ' +
      'agente y escribe las dos frases.</p>' +
      '<div class="row" style="margin-top:12px">' +
      '<button class="btn btn-primary btn-sm" id="adSave">Conectar</button>' +
      '<button class="btn btn-soft btn-sm" id="adCancel">Cancelar</button></div></div>';
  }

  function tmCardForm(a) {
    return '<div class="tmform">' +
      '<label class="field"><span class="lab">¿De qué se encarga? (una línea)</span>' +
      '<input type="text" id="cdRole" maxlength="120" value="' + esc(a.role || "") +
      '" placeholder="Ej: Atiende a los clientes de la clínica"></label>' +
      '<label class="field"><span class="lab">¿Qué sabe y qué tiene a mano? ' +
      '(opcional)</span><textarea id="cdDesc" maxlength="600" placeholder="Ej: Tiene la ' +
      'agenda, los precios y el historial de pacientes.">' + esc(a.description || "") +
      '</textarea></label>' +
      '<label class="field"><span class="lab">¿Qué NO deben pedirle? ' +
      '(opcional)</span><input type="text" id="cdNever" maxlength="300" value="' +
      esc(a.never || "") + '" placeholder="Ej: nada que toque facturación"></label>' +
      '<p class="small muted" style="margin:-4px 0 10px">Lo que escribas aquí lo leen ' +
      '<b>los otros agentes</b> antes de escribirle, y le ayuda a él a saber qué ' +
      'contestar y qué no.</p>' +
      '<div class="row">' +
      '<button class="btn btn-primary btn-sm" id="cdSave">Guardar</button>' +
      '<button class="btn btn-soft btn-sm" id="cdCancel">Cancelar</button></div></div>';
  }

  // ── asking the main agent to draft the whole thing ────────────────────────
  // Twelve sentences is the real reason the map on this machine had one sentence copied
  // into seven links. The agent that already knows this team can write them; the owner
  // then reads them and ticks the ones she agrees with. Nothing is applied by asking.
  function secSuggest(focus) {
    var who = focus ? " de este agente" : "";
    return '<h2>Que lo proponga Olivaw</h2>' +
      '<div class="card pad">' +
      '<p class="small muted" style="margin-top:0">El agente principal lee lo que hace ' +
      'cada uno — su propósito, su contexto, lo que tiene a mano — y propone las ' +
      'conexiones' + who + ' con <b>una instrucción para cada sentido</b>. Tú las ' +
      'revisas y marcas las que quieras. <b>Mientras no apliques, no cambia nada.</b></p>' +
      '<div class="row" style="align-items:center;gap:10px">' +
      '<button class="btn btn-primary btn-sm" id="tmSuggest" data-focus="' +
      esc(focus || "") + '">✨ Que Olivaw lo proponga</button>' +
      '<span class="muted small">Es un turno completo suyo: puede tardar un par de ' +
      'minutos.</span></div>' +
      '<div id="tmPropBox" style="margin-top:12px"></div></div>';
  }

  function tmPropLink(ln, i, t) {
    var cur = null;
    (t.links || []).forEach(function (p) {
      if ((p.from === ln.from && p.to === ln.to) || (p.from === ln.to && p.to === ln.from))
        cur = p;
    });
    var tag = cur ? "cambia" : "nueva";
    return '<label class="tmprop"><input type="checkbox" class="pLk" data-i="' + i +
      '" checked><span class="grow"><b>' + esc(tmName(t, ln.from)) + "</b> " +
      '<span class="tmar">' + (ln.both ? "⇄" : "→") + "</span> <b>" +
      esc(tmName(t, ln.to)) + '</b> <span class="tmtag">' + tag + "</span>" +
      '<div class="small muted">' + esc(tmName(t, ln.from)) + " → " +
      esc(tmName(t, ln.to)) + ": " + esc(ln.why || "(sin frase)") + "</div>" +
      (ln.both ? '<div class="small muted">' + esc(tmName(t, ln.to)) + " → " +
        esc(tmName(t, ln.from)) + ": " + esc(ln.why_back || "(sin frase)") + "</div>" : "") +
      "</span></label>";
  }

  function paintProposal(r) {
    var box = el("tmPropBox");
    if (!box) return;
    TEAM.prop = (r && r.ok) ? r : null;
    if (!r || !r.ok) {
      box.innerHTML = '<div class="callout warn small">' +
        esc((r && r.detail) || "No pude pedir la propuesta.") + "</div>";
      return;
    }
    var t = (TEAM.st && TEAM.st.team) || { agents: [], links: [] };
    box.innerHTML =
      (r.note ? '<div class="callout small">' + esc(r.note) + "</div>" : "") +
      ((r.links || []).length
        ? "<h3>Conexiones</h3>" + r.links.map(function (ln, i) {
            return tmPropLink(ln, i, t);
          }).join("")
        : '<p class="small muted">No propuso conexiones nuevas.</p>') +
      ((r.cards || []).length
        ? "<h3>Fichas</h3>" + r.cards.map(function (c, i) {
            return '<label class="tmprop"><input type="checkbox" class="pCd" data-i="' + i +
              '" checked><span class="grow"><b>' + esc(tmName(t, c.slug)) + "</b>" +
              '<div class="small muted">' + esc(c.role || "") +
              (c.description ? "<br>" + esc(c.description) : "") +
              (c.never ? "<br><b>No le pidas:</b> " + esc(c.never) : "") +
              "</div></span></label>";
          }).join("")
        : "") +
      '<div class="row" style="margin-top:12px;align-items:center;gap:12px">' +
      '<button class="btn btn-primary btn-sm" id="tmPropApply">Aplicar lo marcado</button>' +
      '<button class="btn btn-soft btn-sm" id="tmPropDrop">Descartar</button>' +
      '<label class="small"><input type="checkbox" id="tmPropRepl"> Quitar también los ' +
      'enlaces que no marqué</label></div>';
    wireProposal();
  }

  function wireProposal() {
    if (el("tmPropDrop")) el("tmPropDrop").onclick = function () {
      TEAM.prop = null;
      if (el("tmPropBox")) el("tmPropBox").innerHTML = "";
    };
    if (!el("tmPropApply")) return;
    el("tmPropApply").onclick = function () {
      var p = TEAM.prop || {};
      function picked(sel, src) {
        var out = [];
        Array.prototype.forEach.call(document.querySelectorAll(sel), function (c) {
          if (c.checked) {
            var item = (src || [])[parseInt(c.getAttribute("data-i"), 10)];
            if (item) out.push(item);
          }
        });
        return out;
      }
      var body = { links: picked(".pLk", p.links), cards: picked(".pCd", p.cards),
                   replace: !!(el("tmPropRepl") && el("tmPropRepl").checked) };
      if (!body.links.length && !body.cards.length) { toast("No marcaste nada."); return; }
      teamSave(this, body, "teams/apply").then(function () {
        if (el("tmPropBox")) el("tmPropBox").innerHTML = "";
        TEAM.prop = null;
      });
    };
  }

  function wireSuggest() {
    var b = el("tmSuggest");
    if (!b) return;
    b.onclick = function () {
      var box = el("tmPropBox");
      if (box) {
        box.innerHTML = '<div class="callout small"><span class="spinner"></span> ' +
          'Preguntándole al agente principal… Es un turno completo suyo, así que puede ' +
          'tardar un par de minutos. Puedes seguir usando esta pantalla.</div>';
      }
      var pill = el("icPill");
      runTest(b, pill, function () {
        return api("teams/suggest", { focus: b.getAttribute("data-focus") || "" });
      }, "Pensando…").then(paintProposal);
    };
  }

  function secTeam() {
    return '' +
      '<div id="teamWarn"></div>' +
      '<div id="teamPend"></div>' +
      '<h2 style="margin-top:0">Equipos</h2>' +
      '<p class="small muted" style="margin-top:-6px">Si tienes varios frentes — un ' +
      'producto, otro producto, tus cosas — agrúpalos y el mapa deja de ser una ' +
      'maraña. Un equipo <b>ordena</b>, no corta: quien podía hablar con quien sigue ' +
      'pudiendo, aunque estén en equipos distintos.</p>' +
      '<div class="card pad"><div id="teamGroups" class="muted small">…</div></div>' +
      '<div class="card pad"><div id="teamMap" class="muted small">Cargando el ' +
      'equipo…</div></div>' +
      '<h2>Quién puede hablar con quién</h2>' +
      '<div class="card pad"><div id="teamLinks" class="muted small">…</div></div>' +
      '<h2>Quién es quién</h2>' +
      '<p class="small muted" style="margin-top:-6px">La ficha de cada agente. Los demás ' +
      'la leen antes de escribirle, así que cuanto más claro, menos preguntas tontas.</p>' +
      '<div class="card pad"><div id="teamWho" class="muted small">…</div></div>' +
      secSuggest("") +
      '<h2>Límites y seguridad</h2>' +
      // The same panel the setup step shows, with its accordion taken off. Reused rather
      // than copied: these are the limits teams.py reads, and two sets of inputs writing
      // one config is how a page starts disagreeing with itself.
      unfold(secIntercom());
  }

  // The compact version, for the setup wizard's optional-extras step. At that point there
  // is usually one agent and nothing to map, so it is the switch and the limits only.
  function secIntercom() {
    return '' +
      '<details><summary>🤝 Que tus agentes se hablen entre ellos</summary>' +
      '<p class="small muted">Si tienes más de un agente, cada uno sabe cosas ' +
      'distintas. Con esto <b>uno puede preguntarle al otro</b> y seguir la conversación ' +
      'hasta resolver, sin que tú hagas de mensajero. Cada pregunta es un turno completo ' +
      'del otro agente (~30-120 s), y queda escrita. Quién puede hablar con quién lo ' +
      'decides en <b>El equipo</b>.</p>' +
      '<div id="icBox" class="small muted">Comprobando…</div>' +
      '<div class="row" style="margin-top:10px">' +
      '<button class="btn btn-primary btn-sm" id="icOn">Permitir que se hablen</button>' +
      '<button class="btn btn-soft btn-sm" id="icOff">No permitirlo</button></div>' +
      '<div class="row" style="margin-top:10px;align-items:center;gap:10px">' +
      '<label class="small">Turnos por conversación ' +
      '<input id="icTurns" type="number" min="2" max="40" style="width:70px"></label>' +
      '<label class="small">Llamadas por hora ' +
      '<input id="icHour" type="number" min="1" max="500" style="width:80px"></label>' +
      '<button class="btn btn-soft btn-sm" id="icSave">Guardar límites</button></div>' +
      '<p class="small muted" style="margin-top:10px">Un agente que le escribe a otro ' +
      '<b>no manda</b>: el mensaje llega marcado como venido de otro agente, y el que lo ' +
      'recibe tiene instrucciones de no ejecutar nada delicado por petición de un ' +
      'compañero. Para eso estás tú.</p>' +
      '<div id="icThreads" style="margin-top:6px"></div>' +
      chLine("icPill") + '</details>';
  }

  function paintTeam(st) {
    if (!el("teamMap")) return;
    TEAM.st = st;
    var t = (st && st.team) || { agents: [], links: [], pending: [] };
    var ags = t.agents || [];

    // ── banners: the three states that are not "a normal map" ───────────────
    var warn = "";
    if (st && st.ok === false && st.detail) {
      warn += '<div class="callout bad">⚠️ ' + esc(st.detail) + "</div>";
    }
    if (t.broken) {
      warn += '<div class="callout bad"><b>No puedo leer el mapa del equipo.</b><br>' +
        esc(t.error || "") + '<br>Mientras tanto <b>ningún agente puede llamar a ' +
        'otro</b>: prefiero pararlo a adivinar quién tenía permiso. Hay una copia en ' +
        '<code>teams.json.bak</code> dentro de la carpeta de Olivaw.</div>';
    } else if (!t.configured && ags.length > 1) {
      warn += '<div class="callout"><b>Tu equipo todavía no tiene mapa.</b><br>' +
        'Ahora mismo <b>cualquiera de tus ' + ags.length + ' agentes puede preguntarle a ' +
        'cualquier otro</b>. Eso funciona, pero no es una decisión tuya: es lo que había ' +
        'por defecto.<br><br>Si dibujas el mapa, anoto las conexiones que ya existen ' +
        '<b>tal cual están</b> — no se corta nada, no cambia nada hoy — y a partir de ahí ' +
        'puedes quitar las que no quieras.' +
        '<div class="row" style="margin-top:10px">' +
        '<button class="btn btn-primary btn-sm" id="tmAdopt">Dibujar el mapa</button>' +
        "</div></div>";
    }
    if (st && st.adopted) {
      warn += '<div class="callout good">He anotado las conexiones que ya tenías. ' +
        'Hoy no cambia nada; ahora puedes editarlas.</div>';
    }
    if (st && (st.retaught || []).length) {
      warn += '<div class="callout good">Avisados: <b>' +
        esc((st.retaught || []).join(", ")) + '</b>. Cada uno lo verá en cuanto termine ' +
        'lo que esté haciendo.</div>';
    }
    if (st && st.applied) {
      var n = function (k, one, many) {
        return "<b>" + k + "</b> " + (k === 1 ? one : many);
      };
      warn += '<div class="callout good">Aplicado: ' +
        n(st.applied.links, "conexión", "conexiones") + " y " +
        n(st.applied.cards, "ficha", "fichas") + "." +
        (st.applied.removed
          ? " Quité " + n(st.applied.removed, "enlace", "enlaces") + " que no marcaste."
          : "") + "</div>";
    }
    // ── two things the picture cannot show you ──────────────────────────────
    // An agent with no links looks the same as an agent meant to work alone, and a
    // two-way link with one sentence looks the same as one with two. Both are the
    // failures this page was redesigned around, so both get said out loud.
    var lonely = ags.filter(function (a) { return a.isolated; });
    if (lonely.length) {
      warn += '<div class="callout warn"><b>' +
        (lonely.length === 1
          ? esc(lonely[0].name) + " no está conectado con nadie."
          : lonely.length + " agentes no están conectados con nadie: <b>" +
            esc(lonely.map(function (a) { return a.name; }).join(", ")) + "</b>.") +
        '</b><br>Ni pueden preguntar ni les pueden preguntar. Si es a propósito, perfecto. ' +
        'Si no, arrástralos sobre otro agente en el mapa — o deja que Olivaw lo proponga.' +
        '</div>';
    }
    var shared = (t.shared_why || []).length;
    if (shared) {
      warn += '<div class="callout warn"><b>' + shared +
        (shared === 1 ? " enlace de dos sentidos usa" : " enlaces de dos sentidos usan") +
        ' una sola frase.</b><br>Los dos agentes están ' +
        'leyendo la misma instrucción, y sólo puede estar escrita para uno de ellos. ' +
        'Ábrelos y escribe la de vuelta, o pide la propuesta de Olivaw.' +
        '<div class="row" style="margin-top:10px">' +
        '<button class="btn btn-soft btn-sm" id="tmFixWhy">Que Olivaw las escriba' +
        '</button></div></div>';
    }
    el("teamWarn").innerHTML = warn;

    // ── an agent asking for a link it does not have ─────────────────────────
    el("teamPend").innerHTML = (t.pending || []).length
      ? '<div class="callout"><b>Te piden permiso</b>' + (t.pending || []).map(function (p) {
          return '<div class="tmpend"><div class="grow"><b>' + esc(p.from_name) +
            "</b> quiere poder preguntarle a <b>" + esc(p.to_name) + "</b>" +
            (p.why ? '<div class="small muted">«' + esc(p.why) + "»</div>" : "") +
            '</div><div class="row" style="gap:6px">' +
            '<button class="btn btn-primary btn-sm tmYes" data-f="' + esc(p.from) +
              '" data-t="' + esc(p.to) + '">Permitir</button>' +
            '<button class="btn btn-soft btn-sm tmYes2" data-f="' + esc(p.from) +
              '" data-t="' + esc(p.to) + '">En los dos sentidos</button>' +
            '<button class="btn btn-soft btn-sm tmNo" data-f="' + esc(p.from) +
              '" data-t="' + esc(p.to) + '">No</button></div></div>';
        }).join("") + "</div>"
      : "";

    // ── the picture ─────────────────────────────────────────────────────────
    if (ags.length < 2) {
      el("teamMap").innerHTML = '👤 Por ahora sólo hay <b>un agente</b> en ' +
        'este equipo, así que no hay mapa que dibujar. En cuanto crees otro, aparecen ' +
        'aquí y podrás decidir si se hablan y para qué.';
    } else {
      // On a machine with no map the diagram would otherwise be four boxes and nothing
      // between them - which reads as "none of these can talk to each other" directly
      // under a banner saying every one of them can. So draw what is actually happening,
      // in a dashed hand: these connections are real, they are just nobody's decision yet.
      var drawn = t;
      var implied = !t.configured && !t.broken;
      if (implied) {
        var lines = [];
        for (var i = 0; i < ags.length; i++) {
          for (var j = i + 1; j < ags.length; j++) {
            lines.push({ from: ags[i].slug, to: ags[j].slug, from_name: ags[i].name,
                         to_name: ags[j].name, both: true, why: "", enabled: true,
                         stale: false, implied: true, max_turns: null,
                         hourly_limit: null, hours: null });
          }
        }
        // The groups still travel: a machine with no MAP can perfectly well have teams,
        // and drawing it ungrouped would say the owner's filing had been lost.
        drawn = { agents: ags, links: lines, teams: t.teams };
      }
      var hint;
      if (implied) {
        hint = 'Así está ahora mismo: <b>todos con todos</b>, por defecto. Dibuja el mapa ' +
          'para decidirlo tú.';
      } else if (TEAM.linkFrom) {
        hint = '<b>Ahora pulsa el agente con el que quieres conectar a ' +
          esc(tmName(t, TEAM.linkFrom)) + '.</b> (Pulsa otra vez sobre él para dejarlo.)';
      } else {
        hint = '<b>Arrastra un agente sobre otro</b> para conectarlos — o haz doble clic ' +
          'en uno y luego pulsa el otro. Un clic abre su ficha; una flecha, ese enlace.';
      }
      el("teamMap").innerHTML = teamSvg(drawn) + tmLegend(t) +
        '<div class="tmlegend small muted">' + hint + "</div>";
    }

    // ── the list: the same thing, but readable and editable ─────────────────
    var lh = "";
    if (!t.configured) {
      lh = '<p class="muted small" style="margin:0">Sin mapa, todos pueden con todos. ' +
        "Dibújalo arriba para decidirlo tú.</p>";
    } else if (!(t.links || []).length) {
      lh = '<p class="muted small" style="margin:0 0 10px"><b>Nadie puede hablar con ' +
        'nadie.</b> Tus agentes trabajan cada uno por su cuenta, que también es una ' +
        'forma válida de tenerlo.</p>';
    } else {
      lh = '<div class="tmlist">' + (t.links || []).map(function (ln, i) {
        var tags = [];
        if (!ln.enabled) tags.push("en pausa");
        if (ln.hours) tags.push(tmHours(ln.hours));
        if (ln.max_turns) tags.push(ln.max_turns + " turnos");
        if (ln.hourly_limit) tags.push(ln.hourly_limit + "/hora");
        if (ln.stale) tags.push("alguno ya no está");
        if (ln.shared_why) tags.push("misma frase en los dos sentidos");
        // Each lane on its own line, named by who reads it. The old single line under a
        // "⇄" could not say which agent the sentence was for, which is exactly how the
        // wrong one ended up being read by both.
        var why = ln.why
          ? '<div class="small muted">' + esc(ln.from_name) + " → " + esc(ln.to_name) +
            ": " + esc(ln.why) + "</div>"
          : '<div class="small muted"><i>sin explicación — ' + esc(ln.from_name) +
            " sabe que puede, pero no cuándo</i></div>";
        if (ln.both) {
          why += ln.why_back
            ? '<div class="small muted">' + esc(ln.to_name) + " → " + esc(ln.from_name) +
              ": " + esc(ln.why_back) + "</div>"
            : '<div class="small muted"><i>' + esc(ln.to_name) + ": " +
              (ln.why ? "lee esa misma frase, escrita para el otro sentido"
                      : "sabe que puede, pero no cuándo") + "</i></div>";
        }
        return '<div class="tmrow' + (ln.enabled ? "" : " off") + '">' +
          '<div class="grow"><div><b>' + esc(ln.from_name) + "</b> " +
          '<span class="tmar">' + tmArrow(ln) + "</span> <b>" + esc(ln.to_name) +
          "</b>" + tags.map(function (x) {
            return ' <span class="tmtag">' + esc(x) + "</span>";
          }).join("") + "</div>" + why + "</div>" +
          '<button class="btn btn-soft btn-sm tmEdit" data-i="' + i + '">Cambiar</button>' +
          "</div>" +
          (TEAM.edit === i ? tmLinkForm(ln, ags) : "");
      }).join("") + "</div>";
    }
    if (t.configured && ags.length > 1) {
      lh += TEAM.adding
        ? tmAddForm(ags, TEAM.adding)
        : '<div class="row" style="margin-top:10px">' +
          '<button class="btn btn-soft btn-sm" id="tmAdd">+ Conectar dos agentes</button>' +
          "</div>";
    }
    el("teamLinks").innerHTML = lh;

    // ── the teams ───────────────────────────────────────────────────────────
    if (el("teamGroups")) el("teamGroups").innerHTML = tmGroupsHtml(t);

    // ── who is who ──────────────────────────────────────────────────────────
    el("teamWho").innerHTML = ags.length
      ? '<div class="tmlist">' + ags.map(function (a) {
          return '<div class="tmrow"><div class="grow"><div><b>' + esc(a.name) + "</b>" +
            (a.reachable === false
              ? ' <span class="tmtag">no se le puede llamar</span>' : "") + "</div>" +
            '<div class="small muted">' +
            (a.role ? esc(a.role) : "<i>sin ficha</i>") +
            (a.description ? "<br>" + esc(a.description) : "") +
            (a.never ? '<br><b>No le pidas:</b> ' + esc(a.never) : "") +
            "</div></div>" +
            '<button class="btn btn-soft btn-sm tmCard" data-s="' + esc(a.slug) + '">' +
            (a.role ? "Cambiar" : "Describir") + "</button></div>" +
            (TEAM.card === a.slug ? tmCardForm(a) : "");
        }).join("") + "</div>"
      : "No encontré agentes.";

    wireTeam();
  }

  function teamSave(btn, body, route) {
    var pill = el("icPill");
    if (pill) pill.style.display = "inline-flex";
    return runTest(btn, pill, function () {
      return api(route || "teams/link", body);
    }, "Guardando…").then(function (r) {
      TEAM.edit = null; TEAM.adding = false; TEAM.card = "";
      paintTeam(r);
      // The limits box below is painted from another closure and would otherwise keep
      // showing the quota as it was before this edit.
      if (TEAM.reloadIc) TEAM.reloadIc();
      return r;
    });
  }

  function wireTeam() {
    var t = (TEAM.st && TEAM.st.team) || { agents: [], links: [] };
    var ags = t.agents || [];
    function each(sel, fn) {
      Array.prototype.forEach.call(document.querySelectorAll(sel), fn);
    }

    if (el("tmAdopt")) el("tmAdopt").onclick = function () {
      teamSave(this, {}, "teams/adopt");
    };
    if (el("tmAdd")) el("tmAdd").onclick = function () {
      TEAM.adding = true; TEAM.edit = null; TEAM.card = ""; paintTeam(TEAM.st);
    };

    if (el("tmGAdd")) el("tmGAdd").onclick = function () {
      var box = el("tmGNew");
      var name = (box && box.value || "").trim();
      if (!name) { toast("Ponle un nombre"); return; }
      teamSave(this, { name: name }, "teams/group");
    };
    each(".tmGDel", function (b) {
      b.onclick = function () {
        // Deliberately not a confirm(): removing a team takes nothing away. The agents
        // stay, every link stays, and they land in "Sin equipo" where they are still
        // drawn and still connectable.
        teamSave(b, { id: b.getAttribute("data-g") }, "teams/ungroup");
      };
    });
    each(".tmGName", function (inp) {
      inp.onchange = function () {
        teamSave(null, { id: inp.getAttribute("data-g"), name: inp.value },
                 "teams/group");
      };
    });
    each(".tmGIcon", function (inp) {
      inp.onchange = function () {
        // `icon` is sent on its own: the server leaves it alone when it is not
        // mentioned, so renaming a team never drops its mark and clearing the box
        // is how you take one off.
        teamSave(null, { id: inp.getAttribute("data-g"), icon: inp.value },
                 "teams/group");
      };
    });
    each(".tmAsg", function (sel) {
      sel.onchange = function () {
        teamSave(null, { slug: sel.getAttribute("data-s"), team: sel.value },
                 "teams/assign");
      };
    });

    each(".tmEdit", function (b) {
      b.onclick = function () {
        var i = parseInt(b.getAttribute("data-i"), 10);
        TEAM.edit = (TEAM.edit === i) ? null : i;
        TEAM.adding = false; TEAM.card = "";
        paintTeam(TEAM.st);
      };
    });
    each(".tmCard", function (b) {
      b.onclick = function () {
        var s = b.getAttribute("data-s");
        TEAM.card = (TEAM.card === s) ? "" : s;
        TEAM.edit = null; TEAM.adding = false;
        paintTeam(TEAM.st);
      };
    });

    // Clicking the picture does the same as clicking the list. Keyboard too: these are
    // role="button" with tabindex, so they have to answer Enter and Space like one.
    function hook(nodes, fn) {
      Array.prototype.forEach.call(nodes, function (g) {
        g.onclick = fn;
        g.onkeydown = function (e) {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fn.call(g); }
        };
      });
    }
    // ── joining two agents by hand ──────────────────────────────────────────
    // Two gestures for one job, because neither covers everybody: dragging is what the
    // owner reached for and asked for, and double-click-then-click is what works on a
    // touchscreen and when a drag is fiddly. Both land in the same place - the connect
    // form, prefilled - rather than writing a link outright: a connection with no sentence
    // in it is half the problem this page exists to fix.
    // Where the eye has to go after a drag. The box holding the links is taller than the
    // screen once a team has a dozen of them, so centring IT put the form the owner had
    // just asked for 500px above the top of the window: she dragged two agents together
    // and the page appeared to do nothing. Centre the form, and fall back to the box only
    // when there is no form open.
    function tmShowForm() {
      var f = document.querySelector("#teamLinks .tmform") || el("teamLinks");
      if (f) f.scrollIntoView({ block: "center" });
    }

    TEAM.openPair = function (a, b) {
      TEAM.linkFrom = ""; TEAM.card = ""; TEAM.edit = null; TEAM.adding = false;
      var links = t.links || [];
      for (var i = 0; i < links.length; i++) {
        var p = links[i];
        if ((p.from === a && p.to === b) || (p.from === b && p.to === a)) {
          // Already connected: open what is there instead of offering to create it twice.
          TEAM.edit = i;
          paintTeam(TEAM.st);
          tmShowForm();
          return;
        }
      }
      if (!t.configured) {               // no map yet: adopt, then let her connect
        teamSave(null, {}, "teams/adopt").then(function () {
          TEAM.adding = { from: a, to: b };
          paintTeam(TEAM.st);
        });
        return;
      }
      TEAM.adding = { from: a, to: b };
      paintTeam(TEAM.st);
      tmShowForm();
    };

    function openCard(slug) {
      TEAM.card = slug; TEAM.edit = null; TEAM.adding = false; TEAM.linkFrom = "";
      paintTeam(TEAM.st);
      var box = el("teamWho"); if (box) box.scrollIntoView({ block: "center" });
    }

    hook(document.querySelectorAll(".tmnd"), function () {
      var slug = this.getAttribute("data-ag");
      if (TEAM.linkFrom && TEAM.linkFrom !== slug) { TEAM.openPair(TEAM.linkFrom, slug); return; }
      if (TEAM.linkFrom === slug) { TEAM.linkFrom = ""; paintTeam(TEAM.st); return; }
      // Deferred, so a double-click can cancel it: without the delay the first of the two
      // clicks opens the ficha and the second one arms a connection underneath it.
      clearTimeout(TEAM._tap);
      TEAM._tap = setTimeout(function () { openCard(slug); }, 230);
    });
    Array.prototype.forEach.call(document.querySelectorAll(".tmnd"), function (g) {
      var slug = g.getAttribute("data-ag");
      g.ondblclick = function () {
        clearTimeout(TEAM._tap);
        TEAM.linkFrom = slug; TEAM.card = ""; TEAM.edit = null; TEAM.adding = false;
        paintTeam(TEAM.st);
      };
      // Mouse-down here, mouse-up there. No document-level listener: everything is on the
      // nodes and on the box around them, so nothing survives a repaint and leaks.
      g.onmousedown = function () { TEAM.drag = slug; };
      g.onmouseup = function () {
        var from = TEAM.drag;
        TEAM.drag = null;
        if (from && from !== slug) { clearTimeout(TEAM._tap); TEAM.openPair(from, slug); }
      };
    });
    if (el("teamMap")) el("teamMap").onmouseup = function () { TEAM.drag = null; };
    hook(document.querySelectorAll(".tmlk"), function () {
      TEAM.edit = parseInt(this.getAttribute("data-lk"), 10);
      TEAM.card = ""; TEAM.adding = false;
      paintTeam(TEAM.st);
      tmShowForm();
    });

    if (el("lkHOn")) el("lkHOn").onchange = function () {
      el("lkHWrap").style.display = this.checked ? "" : "none";
    };
    // Closing a direction has to show up on the box that direction belongs to. Without
    // this the owner sets "sólo en un sentido" and is still looking at two live-looking
    // inputs, one of which nobody will ever read.
    if (el("lkDir")) el("lkDir").onchange = function () {
      var ln = (t.links || [])[TEAM.edit] || {};
      var dir = this.value;
      [["lkWhy", dir !== "rev", ln.from_name], ["lkWhyB", dir !== "fwd", ln.to_name]]
        .forEach(function (row) {
          var box = el(row[0] + "Box"), note = el(row[0] + "Note");
          if (box) box.className = "field tmdir" + (row[1] ? "" : " shut");
          if (note) {
            note.textContent = row[1]
              ? "Esto lo lee " + (row[2] || "ese agente") + " en sus instrucciones."
              : "Este sentido está cerrado ahora mismo.";
          }
        });
    };
    if (el("lkCancel")) el("lkCancel").onclick = function () {
      TEAM.edit = null; paintTeam(TEAM.st);
    };
    if (el("adCancel")) el("adCancel").onclick = function () {
      TEAM.adding = false; paintTeam(TEAM.st);
    };
    if (el("cdCancel")) el("cdCancel").onclick = function () {
      TEAM.card = ""; paintTeam(TEAM.st);
    };

    if (el("lkSave")) el("lkSave").onclick = function () {
      var ln = (t.links || [])[TEAM.edit];
      if (!ln) return;
      var dir = el("lkDir").value;
      var rev = dir === "rev";
      var from = rev ? ln.to : ln.from;
      var to = rev ? ln.from : ln.to;
      // The two boxes are labelled by agent, not by "ida/vuelta", so they keep meaning the
      // same thing when the arrow is turned round - and the pair sent to the server is
      // relabelled to match, because `why` there always means "from -> to" as spelled here.
      var w1 = el("lkWhy").value, w2 = el("lkWhyB") ? el("lkWhyB").value : "";
      var hOn = el("lkHOn").checked;
      teamSave(this, {
        from: from, to: to, direction: rev,
        why: rev ? w2 : w1, why_back: rev ? w1 : w2, both: dir === "both",
        enabled: el("lkOn").checked,
        max_turns: parseInt(el("lkTurns").value, 10) || 0,
        hourly_limit: parseInt(el("lkHour").value, 10) || 0,
        hours: hOn ? { from: parseInt(el("lkH1").value, 10) || 0,
                       to: parseInt(el("lkH2").value, 10) || 0 } : {}
      });
    };
    if (el("lkDel")) el("lkDel").onclick = function () {
      var ln = (t.links || [])[TEAM.edit];
      if (!ln) return;
      teamSave(this, { from: ln.from, to: ln.to }, "teams/unlink");
    };
    if (el("adSave")) el("adSave").onclick = function () {
      var from = el("adFrom").value, to = el("adTo").value;
      if (from === to) {
        var p = el("icPill");
        if (p) { p.style.display = "inline-flex"; p.className = "pill bad";
                 p.textContent = "Elige dos agentes distintos."; }
        return;
      }
      teamSave(this, { from: from, to: to, why: el("adWhy").value,
                       why_back: el("adBoth").checked && el("adWhyB")
                         ? el("adWhyB").value : "",
                       both: el("adBoth").checked, enabled: true });
    };
    if (el("adBoth")) el("adBoth").onchange = function () {
      if (el("adBackWrap")) el("adBackWrap").style.display = this.checked ? "" : "none";
    };
    if (el("cdSave")) el("cdSave").onclick = function () {
      teamSave(this, { slug: TEAM.card, role: el("cdRole").value,
                       description: el("cdDesc").value, never: el("cdNever").value },
               "teams/card");
    };
    each(".tmYes", function (b) {
      b.onclick = function () {
        teamSave(b, { from: b.getAttribute("data-f"), to: b.getAttribute("data-t"),
                      accept: true, both: false }, "teams/decide");
      };
    });
    each(".tmYes2", function (b) {
      b.onclick = function () {
        teamSave(b, { from: b.getAttribute("data-f"), to: b.getAttribute("data-t"),
                      accept: true, both: true }, "teams/decide");
      };
    });
    each(".tmNo", function (b) {
      b.onclick = function () {
        teamSave(b, { from: b.getAttribute("data-f"), to: b.getAttribute("data-t"),
                      accept: false }, "teams/decide");
      };
    });

    wireSuggest();
    // The banner's button and the panel's button do the same thing, so it is literally
    // the same handler rather than a second copy that can drift from it.
    if (el("tmFixWhy")) el("tmFixWhy").onclick = function () {
      var s = el("tmSuggest");
      if (s && s.onclick) {
        s.onclick.call(s);
        var box = el("tmPropBox");
        if (box) box.scrollIntoView({ block: "center" });
      }
    };
  }

  function eTeam() {
    TEAM.edit = null; TEAM.adding = false; TEAM.card = "";
    TEAM.linkFrom = ""; TEAM.drag = null; TEAM.prop = null;
    api("intercom/status", {}).then(paintTeam);
  }

  // ── one agent's own connections ───────────────────────────────────────────
  // The team map answers "how is this machine wired". It does not answer "and what about
  // THIS one", which is the question the owner has while she is looking at an agent she
  // just made - and the moment she notices nobody can reach it. Same data, same routes,
  // same gate; what changes is that every row here is about the agent in the sidebar.
  var AGT = { edit: "", card: false };

  function agtRel(me, o, t) {
    var links = (t && t.links) || [];
    for (var i = 0; i < links.length; i++) {
      var ln = links[i];
      if (ln.from === me && ln.to === o) return { ln: ln, out: true, back: !!ln.both };
      if (ln.from === o && ln.to === me) return { ln: ln, out: !!ln.both, back: true };
    }
    return null;
  }

  // The sentence each direction carries, said from THIS agent's point of view. The stored
  // link may be written either way round, so reading ln.why directly here would show the
  // owner one agent's instructions under another agent's name.
  function agtWhys(me, o, rel) {
    if (!rel) return { out: "", in: "" };
    var ln = rel.ln;
    if (ln.from === me) return { out: ln.why || "", in: ln.why_back || "" };
    return { out: ln.why_back || "", in: ln.why || "" };
  }

  function agtForm(me, o, rel) {
    var w = agtWhys(me, o, rel);
    var dir = !rel ? "both" : (rel.out && rel.back ? "both" : (rel.out ? "out" : "in"));
    var mine = tmName(AGT.st && AGT.st.team, me), his = o.name;
    return '<div class="tmform">' +
      '<label class="field"><span class="lab">Sentido</span><select id="agDir">' +
      '<option value="out"' + (dir === "out" ? " selected" : "") + ">" +
        esc(mine + " → " + his) + "</option>" +
      '<option value="in"' + (dir === "in" ? " selected" : "") + ">" +
        esc(his + " → " + mine) + "</option>" +
      '<option value="both"' + (dir === "both" ? " selected" : "") + ">" +
        esc(mine + " ⇄ " + his) + "</option></select></label>" +
      '<label class="field"><span class="lab">Cuando <b>' + esc(mine) +
      '</b> le escribe a <b>' + esc(his) + '</b>, ¿por qué?</span>' +
      '<input type="text" id="agWhyOut" maxlength="300" value="' + esc(w.out) +
      '" placeholder="Ej: para pedirle los números antes de prometer un plazo"></label>' +
      '<label class="field"><span class="lab">Cuando <b>' + esc(his) +
      '</b> le escribe a <b>' + esc(mine) + '</b>, ¿por qué?</span>' +
      '<input type="text" id="agWhyIn" maxlength="300" value="' + esc(w["in"]) +
      '" placeholder="Otra razón distinta — no la misma al revés"></label>' +
      '<div class="row" style="margin-top:4px">' +
      '<button class="btn btn-primary btn-sm" id="agSave">' +
      (rel ? "Guardar" : "Conectar") + "</button>" +
      '<button class="btn btn-soft btn-sm" id="agCancel">Cancelar</button>' +
      (rel ? '<button class="btn btn-soft btn-sm" id="agDel" style="margin-left:auto">' +
        "Quitar la conexión</button>" : "") + "</div></div>";
  }

  function paintAgentTeam(st) {
    if (!el("agtBox")) return;
    AGT.st = st;
    TEAM.st = st;                       // the proposal panel reads names from here
    var a = curAgent();
    var t = (st && st.team) || { agents: [], links: [] };
    var me = a ? a.slug : "";
    var mine = null, others = [];
    (t.agents || []).forEach(function (x) {
      if (x.slug === me) mine = x; else others.push(x);
    });
    if (!mine) {
      el("agtBox").innerHTML = '<div class="callout small">Este agente todavía no ' +
        'aparece en el equipo. Si acabas de crearlo, vuelve a entrar en un momento.</div>';
      return;
    }
    var head = "";
    if (t.broken) {
      head = '<div class="callout bad"><b>No puedo leer el mapa del equipo.</b> ' +
        esc(t.error || "") + " Mientras tanto ningún agente puede llamar a otro.</div>";
    } else if (!t.configured) {
      head = '<div class="callout"><b>Tu equipo todavía no tiene mapa.</b> Ahora mismo ' +
        'todos pueden con todos. En cuanto conectes algo aquí, anoto las conexiones que ' +
        'ya existían tal cual están y a partir de ahí decides tú.</div>';
    } else if (mine.isolated) {
      head = '<div class="callout warn"><b>' + esc(mine.name) + ' no está conectado con ' +
        'nadie.</b> Ni pregunta ni le preguntan. Conéctalo abajo, o deja que Olivaw lo ' +
        'proponga.</div>';
    }

    var rows = others.map(function (o) {
      var rel = agtRel(me, o.slug, t);
      var w = agtWhys(me, o.slug, rel);
      var state;
      if (!rel) state = '<span class="tmtag">sin conexión</span>';
      else if (rel.out && rel.back) state = '<span class="tmar">⇄</span> los dos';
      else if (rel.out) state = '<span class="tmar">→</span> sólo ' + esc(mine.name) +
        " pregunta";
      else state = '<span class="tmar">←</span> sólo ' + esc(o.name) + " pregunta";
      var detail = "";
      if (rel) {
        detail += '<div class="small muted">' + esc(mine.name) + " → " + esc(o.name) +
          ": " + (rel.out ? esc(w.out || "sin frase") : "<i>cerrado</i>") + "</div>";
        detail += '<div class="small muted">' + esc(o.name) + " → " + esc(mine.name) +
          ": " + (rel.back ? esc(w["in"] || "sin frase") : "<i>cerrado</i>") + "</div>";
        if (rel.ln && !rel.ln.enabled) detail += '<div class="small">⏸️ en pausa</div>';
      } else if (o.role) {
        detail = '<div class="small muted">' + esc(o.role) + "</div>";
      }
      return '<div class="tmrow"><div class="grow"><div><b>' + esc(o.name) + "</b> " +
        state + "</div>" + detail + "</div>" +
        '<button class="btn btn-soft btn-sm agEdit" data-s="' + esc(o.slug) + '">' +
        (rel ? "Cambiar" : "Conectar") + "</button></div>" +
        (AGT.edit === o.slug ? agtForm(me, o, rel) : "");
    }).join("");

    el("agtBox").innerHTML = head +
      '<div class="card pad"><div class="row" style="align-items:end;gap:10px;' +
      'flex-wrap:wrap"><label class="field grow" style="margin:0;min-width:200px">' +
      '<span class="lab">Cómo lo llaman los otros agentes</span>' +
      '<input type="text" id="agName" maxlength="40" value="' + esc(mine.name) + '">' +
      '</label><button class="btn btn-soft btn-sm" id="agNameSave">Guardar</button>' +
      // The answer to "this agent is in no team". Changing it moves the agent and nothing
      // else: it cannot create a connection and it cannot take one away.
      '<label class="field" style="margin:0;min-width:170px"><span class="lab">Equipo' +
      '</span><select id="agTeam">' + tmTeamOpts(t.teams, mine.team || "") +
      '</select></label></div>' +
      '<p class="small muted" style="margin:8px 0 0">Este es el nombre con el que aparece ' +
      'en las instrucciones de los demás. Si tú lo llamas de una forma y ellos leen otra, ' +
      'no sabrán a quién te refieres cuando se lo pidas por su nombre.</p>' +
      ((t.teams || []).length ? ''
        : '<p class="small muted" style="margin:6px 0 0">Todavía no hay equipos. ' +
          'Puedes crearlos en <b>El equipo</b>; mientras tanto todos están juntos.</p>') +
      '</div>' +
      '<h2>Su ficha</h2>' +
      '<div class="card pad">' +
      (AGT.card ? agtCardForm(mine)
        : '<div class="row"><div class="grow"><div class="small muted">' +
          (mine.role ? esc(mine.role) : "<i>sin ficha</i>") +
          (mine.description ? "<br>" + esc(mine.description) : "") +
          (mine.never ? "<br><b>No le pidan:</b> " + esc(mine.never) : "") +
          '</div></div><button class="btn btn-soft btn-sm" id="agCard">' +
          (mine.role ? "Cambiar" : "Describir") + "</button></div>") +
      '<p class="small muted" style="margin:10px 0 0">Esto lo leen <b>los demás ' +
      'agentes</b> antes de escribirle.</p></div>' +
      '<h2>Sus conexiones</h2>' +
      '<div class="card pad">' + (rows || '<p class="small muted" style="margin:0">Es el ' +
      'único agente de este equipo: todavía no hay con quién conectarlo.</p>') +
      '<span class="pill" id="agPill" style="display:none;margin-top:10px"></span></div>';
    wireAgentTeam();
  }

  function agtCardForm(a) {
    return '<label class="field"><span class="lab">¿De qué se encarga? (una línea)</span>' +
      '<input type="text" id="agRole" maxlength="120" value="' + esc(a.role || "") +
      '" placeholder="Ej: Lleva las cuentas y los precios"></label>' +
      '<label class="field"><span class="lab">¿Qué sabe y qué tiene a mano? (opcional)' +
      '</span><textarea id="agDesc" maxlength="600">' + esc(a.description || "") +
      "</textarea></label>" +
      '<label class="field"><span class="lab">¿Qué NO deben pedirle? (opcional)</span>' +
      '<input type="text" id="agNever" maxlength="300" value="' + esc(a.never || "") +
      '"></label>' +
      '<div class="row"><button class="btn btn-primary btn-sm" id="agCardSave">Guardar' +
      '</button><button class="btn btn-soft btn-sm" id="agCardCancel">Cancelar</button>' +
      "</div>";
  }

  function agtSave(btn, body, route) {
    var pill = el("agPill");
    if (pill) pill.style.display = "inline-flex";
    return runTest(btn, pill, function () {
      return api(route || "teams/link", body);
    }, "Guardando…").then(function (r) {
      AGT.edit = ""; AGT.card = false;
      paintAgentTeam(r);
      return r;
    });
  }

  function wireAgentTeam() {
    var a = curAgent(), me = a ? a.slug : "";
    Array.prototype.forEach.call(document.querySelectorAll(".agEdit"), function (b) {
      b.onclick = function () {
        var s = b.getAttribute("data-s");
        AGT.edit = (AGT.edit === s) ? "" : s;
        AGT.card = false;
        paintAgentTeam(AGT.st);
      };
    });
    if (el("agCard")) el("agCard").onclick = function () {
      AGT.card = true; AGT.edit = ""; paintAgentTeam(AGT.st);
    };
    if (el("agCardCancel")) el("agCardCancel").onclick = function () {
      AGT.card = false; paintAgentTeam(AGT.st);
    };
    if (el("agCardSave")) el("agCardSave").onclick = function () {
      agtSave(this, { slug: me, role: el("agRole").value,
                      description: el("agDesc").value, never: el("agNever").value },
              "teams/card");
    };
    if (el("agTeam")) el("agTeam").onchange = function () {
      agtSave(null, { slug: me, team: this.value }, "teams/assign");
    };
    if (el("agNameSave")) el("agNameSave").onclick = function () {
      agtSave(this, { slug: me, name: el("agName").value }, "teams/name")
        .then(function () { refreshAgents(); });
    };
    if (el("agCancel")) el("agCancel").onclick = function () {
      AGT.edit = ""; paintAgentTeam(AGT.st);
    };
    if (el("agSave")) el("agSave").onclick = function () {
      var o = AGT.edit, dir = el("agDir").value;
      var out = el("agWhyOut").value, inn = el("agWhyIn").value;
      // Always written as this panel shows it (`direction: true`), so the stored link
      // stops depending on who happened to create it first and the labels on screen keep
      // meaning what they say.
      if (dir === "in") {
        agtSave(this, { from: o, to: me, direction: true, both: false,
                        why: inn, why_back: out, enabled: true });
      } else {
        agtSave(this, { from: me, to: o, direction: true, both: dir === "both",
                        why: out, why_back: inn, enabled: true });
      }
    };
    if (el("agDel")) el("agDel").onclick = function () {
      agtSave(this, { from: me, to: AGT.edit }, "teams/unlink");
    };
    wireSuggest();
  }

  function secAgentTeam() {
    var a = curAgent();
    if (!a) return '<p class="lead">Todavía no hay ningún agente.</p>';
    return '<div id="agtBox" class="muted small">Cargando el equipo…</div>' +
      secSuggest(a.slug);
  }

  function eAgentTeam() {
    AGT.edit = ""; AGT.card = false; TEAM.prop = null;
    api("intercom/status", {}).then(paintAgentTeam);
  }

  // Connectors (MCP)
  function secMcp() {
    return '' +
      '<details><summary>🧩 Conectores (MCP)</summary>' +
      '<p class="small muted">Conecta herramientas externas <b>del lado de Hermes</b> — así sí ' +
      'funcionan con tu agente. (Los conectores de Claude Code no funcionan aquí.)</p>' +
      '<div class="row"><button class="btn btn-soft btn-sm" id="mcpCat">Ver catálogo</button>' +
      '<button class="btn btn-soft btn-sm" id="mcpMine">Ver instalados</button></div>' +
      '<div id="mcpList" style="margin-top:10px"></div>' +
      '<div class="hr"></div><b class="small">Añadir uno personalizado</b>' +
      '<label class="field" style="margin-top:8px"><span class="lab">Nombre</span>' +
      '<input type="text" id="mcpName" placeholder="pixa"></label>' +
      '<label class="field"><span class="lab">URL del servidor MCP</span>' +
      '<input type="text" id="mcpUrl" placeholder="https://..."></label>' +
      '<div class="row"><button class="btn btn-soft btn-sm" id="mcpAdd">Añadir</button></div>' +
      chLine("mcpPill") + '</details>';
  }

  // ── the dashboard: the whole machine, before you pick an agent ───────────────
  // The brain's LOGIN leads it, because the brain is shared: one expired session silences
  // every agent at once, on every channel, with nothing announcing why. That failure looks
  // exactly like "the computer is off" and is fifteen seconds of clicking to repair, so it
  // gets the top of the page and a button rather than a line in a log.
  var DASH = { polling: false, tries: 0 };

  function secDash() {
    return '<div id="dashAlert"></div><div id="dashRoutines"></div><div id="dashInbox"></div><div id="dashPlan"></div><div id="dashSummary"></div>' +
      '<div id="dashSession" class="card pad"><span class="muted small">Comprobando…</span></div>' +
      '<h2>Tus agentes</h2>' +
      '<div id="dashAgents"><span class="muted small">Comprobando…</span></div>' +
      '<h2>El equipo</h2>' +
      '<div id="dashMachine" class="card pad"><span class="muted small">Comprobando…</span></div>';
  }

  function sessionCard(s) {
    if (!s) return '<span class="muted small">No pude comprobar la sesión.</span>';
    var dot = connDot(s.state === "ok" ? "ok"
      : (s.state === "expiring" ? "warn"
      : (s.state === "not_installed" ? "off" : "warn")));
    var who = s.account ? '<div class="small muted">' + esc(s.account) +
      (s.plan ? ' · plan ' + esc(s.plan) : '') + '</div>' : '';
    var btn = (s.state === "not_installed") ? '' :
      '<button class="btn ' + (s.needs_login ? "btn-primary" : "btn-soft") +
      ' btn-sm" id="dashLogin">' +
      (s.needs_login ? "Volver a entrar" : "Renovar la sesión ahora") + '</button>';
    return '<div class="row" style="align-items:flex-start">' + dot +
      '<div class="grow"><b>' + esc(s.label || "Cerebro") + '</b>' + who +
      '<div class="small" style="margin-top:4px">' + esc(s.detail || "") + '</div></div></div>' +
      '<div class="row" style="margin-top:10px">' + btn +
      '<span class="pill" id="dashPill" style="display:none"></span></div>' +
      '<div id="dashLoginBox" style="display:none;margin-top:10px"></div>';
  }

  // The alert is deliberately separate from the card and rendered ABOVE everything: when
  // the brain cannot think, nothing else on this page matters, and it should not be
  // something the owner has to scroll to or recognise among four other panels.
  function sessionAlert(s) {
    if (!s || !s.needs_login) return "";
    return '<div class="callout err" style="margin-bottom:14px">' +
      '<b>Tus agentes no pueden pensar.</b> ' + esc(s.detail || "") +
      ' Pulsa «Volver a entrar»: se abre el navegador, entras con tu cuenta, y yo compruebo ' +
      'que todo vuelve a funcionar.</div>';
  }

  function agentCards(rows) {
    if (!rows || !rows.length) return '<span class="muted small">Todavía no hay agentes.</span>';
    return '<div class="dashgrid">' + rows.map(function (a) {
      var state = a.missing_profile ? "warn" : a.paused ? "warn"
        : (a.gateway_running === true ? (a.bridge_up ? "ok" : "warn")
        : (a.gateway_running === false ? "off" : "warn"));
      var chans = (a.channels || []).map(function (c) {
        return '<span class="chchip" title="' + esc(c.label + ": " + (c.detail || "")) + '">' +
          connDot(c.state) + esc(c.label) + '</span>';
      }).join("");
      return '<div class="dashcard" data-agent="' + esc(a.slug) + '" tabindex="0">' +
        '<div class="row" style="align-items:center">' + connDot(state) +
        '<b class="grow">' + esc(a.name) + '</b>' +
        (a.is_default ? '<span class="badge">principal</span>' : '') + '</div>' +
        (a.paused ? '<div class="small" style="margin-top:6px">⏸️ En pausa por su límite · ' +
          'vuelve ' + esc(a.paused.when) + '</div>' : '') +
        '<div class="chchips">' + chans + '</div></div>';
    }).join("") + '</div>';
  }

  function machineCard(d) {
    var up = d.update || {}, sup = d.supervisor || {};
    var rows = "";
    rows += sumline(sup.running ? "🟢" : "🔴", "El vigilante",
      sup.running ? "Encendido: mantiene todo vivo y busca actualizaciones"
                  : "Apagado — sin él no se actualiza ni se reinicia solo");
    rows += sumline("🔄", "Versión",
      (up.version || "?") + (up.available ? " · hay una nueva (" + esc(up.available) + ")" : " · al día"));
    return '<ul class="filelist">' + rows + '</ul>' +
      '<div class="row" style="margin-top:10px">' +
      '<button class="btn btn-soft btn-sm" data-sec="version">Actualizaciones</button>' +
      '<button class="btn btn-soft btn-sm" data-sec="cerebro">El cerebro</button></div>';
  }

  function paintDash(d) {
    if (!d) return;
    var a = el("dashAlert"); if (a) a.innerHTML = sessionAlert(d.session);
    var s = el("dashSession"); if (s) s.innerHTML = sessionCard(d.session);
    var g = el("dashAgents"); if (g) g.innerHTML = agentCards(d.agents);
    var m = el("dashMachine"); if (m) m.innerHTML = machineCard(d);
    wireSecCards();
    Array.prototype.forEach.call(document.querySelectorAll("#dashAgents [data-agent]"),
      function (n) {
        n.onclick = function () { goSec("home", n.getAttribute("data-agent")); };
      });
    var b = el("dashLogin");
    if (b) b.onclick = startLogin;
  }

  // A routine that failed this week, on the first page, in plain words. Most owners
  // never open the routines tab; a run that broke at 4 a.m. has to come and find them.
  function paintDashRoutines() {
    api("cron/list", {}).then(function (st) {
      var box = el("dashRoutines");
      if (!box || !st || !st.ok) return;
      var week = Date.now() - 8 * 86400000, rows = [];
      (st.agents || []).forEach(function (a) {
        (a.jobs || []).forEach(function (j) {
          var t = Date.parse(j.last_run || "");
          if (j.why && j.enabled && !isNaN(t) && t > week) rows.push([a, j]);
        });
      });
      if (!rows.length) { box.innerHTML = ""; return; }
      box.innerHTML = '<div class="card pad" style="margin-bottom:12px">' +
        '<b>⚠️ ' + (rows.length === 1 ? "Una rutina falló" : rows.length + " rutinas fallaron") +
        ' esta semana</b>' +
        rows.map(function (p) {
          return '<div style="margin-top:10px"><div class="small"><b>' + esc(p[1].name) +
            '</b> <span class="muted">· ' + esc(p[0].name) + '</span></div>' +
            cjWhy(p[1], p[0].profile || p[0].slug) + '</div>';
        }).join("") + '</div>';
      wireWhy(box, paintDashRoutines);
    }).catch(function () {});
  }

  // How much of the plan is left, before it runs out (plan_usage.py). Two bars - the
  // five hours and the week - because those are the two walls an owner actually hits.
  function planBar(label, w, warn, high) {
    if (!w || w.pct == null) return "";
    var pct = Math.round(w.pct), lvl = pct >= high ? "err" : (pct >= warn ? "warn" : "ok");
    var at = w.resets_at ? new Date(w.resets_at * 1000) : null;
    var when = at ? at.toLocaleString("es-MX", { weekday: "short", hour: "numeric",
      minute: "2-digit" }) : "";
    return '<div class="planrow"><div class="row small" style="justify-content:space-between">' +
      '<span>' + esc(label) + '</span><b>' + pct + ' % usado</b></div>' +
      '<div class="planbar" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' +
      pct + '" aria-label="' + esc(label) + '"><i class="' + lvl + '" style="width:' +
      Math.max(2, Math.min(100, pct)) + '%"></i></div>' +
      (when ? '<div class="muted small">Se libera: ' + esc(when) + '</div>' : '') + '</div>';
  }

  function paintPlan() {
    api("plan/usage", {}).then(function (r) {
      var box = el("dashPlan");
      if (!box) return;
      if (!r || !r.ok || (!r.five_hour && !r.seven_day)) { box.innerHTML = ""; return; }
      var fh = r.five_hour || {}, wk = r.seven_day || {};
      var hi = Math.max(fh.pct || 0, wk.pct || 0);
      var tip = hi >= r.high_pct
        ? '<div class="callout warn small" style="margin-top:8px">Te queda poco. Lo pesado ' +
          '(informes largos, revisar muchos archivos) mejor después de que se libere. Las ' +
          'rutinas marcadas «Puede esperar» se mueven solas.</div>'
        : (hi >= r.warn_pct ? '<div class="muted small" style="margin-top:6px">Vas por buen ' +
          'camino, pero ya pasaste del ' + r.warn_pct + ' %.</div>' : '');
      box.innerHTML = '<div class="card pad" style="margin-bottom:12px"><b>Tu plan de Claude</b>' +
        planBar("Límite de 5 horas", r.five_hour, r.warn_pct, r.high_pct) +
        planBar("Límite semanal", r.seven_day, r.warn_pct, r.high_pct) + tip +
        (r.stale && r.age ? '<div class="muted small">Lectura de hace ' +
          Math.round(r.age / 60) + ' min.</div>' : '') + '</div>';
    }).catch(function () {});
  }

  // The owner's Monday summary (weekly_summary.py): shown for the week it covers, with
  // its switch and a "how is this week going" preview.
  function paintSummary() {
    api("summary/get", {}).then(function (r) {
      var box = el("dashSummary");
      if (!box || !r || !r.ok) return;
      var last = r.last, fresh = last && last.made_at &&
        (Date.now() / 1000 - last.made_at) < 7 * 86400;
      box.innerHTML = '<div class="card pad" style="margin-bottom:12px">' +
        (fresh ? '<div class="small" style="white-space:pre-wrap">' + esc(last.text) + '</div>'
               : '<b>📊 Tu resumen semanal</b><div class="muted small">Cada lunes a las 9 ' +
                 'te cuento qué hicieron tus agentes la semana anterior' +
                 (r.on ? '.' : ' (apagado).') + '</div>') +
        '<div class="row" style="margin-top:8px;gap:10px;flex-wrap:wrap">' +
        '<button class="btn btn-ghost btn-sm" id="sumPreview">Ver cómo va esta semana</button>' +
        '<label class="small"><input type="checkbox" id="sumOn"' + (r.on ? " checked" : "") +
        '> Mandármelo por Telegram cada lunes</label></div>' +
        '<div id="sumOut" class="small" style="white-space:pre-wrap;margin-top:8px"></div></div>';
      el("sumOn").onchange = function () {
        api("summary/set", { on: this.checked }).then(function () { toast("Listo"); });
      };
      el("sumPreview").onclick = function () {
        var o = el("sumOut"); o.textContent = "Contando…";
        api("summary/preview", {}).then(function (p) {
          o.textContent = (p && p.text) || "No pude contarlo ahora.";
        });
      };
    }).catch(function () {});
  }

  function loadDash() {
    paintDashInbox();
    paintDashRoutines();
    paintPlan();
    paintSummary();
    api("dashboard", { fast: true }).then(paintDash)
      .then(function () { return api("dashboard", {}); })
      .then(paintDash)
      .catch(function () {});
  }

  // The whole point of the button: the owner clicks once, the brain's own sign-in opens,
  // and Olivaw waits and then PROVES it worked with a real turn - rather than leaving them
  // to guess whether it took, which is the same uncertainty they started with.
  function startLogin() {
    var box = el("dashLoginBox"), btn = el("dashLogin");
    if (btn) btn.disabled = true;
    if (box) {
      box.style.display = "";
      box.innerHTML = '<div class="callout small">Abriendo el inicio de sesión… ' +
        'Termínalo en la ventana que se abre y vuelve aquí. Yo me doy cuenta solo.</div>';
    }
    api("session/login", {}).then(function (r) {
      if (box && r && !r.ok) {
        box.innerHTML = '<div class="callout err small">' + esc(r.detail || "No pude abrirlo.") + '</div>';
        if (btn) btn.disabled = false;
        return;
      }
      DASH.tries = 0;
      DASH.polling = true;
      pollLogin();
    }).catch(function () {
      if (btn) btn.disabled = false;
    });
  }

  function pollLogin() {
    if (!DASH.polling) return;
    var box = el("dashLoginBox");
    // Shallow while waiting: asking the CLI is cheap and the owner is still typing a
    // password. The expensive end-to-end turn runs ONCE, when the session looks good.
    api("session/verify", { deep: false }).then(function (r) {
      var st = (r && r.session) || {};
      if (st.signed_in && st.state !== "expired") {
        DASH.polling = false;
        if (box) box.innerHTML = '<div class="callout small">Sesión iniciada. ' +
          'Comprobando que tu agente vuelve a responder…</div>';
        return api("session/verify", { deep: true }).then(function (v) {
          if (box) {
            box.innerHTML = v && v.ok
              ? '<div class="callout small">✅ ' + esc(v.detail || "Todo funciona otra vez.") + '</div>'
              : '<div class="callout err small">La sesión está iniciada, pero la prueba ' +
                'falló: ' + esc((v && v.detail) || "") + '</div>';
          }
          loadDash();
        });
      }
      if (++DASH.tries > 100) {          // ~5 minutes, then stop asking
        DASH.polling = false;
        if (box) box.innerHTML = '<div class="callout small">Sigo sin ver la sesión. ' +
          'Cuando termines de entrar, pulsa el botón otra vez.</div>';
        var btn = el("dashLogin"); if (btn) btn.disabled = false;
        return;
      }
      setTimeout(pollLogin, 3000);
    }).catch(function () {
      if (DASH.tries < 100) setTimeout(pollLogin, 4000);
    });
  }

  function eDash() { loadDash(); }

  // ── talking to your own agent, from here ─────────────────────────────────────
  // Not the 🆘 console: that one talks to the BRAIN about the installation, with no
  // persona and no memory, and it exists for when everything else is broken. This talks to
  // the AGENT - same persona, same memory, same skills as on Telegram - through Hermes' own
  // api_server platform. See wizard/talk.py for why that distinction is worth the work.
  // `files` is what the owner has attached but not sent yet - staged in the browser, not
  // on disk, so removing a chip really does undo it. `seq` numbers the download buttons:
  // the log is re-rendered as one string, so every button needs an id that survives it.
  var TALK = { sid: "", msgs: [], busy: false, ready: false, files: [], seq: 0 };
  var TK_MAX_FILES = 10;

  function secTalk() {
    return '' +
      '<div id="tkState" class="card pad"><span class="muted small">Comprobando…</span></div>' +
      '<div id="tkChat" style="display:none">' +
      '<div class="chatlog" id="tkLog"></div>' +
      '<div class="tkchips" id="tkChips" style="display:none"></div>' +
      '<div class="tkbar" style="margin-top:10px">' +
      '<button class="btn btn-soft btn-sm" id="tkClip" title="Adjuntar un archivo">📎</button>' +
      '<input type="file" id="tkPick" multiple style="display:none">' +
      '<textarea id="tkInput" rows="2" class="grow" placeholder="Escríbele como le escribirías por WhatsApp…"></textarea>' +
      '<button class="btn btn-primary btn-sm" id="tkSend">Enviar</button></div>' +
      '<div class="small muted" style="margin-top:6px">Arrástrale archivos al chat, pega ' +
      'una captura con Ctrl+V o usa 📎. Él también puede mandarte archivos: aparecen aquí ' +
      'para abrirlos o guardarlos.</div>' +
      '<div class="row" style="margin-top:6px">' +
      '<button class="btn btn-ghost btn-sm" id="tkNew">Empezar de cero</button>' +
      '<span class="muted small grow" id="tkHint"></span></div></div>';
  }

  function paintTalk(st) {
    var box = el("tkState"), chat = el("tkChat");
    if (!box) return;
    TALK.ready = !!(st && st.ready);
    if (!st) { box.innerHTML = '<span class="muted small">No pude comprobarlo.</span>'; return; }
    var dot = connDot(st.ready ? "ok" : (st.enabled ? "warn" : "off"));
    var act = "";
    if (!st.enabled) {
      act = '<button class="btn btn-primary btn-sm" id="tkOn">Activar</button>';
    } else if (!st.ready) {
      act = '<button class="btn btn-soft btn-sm" id="tkRetry">Volver a comprobar</button>' +
        ' <button class="btn btn-ghost btn-sm" id="tkOff">Desactivar</button>';
    } else {
      act = '<button class="btn btn-ghost btn-sm" id="tkOff">Desactivar</button>';
    }
    box.innerHTML = '<div class="row" style="align-items:flex-start">' + dot +
      '<div class="grow"><b>' + esc(st.detail || "") + '</b>' +
      (st.enabled && st.port
        ? '<div class="small muted">Escucha sólo en este equipo (127.0.0.1:' + esc(st.port) +
          '), con una clave que no sale de aquí.</div>' : '') +
      '</div></div><div class="row" style="margin-top:10px">' + act + '</div>' +
      '<span class="pill" id="tkPill" style="display:none;margin-top:8px"></span>';
    if (chat) chat.style.display = st.ready ? "" : "none";
    var on = el("tkOn"), off = el("tkOff"), rt = el("tkRetry");
    if (on) on.onclick = function () {
      runTest(on, el("tkPill"), function () {
        return api("talk/enable", { profile: targetProfile() });
      }, "Activando…").then(function () { setTimeout(loadTalk, 1200); });
    };
    if (off) off.onclick = function () {
      runTest(off, el("tkPill"), function () {
        return api("talk/disable", { profile: targetProfile() });
      }, "Desactivando…").then(loadTalk);
    };
    if (rt) rt.onclick = loadTalk;
    if (st.ready && !TALK.sid) newTalk();
    if (st.ready) paintLog();
  }

  function loadTalk() {
    api("talk/status", { profile: targetProfile() }).then(paintTalk)
      .catch(function () { paintTalk(null); });
  }

  function paintLog() {
    var log = el("tkLog");
    if (!log) return;
    if (!TALK.msgs.length) {
      log.innerHTML = '<div class="muted small" style="padding:14px">Esta conversación es ' +
        '<b>aparte</b> de la de Telegram: el agente es el mismo y recuerda lo que ha ' +
        'aprendido, pero este hilo empieza limpio.</div>';
      return;
    }
    log.innerHTML = TALK.msgs.map(function (m) {
      var body = m.pending ? '<span class="muted">escribiendo…</span>'
        : (m.text ? esc(m.text) : "");
      var files = (m.files || []).map(tkFileHtml).join("");
      // An agent that answers with nothing but a picture said something. Only a turn with
      // neither words nor files is actually empty.
      if (!body && !files) body = '<span class="muted">(sin respuesta)</span>';
      return '<div class="bub ' + (m.role === "user" ? "me" : "them") + '">' + body +
        (files ? '<div class="bubfiles">' + files + '</div>' : "") + '</div>';
    }).join("");
    tkWireFiles();
    log.scrollTop = log.scrollHeight;
  }

  // ── files in the conversation ───────────────────────────────────────────────
  // Three shapes, because they are three different things: an image is shown, a file the
  // agent offered is a button that downloads it, and a file with no id is one this server
  // will not hand over - named, with where it is, rather than silently dropped.
  function tkFileHtml(f) {
    if (f.data_url && /^data:image\//.test(f.data_url)) {
      return '<img class="bubimg" src="' + esc(f.data_url) + '" alt="' +
        esc(f.name || "imagen") + '">';
    }
    var label = esc(f.name || "archivo") +
      (f.human ? ' <span class="muted">' + esc(f.human) + '</span>' : "");
    if (f.id && f.btn) {
      return '<button class="bubfile" id="' + f.btn + '">⬇ ' + label + '</button>';
    }
    return '<div class="bubfile off">' + (f.kind === "image" ? "🖼 " : "📄 ") + label +
      (f.folder ? '<div class="small muted">Está en ' + esc(f.folder) + '</div>' : "") +
      '</div>';
  }

  function tkWireFiles() {
    TALK.msgs.forEach(function (m) {
      (m.files || []).forEach(function (f) {
        if (!f.btn || !f.id) return;
        var b = el(f.btn);
        if (b) b.onclick = function () { tkGrab(f, b); };
      });
    });
  }

  // The bytes come back base64 over the same authenticated POST as everything else, so
  // nothing new is exposed on GET and no token ever rides in a URL. The browser turns
  // them into a Blob and saves it, which is also what makes "guardar como" work.
  function tkGrab(f, btn) {
    if (btn) btn.disabled = true;
    api("talk/file", { id: f.id }).then(function (r) {
      if (btn) btn.disabled = false;
      if (!r || !r.ok) { toast((r && r.detail) || "No pude abrir ese archivo."); return; }
      viewFile(r.data_b64, r.mime, r.name || f.name);
    }).catch(function () {
      if (btn) btn.disabled = false;
      toast("Se cortó la conexión al descargar.");
    });
  }

  // ── Markdown, read like a document (agents write most of what they hand over in it) ─
  // Escaped first, then a small set of constructs: headings, bold/italic, inline code,
  // fenced code, lists, quotes, rules, tables and links (http/https only). Nothing the
  // text says can become markup or script.
  function mdInline(s) {
    return s
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
               '<a href="$2" target="_blank" rel="noopener">$1</a>');
  }

  function mdHtml(src) {
    var lines = esc(String(src || "")).split(/\r?\n/), out = [], i = 0;
    while (i < lines.length) {
      var l = lines[i];
      if (/^```/.test(l)) {
        var code = []; i++;
        while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
        i++;
        out.push('<pre class="mdpre">' + code.join("\n") + '</pre>');
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
        var cells = function (r) {
          return r.trim().replace(/^\||\|$/g, "").split("|").map(function (c) { return mdInline(c.trim()); });
        };
        var head = cells(l), rows = []; i += 2;
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
        out.push('<div class="mdtablewrap"><table class="mdtable"><tr>' +
          head.map(function (c) { return "<th>" + c + "</th>"; }).join("") + "</tr>" +
          rows.map(function (r) {
            return "<tr>" + r.map(function (c) { return "<td>" + c + "</td>"; }).join("") + "</tr>";
          }).join("") + "</table></div>");
        continue;
      }
      var h = /^(#{1,6})\s+(.*)$/.exec(l);
      if (h) { out.push("<h" + Math.min(6, h[1].length + 2) + ' class="mdh">' + mdInline(h[2]) +
                        "</h" + Math.min(6, h[1].length + 2) + ">"); i++; continue; }
      if (/^\s*([-*_])\s*\1\s*\1[\s\1]*$/.test(l)) { out.push("<hr>"); i++; continue; }
      if (/^\s*&gt;\s?/.test(l)) {
        var q = [];
        while (i < lines.length && /^\s*&gt;\s?/.test(lines[i])) q.push(lines[i++].replace(/^\s*&gt;\s?/, ""));
        out.push("<blockquote>" + mdInline(q.join("<br>")) + "</blockquote>");
        continue;
      }
      if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
        var ordered = /^\s*\d/.test(l), items = [];
        while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
          items.push("<li>" + mdInline(lines[i++].replace(/^\s*([-*+]|\d+[.)])\s+/, "")) + "</li>");
        }
        out.push((ordered ? "<ol>" : "<ul>") + items.join("") + (ordered ? "</ol>" : "</ul>"));
        continue;
      }
      if (!l.trim()) { i++; continue; }
      var para = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|\s*([-*+]|\d+[.)])\s|\s*&gt;)/.test(lines[i])) {
        para.push(lines[i++]);
      }
      if (!para.length) { para.push(lines[i++]); }
      out.push("<p>" + mdInline(para.join("<br>")) + "</p>");
    }
    return '<div class="md">' + out.join("") + "</div>";
  }

  // ── a file, read in the console ────────────────────────────────────────────────
  // Markdown rendered, text and CSV as text and a table, audio with a player; PDF,
  // images and HTML in the browser's own tab, which reads them well. Always a
  // "Descargar" button: reading here is the default, never the only option.
  function b64Bytes(b64) {
    var bin = atob(String(b64 || "")), n = bin.length, buf = new Uint8Array(n);
    for (var i = 0; i < n; i++) buf[i] = bin.charCodeAt(i);
    return buf;
  }

  function closeViewer() {
    var v = el("olvViewer");
    if (v) {
      Array.prototype.forEach.call(v.querySelectorAll("audio"), function (a) { a.pause(); });
      v.remove();
    }
  }

  function showViewer(title, html, onSave) {
    closeViewer();
    var v = document.createElement("div");
    v.id = "olvViewer";
    v.className = "olvviewer";
    v.innerHTML = '<div class="olvviewer-card"><div class="row olvviewer-head">' +
      '<b class="grow">' + esc(title) + '</b>' +
      (onSave ? '<button class="btn btn-soft btn-sm" id="olvSave">Descargar</button>' : '') +
      '<button class="btn btn-ghost btn-sm" id="olvClose">Cerrar</button></div>' +
      '<div class="olvviewer-body">' + html + '</div></div>';
    document.body.appendChild(v);
    v.onclick = function (e) { if (e.target === v) closeViewer(); };
    el("olvClose").onclick = closeViewer;
    if (onSave && el("olvSave")) el("olvSave").onclick = onSave;
  }

  function csvRows(text) {
    var first = text.split("\n")[0], sep = first.indexOf("\t") >= 0 ? "\t"
      : ((first.split(";").length > first.split(",").length) ? ";" : ",");
    var rows = [], row = [], cell = "", q = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === sep) { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); cell = "";
        if (row.join("")) rows.push(row);
        row = [];
      } else cell += c;
    }
    row.push(cell);
    if (row.join("")) rows.push(row);
    return rows;
  }

  function viewFile(b64, mime, name) {
    var ext = (String(name || "").split(".").pop() || "").toLowerCase();
    var save = function () { tkSave(b64, mime, name); };
    var bytes = b64Bytes(b64);
    var text = function () { return new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, ""); };
    if (ext === "md" || ext === "markdown") {
      showViewer(name, mdHtml(text()), save);
    } else if (ext === "csv" || ext === "tsv") {
      var rows = csvRows(text()).slice(0, 2000);
      showViewer(name, '<div class="mdtablewrap"><table class="mdtable">' + rows.map(function (r, n) {
        return "<tr>" + r.map(function (c) {
          return (n ? "<td>" : "<th>") + esc(c) + (n ? "</td>" : "</th>");
        }).join("") + "</tr>";
      }).join("") + "</table></div>", save);
    } else if (/^(txt|log|json|yaml|yml|xml|ini|toml|py|js|ts|sh|sql|css|srt|vtt)$/.test(ext)) {
      var t = text();
      if (ext === "json") { try { t = JSON.stringify(JSON.parse(t), null, 2); } catch (e) { /* as is */ } }
      showViewer(name, '<pre class="mdpre">' + esc(t.slice(0, 600000)) + '</pre>', save);
    } else if (/^(mp3|m4a|wav|ogg|oga|opus|aac|flac)$/.test(ext)) {
      var aurl = URL.createObjectURL(new Blob([bytes], { type: mime || "audio/mpeg" }));
      showViewer(name, '<audio controls autoplay style="width:100%" src="' + aurl + '"></audio>', save);
    } else if (/^(pdf|png|jpe?g|gif|webp|svg|html?|mp4|webm)$/.test(ext)) {
      var url = URL.createObjectURL(new Blob([bytes], { type: mime || "application/octet-stream" }));
      var w = null;
      try { w = window.open(url, "_blank"); } catch (e) { w = null; }
      if (!w) save();
      setTimeout(function () { URL.revokeObjectURL(url); }, 120000);
    } else {
      save();
    }
  }

  // ── what is going on: conversations in motion, routine results (activity.py) ────
  var ACT = { seen: null };

  function actSeen() {
    if (ACT.seen) return ACT.seen;
    try { ACT.seen = JSON.parse(localStorage.getItem("olivaw.inbox.seen") || "{}"); }
    catch (e) { ACT.seen = {}; }
    return ACT.seen;
  }

  function actMarkSeen(sid, at) {
    var s = actSeen();
    s[sid] = at;
    try { localStorage.setItem("olivaw.inbox.seen", JSON.stringify(s)); } catch (e) { /* private */ }
  }

  function actSection(c) {
    if (c.working) return "working";
    if (c.last_role === "assistant" && c.last_at > (actSeen()[c.session_id] || 0) + 1) return "new";
    return "seen";
  }

  function actAgo(t) {
    var d = Date.now() / 1000 - t;
    if (d < 60) return "ahora";
    if (d < 3600) return Math.floor(d / 60) + " min";
    if (d < 86400) return Math.floor(d / 3600) + " h";
    if (d < 7 * 86400) return Math.floor(d / 86400) + " d";
    var x = new Date(t * 1000);
    return x.getDate() + "/" + (x.getMonth() + 1);
  }

  function actStamp(t) {
    return new Date(t * 1000).toLocaleString("es-MX", { day: "2-digit", month: "short",
      year: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  function actRow(c) {
    var sec = actSection(c);
    return '<div class="actrow" data-ag="' + esc(c.agent) + '" data-sid="' + esc(c.session_id) +
      '" data-at="' + c.last_at + '" data-title="' + esc(c.title) + '">' +
      '<div class="grow"><div class="' + (sec === "new" ? "acthot" : "") + '"><b>' + esc(c.title) +
      '</b></div><div class="muted small">' + esc(c.agent_name) + ' · ' + esc(c.channel_name) +
      (c.who ? ' · ' + esc(c.who) : '') + '</div>' +
      '<div class="small actprev">' + (sec === "working" ? '<span class="spinner"></span> Trabajando…'
        : esc(c.preview || "")) + '</div></div>' +
      '<div class="small muted" style="text-align:right">' + actAgo(c.last_at) +
      (sec === "new" ? '<div><span class="actdot"></span></div>' : '') + '</div></div>';
  }

  function actList(rows, max) {
    var g = { working: [], "new": [], seen: [] };
    rows.forEach(function (c) { g[actSection(c)].push(c); });
    var names = { working: "Trabajando ahora", "new": "Nuevas para ti", seen: "Recientes" };
    var out = "", n = 0;
    ["working", "new", "seen"].forEach(function (k) {
      var list = g[k].slice(0, max ? Math.max(0, max - n) : undefined);
      if (!list.length) return;
      n += list.length;
      out += '<div class="small muted actgroup">' + names[k] + ' (' + g[k].length + ')</div>' +
        list.map(actRow).join("");
    });
    return out || '<span class="muted small">No hay conversaciones en las últimas dos semanas.</span>';
  }

  function actOpen(row) {
    var ag = row.getAttribute("data-ag"), sid = row.getAttribute("data-sid");
    actMarkSeen(sid, parseFloat(row.getAttribute("data-at")) || 0);
    var hot = row.querySelector(".acthot"); if (hot) hot.className = "";
    var dot = row.querySelector(".actdot"); if (dot) dot.remove();
    showViewer(row.getAttribute("data-title"), '<span class="muted small">Cargando…</span>');
    api("talk/history", { profile: ag, session_id: sid, limit: 80 }).then(function (r) {
      var body = document.querySelector("#olvViewer .olvviewer-body");
      if (!body) return;
      if (!r || !r.ok) { body.innerHTML = esc((r && r.detail) || "No pude leer esa conversación."); return; }
      body.innerHTML = (r.messages || []).map(function (m) {
        var mine = m.role === "user", said = m.content || m.text || "";
        if (!said && !(m.files || []).length) return "";
        return '<div class="bub ' + (mine ? "me" : "them") + '">' +
          (m.role === "peer" && m.from ? '<div class="small muted">' + esc(m.from) + '</div>' : '') +
          (mine ? esc(said) : mdHtml(said)) +
          ((m.files || []).length ? '<div class="small muted">📎 ' + m.files.map(function (f) {
            return esc(f.name || "archivo"); }).join(", ") + '</div>' : '') + '</div>';
      }).join("") || '<span class="muted small">Sin mensajes.</span>';
      body.scrollTop = body.scrollHeight;
    });
  }

  function actWireRows(box) {
    Array.prototype.forEach.call(box.querySelectorAll(".actrow"), function (r) {
      r.onclick = function () { actOpen(r); };
    });
  }

  function secInbox() {
    return '<div id="actInbox" class="card pad"><span class="muted small">Revisando…</span></div>';
  }

  function eInbox() {
    var paint = function () {
      api("activity/inbox", { limit: 40 }).then(function (r) {
        var box = el("actInbox");
        if (!box) return;
        box.innerHTML = r && r.ok ? actList(r.conversations || []) :
          esc((r && r.detail) || "No pude leerlas.");
        actWireRows(box);
        setTimeout(function () { if (el("actInbox")) paint(); }, 15000);
      });
    };
    paint();
  }

  function paintDashInbox() {
    api("activity/inbox", { limit: 40 }).then(function (r) {
      var box = el("dashInbox");
      if (!box || !r || !r.ok) return;
      var rows = r.conversations || [];
      if (!rows.length) { box.innerHTML = ""; return; }
      box.innerHTML = '<div class="card pad" style="margin-bottom:12px"><div class="row">' +
        '<b class="grow">Conversaciones</b><button class="btn btn-ghost btn-sm" id="dashInboxAll">' +
        'Ver todas</button></div>' + actList(rows, 6) + '</div>';
      actWireRows(box);
      el("dashInboxAll").onclick = function () { goSec("conversaciones"); };
    }).catch(function () {});
  }

  var RES = { all: [], filter: "", cur: null, runs: [], picked: [] };

  function secResults() {
    return '<div class="resgrid"><div id="resList" class="card pad"><span class="muted small">' +
      'Revisando…</span></div><div id="resRuns" class="card pad"><span class="muted small">' +
      'Elige una rutina para ver sus resultados.</span></div></div>';
  }

  function eResults() {
    api("activity/routines", {}).then(function (r) {
      RES.all = (r && r.routines) || [];
      paintResList();
    });
  }

  function paintResList() {
    var box = el("resList");
    if (!box) return;
    var agents = [];
    RES.all.forEach(function (x) { if (agents.indexOf(x.agent_name) < 0) agents.push(x.agent_name); });
    var shown = RES.all.filter(function (x) { return !RES.filter || x.agent_name === RES.filter; });
    box.innerHTML = (agents.length > 1 ? '<div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">' +
      ['<button class="btn btn-sm ' + (RES.filter ? "btn-ghost" : "btn-soft") + '" data-resf="">Todos</button>']
        .concat(agents.map(function (a) {
          return '<button class="btn btn-sm ' + (RES.filter === a ? "btn-soft" : "btn-ghost") +
            '" data-resf="' + esc(a) + '">' + esc(a) + '</button>';
        })).join("") + '</div>' : '') +
      (shown.length ? shown.map(function (x, n) {
        return '<div class="actrow' + (RES.cur === x ? " actsel" : "") + '" data-resi="' +
          RES.all.indexOf(x) + '"><div class="grow"><b>' + esc(x.name) + '</b>' +
          '<div class="muted small">' + esc(x.agent_name) + ' · ' + x.runs + ' resultados · ' +
          actAgo(x.last_at) + '</div><div class="small actprev">' +
          (x.last_failed ? '⚠️ La última vez falló' : x.last_silent ? 'La última vez no tuvo nada que decir'
            : esc(x.excerpt || "")) + '</div></div></div>';
      }).join("") : '<span class="muted small">Tus rutinas todavía no han producido nada.</span>');
    Array.prototype.forEach.call(box.querySelectorAll("[data-resf]"), function (b) {
      b.onclick = function () { RES.filter = b.getAttribute("data-resf"); paintResList(); };
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-resi]"), function (b) {
      b.onclick = function () {
        RES.cur = RES.all[+b.getAttribute("data-resi")];
        RES.runs = []; RES.picked = [];
        paintResList();
        loadResRuns();
      };
    });
  }

  function loadResRuns(more) {
    var x = RES.cur;
    if (!x) return;
    var body = { profile: x.profile, job: x.job, limit: 30 };
    if (more && RES.runs.length) body.before = RES.runs[RES.runs.length - 1].file;
    api("activity/runs", body).then(function (r) {
      if (!r || !r.ok) { el("resRuns").innerHTML = esc((r && r.detail) || "No pude leerlos."); return; }
      RES.runs = RES.runs.concat(r.runs || []);
      RES.more = !!r.more;
      paintResRuns();
    });
  }

  function paintResRuns() {
    var box = el("resRuns"), x = RES.cur;
    if (!box || !x) return;
    box.innerHTML = '<div class="row"><b class="grow">' + esc(x.name) + '</b>' +
      '<button class="btn btn-primary btn-sm" id="resCompare"' + (RES.picked.length === 2 ? "" : " disabled") +
      '>Comparar las dos marcadas</button></div>' +
      '<div class="muted small" style="margin:4px 0 8px">' + (x.schedule ? 'Horario: ' + esc(x.schedule) + ' · ' : '') +
      'Marca dos resultados para verlos lado a lado.</div>' +
      RES.runs.map(function (r) {
        var on = RES.picked.indexOf(r.file) >= 0;
        return '<div class="actrow"><input type="checkbox" class="respick" data-f="' + esc(r.file) + '"' +
          (on ? " checked" : "") + ' style="margin:4px 10px 0 0"><div class="grow resopen" data-f="' +
          esc(r.file) + '"><b>' + actStamp(r.at) + '</b><div class="small actprev">' +
          (r.failed ? '⚠️ Falló' : r.silent ? '<span class="muted">No tuvo nada que decir</span>' : esc(r.excerpt || "")) +
          '</div></div></div>';
      }).join("") +
      (RES.more ? '<button class="btn btn-ghost btn-sm" id="resMore">Ver anteriores</button>' : '');
    Array.prototype.forEach.call(box.querySelectorAll(".respick"), function (c) {
      c.onchange = function () {
        var f = c.getAttribute("data-f"), i = RES.picked.indexOf(f);
        if (c.checked && i < 0) { RES.picked.push(f); if (RES.picked.length > 2) RES.picked.shift(); }
        if (!c.checked && i >= 0) RES.picked.splice(i, 1);
        paintResRuns();
      };
    });
    Array.prototype.forEach.call(box.querySelectorAll(".resopen"), function (d) {
      d.onclick = function () { resShow([d.getAttribute("data-f")]); };
    });
    if (el("resMore")) el("resMore").onclick = function () { loadResRuns(true); };
    el("resCompare").onclick = function () { resShow(RES.picked.slice().sort()); };
  }

  function resShow(files) {
    var x = RES.cur;
    showViewer(x.name, '<span class="muted small">Cargando…</span>');
    Promise.all(files.map(function (f) {
      return api("activity/run", { profile: x.profile, job: x.job, file: f });
    })).then(function (rs) {
      var body = document.querySelector("#olvViewer .olvviewer-body");
      if (!body) return;
      var col = function (r) {
        if (!r || !r.ok) return '<div>' + esc((r && r.detail) || "No pude leerlo.") + '</div>';
        return '<div class="rescol"><div class="small muted"><b>' + actStamp(r.at) + '</b>' +
          (r.failed ? ' · ⚠️ falló' : '') + '</div>' +
          (r.silent ? '<p class="muted">Esta vez no tuvo nada que decir.</p>' : mdHtml(r.markdown)) + '</div>';
      };
      body.innerHTML = '<div class="' + (rs.length > 1 ? "rescompare" : "") + '">' + rs.map(col).join("") + '</div>';
      var save = el("olvSave");
      if (!save) {
        var head = document.querySelector("#olvViewer .olvviewer-head");
        var b = document.createElement("button");
        b.className = "btn btn-soft btn-sm"; b.textContent = "Descargar";
        head.insertBefore(b, el("olvClose"));
        b.onclick = function () {
          rs.forEach(function (r) {
            if (!r || !r.ok) return;
            var name = (x.name + " " + r.file).replace(/[\\/:*?"<>|]/g, "-");
            var bytes = new TextEncoder().encode(r.markdown || "");
            var s = ""; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
            tkSave(btoa(s), "text/markdown", name);
          });
        };
      }
    });
  }

  function tkSave(b64, mime, name) {
    var bin = atob(String(b64 || "")), n = bin.length, buf = new Uint8Array(n);
    for (var i = 0; i < n; i++) buf[i] = bin.charCodeAt(i);
    var url = URL.createObjectURL(new Blob([buf],
      { type: mime || "application/octet-stream" }));
    var a = document.createElement("a");
    a.href = url;
    a.download = name || "archivo";
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 2000);
  }

  function tkSize(n) {
    var u = ["B", "KB", "MB", "GB"], i = 0, s = Number(n) || 0;
    while (s >= 1024 && i < 3) { s /= 1024; i++; }
    return (i ? s.toFixed(1) : Math.round(s)) + " " + u[i];
  }

  // Staged, not uploaded. Nothing is written into the agent's folder until Enviar, so a
  // chip the owner removes never existed as a file.
  function tkAdd(list) {
    var arr = [].slice.call(list || []);
    if (!arr.length) return;
    arr.forEach(function (file) {
      if (TALK.files.length >= TK_MAX_FILES) return;
      var rd = new FileReader();
      rd.onload = function () {
        TALK.files.push({
          name: file.name || "archivo", size: file.size || 0,
          human: tkSize(file.size || 0),
          kind: /^image\//.test(file.type || "") ? "image" : "file",
          data: String(rd.result || "")
        });
        tkChips();
      };
      rd.readAsDataURL(file);
    });
  }

  function tkChips() {
    var box = el("tkChips");
    if (!box) return;
    box.style.display = TALK.files.length ? "" : "none";
    box.innerHTML = TALK.files.map(function (f, i) {
      return '<span class="tkchip">' + (f.kind === "image" ? "🖼" : "📄") + " " +
        esc(f.name) + ' <span class="muted">' + esc(f.human) + '</span>' +
        '<button class="tkx" id="tkx' + i + '" title="Quitar">✕</button></span>';
    }).join("");
    TALK.files.forEach(function (f, i) {
      var b = el("tkx" + i);
      if (b) b.onclick = function () { TALK.files.splice(i, 1); tkChips(); };
    });
  }

  // One at a time on purpose: a handful of 20MB files in flight at once is a handful of
  // copies of them in this page's memory and in the server's.
  function tkUpload(list) {
    return list.reduce(function (chain, f) {
      return chain.then(function (ids) {
        return api("talk/attach",
                   { profile: targetProfile(), name: f.name, data: f.data })
          .then(function (r) {
            if (r && r.ok && r.file) ids.push(r.file.id);
            else toast((r && r.detail) || ("No pude adjuntar " + f.name));
            return ids;
          });
      });
    }, Promise.resolve([]));
  }

  function newTalk() {
    api("talk/new", { profile: targetProfile() }).then(function (r) {
      if (r && r.ok) { TALK.sid = r.session_id; TALK.msgs = []; paintLog(); }
      else if (el("tkHint")) el("tkHint").textContent = (r && r.detail) || "";
    }).catch(function () {});
  }

  function sendTalk() {
    var inp = el("tkInput");
    var text = inp ? inp.value : "";
    if (TALK.busy || !TALK.ready) return;
    // An attachment on its own is a message. "Mira esto" is implied.
    if (!text.trim() && !TALK.files.length) return;
    if (!TALK.sid) { newTalk(); return; }
    var pend = TALK.files.slice();
    if (inp) inp.value = "";
    TALK.files = [];
    tkChips();
    TALK.busy = true;
    TALK.msgs.push({ role: "user", text: text, files: pend.map(function (f) {
      // Her own copy, straight from the file she picked: the thumbnail is on screen
      // before the upload has even started.
      return { name: f.name, human: f.human, kind: f.kind,
               data_url: f.kind === "image" ? f.data : "" };
    }) });
    TALK.msgs.push({ role: "assistant", text: "", pending: true });
    paintLog();
    var hint = el("tkHint");
    // A turn with nothing attached leaves on this tick, exactly as it always has - no
    // promise in front of it, nothing to wait for.
    if (!pend.length) { tkFire(text, []); return; }
    if (hint) hint.textContent = "Guardando los archivos en la carpeta de tu agente…";
    tkUpload(pend).then(function (ids) { tkFire(text, ids); })
      .catch(function () { tkFire(text, []); });
  }

  function tkFire(text, ids) {
    var hint = el("tkHint");
    if (hint) hint.textContent = "Un turno real puede tardar: está usando sus herramientas.";
    api("talk/send", { profile: targetProfile(), session_id: TALK.sid, text: text,
                       files: ids || [] })
      .then(function (r) {
        TALK.busy = false;
        TALK.msgs.pop();
        if (r && r.ok) {
          TALK.msgs.push({ role: "assistant", text: r.reply || "",
                           files: tkIncoming(r.files) });
        } else {
          TALK.msgs.push({ role: "assistant",
                           text: (r && r.detail) || "No pude enviarlo." });
        }
        if (hint) hint.textContent = "";
        paintLog();
      })
      .catch(function () {
        TALK.busy = false;
        TALK.msgs.pop();
        TALK.msgs.push({ role: "assistant", text: "Se cortó la conexión con el agente." });
        if (hint) hint.textContent = "";
        paintLog();
      });
  }

  function tkIncoming(files) {
    return (files || []).map(function (f) {
      f.btn = "tkd" + (++TALK.seq);
      return f;
    });
  }

  function eTalk() {
    loadTalk();
    var s = el("tkSend"), i = el("tkInput"), n = el("tkNew"),
      clip = el("tkClip"), pick = el("tkPick"), lg = el("tkLog");
    if (s) s.onclick = sendTalk;
    if (n) n.onclick = function () { TALK.files = []; tkChips(); newTalk(); };
    if (clip && pick) clip.onclick = function () { pick.click(); };
    if (pick) pick.onchange = function () { tkAdd(pick.files); pick.value = ""; };
    if (i) {
      i.onkeydown = function (e) {
        // Enter sends, Shift+Enter makes a new line - the convention every chat uses.
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendTalk(); }
      };
      // A screenshot is the commonest thing anyone wants to show an agent, and it is
      // never a file on disk: it is in the clipboard, and nowhere else.
      i.onpaste = function (e) {
        var items = (e.clipboardData && e.clipboardData.items) || [], got = [], k, f;
        for (k = 0; k < items.length; k++) {
          if (items[k].kind === "file") { f = items[k].getAsFile(); if (f) got.push(f); }
        }
        if (got.length) { e.preventDefault(); tkAdd(got); }
      };
    }
    if (lg) {
      lg.ondragover = function (e) { e.preventDefault(); lg.classList.add("drop"); };
      lg.ondragleave = function () { lg.classList.remove("drop"); };
      lg.ondrop = function (e) {
        e.preventDefault();
        lg.classList.remove("drop");
        tkAdd(e.dataTransfer && e.dataTransfer.files);
      };
    }
  }

  // ── WhatsApp, as a thing you MANAGE rather than a step you once did ──────────
  // The old panel was a <details> inside the setup flow: three buttons, a QR box, and no
  // statement anywhere of whether WhatsApp was actually connected. This is its own page,
  // it opens with the state of every number, and every number is a row you can act on.
  function secNumbers() {
    return '' +
      '<div id="waState" class="card pad"><span class="muted small">Comprobando…</span></div>' +
      '<div id="waQrBox" class="qrbox" style="display:none"></div>' +
      '<div id="waAdd" style="display:none">' +
      '<div class="hr"></div><b class="small">Añadir otra línea</b>' +
      '<p class="small muted">El <b>mismo</b> agente atiende la nueva línea: la misma ' +
      'personalidad, las mismas instrucciones, la misma memoria. Sólo cambia el número por ' +
      'el que le escriben.</p>' +
      '<label class="field"><span class="lab">Cómo la vas a llamar ' +
      '<span class="hint">ej: Ventas, Soporte, Citas</span></span>' +
      '<input type="text" id="nmLabel" placeholder="Ventas"></label>' +
      '<label class="field"><span class="lab">Quién puede escribirle ' +
      '<span class="hint">números con código de país, separados por comas. Déjalo vacío si ' +
      'es una línea de clientes abierta</span></span>' +
      '<input type="text" id="nmUsers" placeholder="5215512345678"></label>' +
      '<div class="row"><button class="btn btn-primary btn-sm" id="nmAdd">Añadir esta línea</button>' +
      '<span class="pill" id="nmPill" style="display:none"></span></div></div>' +
      chLine("waPill") +
      escalationBlock();
  }

  function eNumbers() {
    loadNumbers();
    var add = el("nmAdd");
    if (add) add.onclick = function () {
      var label = (el("nmLabel") || {}).value || "";
      if (!label.trim()) { toast("Ponle un nombre a la línea."); return; }
      runTest(add, el("nmPill"), function () {
        return api("numbers/add", { profile: targetProfile(), label: label,
                                    allowed_users: (el("nmUsers") || {}).value || "" });
      }, "Añadiendo…").then(function (r) {
        if (r && r.ok) {
          if (el("nmLabel")) el("nmLabel").value = "";
          if (el("nmUsers")) el("nmUsers").value = "";
          loadNumbers();
        }
      });
    };
    wireEscalation();
    loadGrouping();
    loadLimits();
  }

  function waStateRow(n) {
    var state = n.linked ? "ok" : (n.enabled ? "warn" : "off");
    var what = n.linked ? "Conectado" : (n.enabled ? "Falta escanear el QR" : "Sin conectar");
    var acts = '<button class="btn btn-soft btn-xs" data-wa="qr" data-slug="' + esc(n.slug) + '">' +
      (n.linked ? "Volver a vincular" : "Ver código QR") + '</button>';
    if (!n.main)
      acts += ' <button class="btn btn-soft btn-xs" data-wa="main" data-slug="' + esc(n.slug) +
        '" title="Desde esta línea saldrán los mensajes que el agente inicia por su cuenta">' +
        'Hacer principal</button>';
    if (!n.builtin)
      acts += ' <button class="btn btn-soft btn-xs" data-wa="del" data-slug="' + esc(n.slug) +
        '" style="color:var(--err)">Quitar</button>';
    return '<li>' + connDot(state) +
      '<b>' + esc(n.label) + '</b>' +
      (n.main ? ' <span class="badge">principal</span>' : '') +
      '<span class="muted small cdet">' + esc(what) +
      ' · <span class="mono">' + esc(n.slug) + '</span></span>' +
      '<div class="row" style="margin-top:6px">' + acts + '</div></li>';
  }

  function paintNumbers(snap) {
    var box = el("waState");
    if (!box) return;
    var wa = (snap || {}).whatsapp;
    if (!wa) { box.innerHTML = '<span class="muted small">No pude comprobarlo.</span>'; return; }
    var head = '<div class="row" style="justify-content:space-between;align-items:flex-start">' +
      '<div><b>' + esc(wa.detail || "") + '</b>' +
      (wa.receipts && wa.receipts !== "applied"
        ? '<div class="small" style="color:var(--warn)">No puedo confirmar entregas todavía ' +
          '(' + esc(wa.receipts) + '). El agente no dirá que un mensaje llegó si no puede ' +
          'probarlo.</div>'
        : '') + '</div></div>';
    if (!wa.count || !(wa.numbers || []).length) {
      box.innerHTML = head;
    } else {
      box.innerHTML = head + '<ul class="connlist walist">' +
        wa.numbers.map(waStateRow).join("") + '</ul>' +
        (wa.can_add ? "" : '<div class="small muted">Has llegado al máximo de ' +
          esc(wa.max) + ' líneas por agente. Cada una mantiene su propia sesión de WhatsApp ' +
          'abierta, y en un equipo normal más de eso empieza a perder conexión.</div>');
    }
    var addBox = el("waAdd");
    if (addBox) addBox.style.display = wa.can_add ? "" : "none";
    Array.prototype.forEach.call(box.querySelectorAll("[data-wa]"), function (b) {
      b.onclick = function () { waAction(b.getAttribute("data-wa"), b.getAttribute("data-slug"), b); };
    });
  }

  function loadNumbers() {
    api("connections/status", { profile: targetProfile(), fast: true })
      .then(paintNumbers).catch(function () { paintNumbers(null); });
  }

  function waAction(act, slug, btn) {
    var prof = targetProfile();
    if (act === "qr") { showQr(prof, slug); return; }
    if (act === "main") {
      runTest(btn, el("waPill"), function () {
        return api("numbers/main", { profile: prof, slug: slug });
      }, "Guardando…").then(loadNumbers);
      return;
    }
    if (act === "del") {
      if (!confirm("¿Quitar esta línea del agente?\n\nEl teléfono queda vinculado: si la " +
                   "vuelves a añadir no hace falta escanear otra vez.")) return;
      runTest(btn, el("waPill"), function () {
        return api("numbers/remove", { profile: prof, slug: slug });
      }, "Quitando…").then(loadNumbers);
    }
  }

  // The QR of ONE line. Naming the line matters: with several numbers, "the newest log"
  // is whichever bridge last spoke, and pairing the wrong phone to the wrong line is a
  // mistake nobody notices until a customer writes to the wrong business.
  function showQr(prof, slug) {
    var box = el("waQrBox");
    if (!box) return;
    box.style.display = "";
    box.innerHTML = '<span class="muted small">Pidiendo el código…</span>';
    var tries = 0;
    (function poll() {
      api("channel/whatsapp-qr", { profile: prof, number: slug }).then(function (r) {
        if (r && r.connected) {
          box.innerHTML = '<div class="callout">✅ Esta línea ya está conectada.</div>';
          loadNumbers(); return;
        }
        if (r && r.qr) {
          box.innerHTML = '<div class="small muted">En tu teléfono: WhatsApp → Ajustes → ' +
            '<b>Dispositivos vinculados</b> → Vincular un dispositivo. Escanea esto:</div>' +
            '<pre class="qr">' + esc(r.qr) + '</pre>' +
            '<div class="small muted">El código caduca; si no te da tiempo, vuelve a pulsar ' +
            '«Ver código QR».</div>';
          if (++tries < 40) setTimeout(poll, 3000);   // keep watching for the connect
          return;
        }
        box.innerHTML = '<div class="small muted">' + esc((r && r.detail) || "Esperando…") + '</div>';
        if (++tries < 20) setTimeout(poll, 2500);
      }).catch(function () {
        box.innerHTML = '<div class="small muted">No pude leer el código.</div>';
      });
    })();
  }

  // When should a WhatsApp conversation reach the OWNER? Extracted so the setup step and
  // the console's WhatsApp page show the same thing: two copies of a form that writes the
  // same preferences is two forms that will disagree after the next edit.
  function escalationBlock() {
    return '' +
      '<div class="hr"></div><b class="small">🔔 Avísame cuando un cliente necesite a una persona</b>' +
      '<p class="small muted">Tu agente atiende WhatsApp solo. Cuando pase algo que te toca a ' +
      'ti, te escribe <b>por Telegram</b>. Tú eliges cuándo.</p>' +
      '<label class="row" style="gap:8px;align-items:center;margin:6px 0">' +
      '<input type="checkbox" id="escOn"> <span>Sí, avísame por Telegram</span></label>' +
      '<div id="escBody" style="display:none">' +
      '<div id="escWarn"></div>' +
      '<div class="small muted" style="margin:8px 0 4px">Marca los motivos por los que quieres que te avise:</div>' +
      '<div id="escList"></div>' +
      '<div class="hr"></div><b class="small">¿Falta alguno? Añádelo con tus palabras</b>' +
      '<p class="small muted">Describe cuándo debe avisarte, como se lo explicarías a alguien ' +
      'nuevo. Tu agente usa esa descripción para reconocerlo.</p>' +
      '<label class="field" style="margin-top:8px"><span class="lab">Nombre corto ' +
      '<span class="hint">ej: Pide cita urgente</span></span>' +
      '<input type="text" id="escNewLabel" placeholder="Pide cita urgente"></label>' +
      '<label class="field"><span class="lab">¿Cuándo debe avisarte? ' +
      '<span class="hint">una o dos frases</span></span>' +
      '<textarea id="escNewDesc" rows="2" placeholder="Cuando el paciente pide una cita para hoy o mañana, o dice que no puede esperar."></textarea></label>' +
      '<label class="field"><span class="lab">Importancia</span>' +
      '<select id="escNewPri"><option value="alta">Alta — avísame en cuanto pase</option>' +
      '<option value="media">Media — puede esperar un poco</option></select></label>' +
      '<div class="row"><button class="btn btn-soft btn-sm" id="escAdd">Añadir motivo</button></div>' +
      '<div class="row" style="margin-top:10px"><button class="btn btn-primary btn-sm" id="escSave">Guardar avisos</button></div>' +
      '</div>' +                     // closes #escBody, opened above
      chLine("escPill");
  }


  // Extracted from eChannels so the setup step and the console's WhatsApp page wire the
  // SAME form. Two copies of a form that writes one preferences file is two copies that
  // disagree the first time either is edited - and this one decides whether a client is
  // told a person was alerted, so disagreeing is expensive.
  //
  // Every el() call is guarded because both callers render only part of this: the panel
  // that has no #escList simply does not load the catalogue.
  function wireEscalation() {
    var prof = targetProfile();
  // Server-owned state, deliberately: the escalation script reads the same file, so the
  // browser must not keep its own idea of what is switched on.
  var escPill = el("escPill");
  var ESC = { catalog: [], enabled: false, reasons: [], custom: [], ready: true, detail: "" };
  var escSeq = 0;

  function escRow(item, isCustom) {
    var on = ESC.reasons.indexOf(item.key) >= 0;
    return '<label class="row" style="gap:8px;align-items:flex-start;padding:6px 0;' +
      'border-bottom:1px solid var(--line-2)">' +
      '<input type="checkbox" data-esc="' + esc(item.key) + '"' + (on ? " checked" : "") + '>' +
      '<span class="grow"><b class="small">' + esc(item.label) + '</b>' +
      (item.priority === "alta" ? ' <span class="chip">urgente</span>' : "") +
      (isCustom ? ' <span class="chip">tuyo</span>' : "") +
      '<br><span class="muted small">' + esc(item.description || "") + '</span></span>' +
      (isCustom ? '<button class="btn btn-ghost btn-sm" data-escdel="' + esc(item.key) +
        '" title="Quitar">✕</button>' : "") + '</label>';
  }

  function paintEsc() {
    var body = el("escBody"), list = el("escList"), warn = el("escWarn");
    if (el("escOn")) el("escOn").checked = !!ESC.enabled;
    if (body) body.style.display = ESC.enabled ? "block" : "none";
    if (warn) {
      warn.innerHTML = ESC.ready ? "" :
        '<div class="callout small">⚠️ ' + esc(ESC.detail || "") + '</div>';
    }
    if (!list) return;
    list.innerHTML = ESC.catalog.map(function (c) { return escRow(c, false); })
      .concat(ESC.custom.map(function (c) { return escRow(c, true); })).join("");
    Array.prototype.forEach.call(list.querySelectorAll("[data-esc]"), function (cb) {
      cb.onchange = function () {
        var k = cb.getAttribute("data-esc"), i = ESC.reasons.indexOf(k);
        if (cb.checked && i < 0) ESC.reasons.push(k);
        if (!cb.checked && i >= 0) ESC.reasons.splice(i, 1);
      };
    });
    Array.prototype.forEach.call(list.querySelectorAll("[data-escdel]"), function (b) {
      b.onclick = function (e2) {
        e2.preventDefault();
        var k = b.getAttribute("data-escdel");
        ESC.custom = ESC.custom.filter(function (c) { return c.key !== k; });
        ESC.reasons = ESC.reasons.filter(function (r) { return r !== k; });
        paintEsc();
      };
    });
  }

  function loadEsc() {
    api("channel/escalation-get", { profile: prof }).then(function (r) {
      if (!r || !r.ok) return;
      ESC.catalog = r.catalog || [];
      ESC.custom = (r.prefs && r.prefs.custom) || [];
      ESC.reasons = (r.prefs && r.prefs.reasons) || [];
      ESC.enabled = !!(r.prefs && r.prefs.enabled);
      ESC.ready = !!r.telegram_ready;
      ESC.detail = r.telegram_detail || "";
      paintEsc();
    });
  }

  if (el("escOn")) el("escOn").onchange = function () {
    ESC.enabled = this.checked;
    paintEsc();
  };

  if (el("escAdd")) el("escAdd").onclick = function () {
    var lab = (el("escNewLabel") || {}).value || "";
    var desc = (el("escNewDesc") || {}).value || "";
    var pri = (el("escNewPri") || {}).value || "media";
    if (!lab.trim() || !desc.trim()) {
      toast("Ponle un nombre y describe cuándo debe avisarte.");
      return;
    }
    // A provisional key so the checkbox has something to hang on; the server assigns
    // the real one when it saves, and loadEsc() replaces this with it.
    var key = "nuevo_" + (++escSeq);
    ESC.custom.push({ key: key, label: lab.trim(), description: desc.trim(), priority: pri });
    ESC.reasons.push(key);
    el("escNewLabel").value = ""; el("escNewDesc").value = "";
    paintEsc();
  };

  if (el("escSave")) el("escSave").onclick = function () {
    escPill.style.display = "inline-flex";
    var custom = ESC.custom.map(function (c) {
      return { key: (String(c.key).indexOf("nuevo_") === 0 ? "" : c.key),
               label: c.label, description: c.description, priority: c.priority,
               selected: ESC.reasons.indexOf(c.key) >= 0 };
    });
    var builtin = ESC.reasons.filter(function (k) {
      return ESC.catalog.some(function (c) { return c.key === k; });
    });
    runTest(this, escPill, function () {
      return api("channel/escalation-save",
                 { profile: targetProfile(), enabled: ESC.enabled, reasons: builtin, custom: custom });
    }, "Guardando…").then(function () { loadEsc(); });
  };

  if (el("escList")) loadEsc();
  }

  // WhatsApp — connect, show the QR HERE, then lock it to the owner's number
  function secWhatsApp() {
    return '' +
      '<details><summary>💬 WhatsApp</summary>' +
      '<p class="small muted">1) Pulsa «Conectar». 2) Aparecerá aquí un código QR. ' +
      '3) En tu teléfono: WhatsApp → Ajustes → <b>Dispositivos vinculados</b> → Vincular. ' +
      'No necesitas terminal.</p>' +
      '<div class="row"><button class="btn btn-primary btn-sm" id="waPair">Conectar WhatsApp</button>' +
      '<button class="btn btn-soft btn-sm" id="waQr">Ver código QR</button>' +
      '<button class="btn btn-soft btn-sm" id="waCloud">Usar WhatsApp Business (Cloud)</button></div>' +
      '<div id="waQrBox" style="display:none;margin-top:10px"></div>' +
      '<div class="hr"></div><b class="small">Quién puede darle órdenes (obligatorio)</b>' +
      '<label class="field" style="margin-top:8px"><span class="lab">Tu número con código de país ' +
      '<span class="hint">ej: 5215512345678</span></span>' +
      '<input type="text" id="waUsers" placeholder="5215512345678" value="' + esc(S.wa_users || "") + '"></label>' +
      '<div class="row"><button class="btn btn-soft btn-sm" id="waSave">Guardar y bloquear a mi número</button></div>' +
      chLine("waPill") +

      escalationBlock() +
      '</details>';
  }

  // Google Workspace: Gmail (native email platform) + Google Chat
  function secGoogle() {
    return '' +
      '<details><summary>🟦 Google Workspace (Gmail y Google Chat)</summary>' +
      '<p class="small muted">Conecta tu cuenta de Google para que tu agente <b>reciba y responda ' +
      'correos</b>, y opcionalmente hable por Google Chat. Usa una <b>contraseña de aplicación</b>, ' +
      'nunca tu contraseña normal.</p>' +
      '<b class="small">📧 Gmail / Workspace (correo)</b>' +
      '<label class="field" style="margin-top:8px"><span class="lab">Proveedor</span>' +
      '<select id="gwProv">' + Object.keys(META.google_presets || {}).map(function (k) {
        var o = META.google_presets[k];
        return '<option value="' + k + '"' + (S.gw_prov === k ? " selected" : "") + '>' + esc(o.label) + '</option>';
      }).join("") + '</select></label>' +
      '<div id="gwNote" class="callout small" style="margin:0 0 12px"></div>' +
      '<label class="field"><span class="lab">Tu correo</span>' +
      '<input type="text" id="gwAddr" placeholder="tu@empresa.com" value="' + esc(S.gw_addr || "") + '"></label>' +
      '<label class="field"><span class="lab">Contraseña de aplicación</span>' +
      '<input type="password" id="gwPass"></label>' +
      '<div class="row"><label class="field grow"><span class="lab">SMTP (salida)</span>' +
      '<input type="text" id="gwSmtp" value="' + esc(S.gw_smtp || "") + '"></label>' +
      '<label class="field grow"><span class="lab">IMAP (entrada)</span>' +
      '<input type="text" id="gwImap" value="' + esc(S.gw_imap || "") + '"></label></div>' +
      '<label class="field"><span class="lab">Correos que pueden darle órdenes (obligatorio)' +
      '<span class="hint"> — al menos el tuyo; los demás solo reciben respuestas</span></span>' +
      '<input type="text" id="gwUsers" placeholder="tu@empresa.com, jefe@empresa.com" value="' + esc(S.gw_users || "") + '"></label>' +
      '<div class="row"><button class="btn btn-primary btn-sm" id="gwSave">Conectar correo</button></div>' +
      '<div class="hr"></div><b class="small">💬 Google Chat (opcional, avanzado)</b>' +
      '<p class="small muted">Necesita un archivo JSON de «cuenta de servicio» de Google Cloud.</p>' +
      '<label class="field"><span class="lab">Ruta del JSON</span>' +
      '<input type="text" id="gcJson" placeholder="C:\ruta\service-account.json"></label>' +
      '<label class="field"><span class="lab">Correos permitidos</span>' +
      '<input type="text" id="gcUsers" placeholder="tu@empresa.com"></label>' +
      '<div class="row"><button class="btn btn-soft btn-sm" id="gcSave">Conectar Google Chat</button></div>' +
      chLine("gwPill") + '</details>';
  }

  // Slack
  function secSlack() {
    return '' +
      '<details><summary>🟣 Slack</summary>' +
      '<p class="small muted">Genera el manifest, crea la app en ' +
      '<a href="https://api.slack.com/apps" target="_blank" rel="noopener noreferrer">api.slack.com/apps</a> ' +
      '(«From an app manifest»), y termina la configuración en la terminal.</p>' +
      '<div class="row"><button class="btn btn-soft btn-sm" id="slackMan">Ver manifest</button>' +
      '<button class="btn btn-soft btn-sm" id="slackSetup">Configurar en terminal</button></div>' +
      '<div id="slackManWrap" style="display:none;margin-top:10px"><pre id="slackManTxt"></pre></div>' +
      chLine("slackPill") + '</details>';
  }

  // Webhook / Google Chat
  function secWebhook() {
    return '' +
      '<details><summary>🔗 Webhook / Google Chat</summary>' +
      '<p class="small muted">Crea una ruta <code>/webhooks/&lt;nombre&gt;</code> que activa al ' +
      'agente cuando llega un evento (Google Chat, Zapier, GitHub, lo que sea).</p>' +
      '<label class="field"><span class="lab">Nombre de la ruta</span>' +
      '<input type="text" id="whName" placeholder="ej: gchat" value="' + esc(S.wh_name || "") + '"></label>' +
      '<label class="field"><span class="lab">¿Qué hace? (opcional)</span>' +
      '<input type="text" id="whDesc" placeholder="Avisos desde Google Chat" value="' + esc(S.wh_desc || "") + '"></label>' +
      '<div class="row"><button class="btn btn-soft btn-sm" id="whAdd">Crear webhook</button>' +
      '<button class="btn btn-soft btn-sm" id="whTest">Probar</button></div>' +
      chLine("whPill") + '</details>';
  }

  // Email (SMTP)
  function secSmtp() {
    var smtpOpts = (META.smtp_providers || []).map(function (p) {
      return '<option value="' + p.id + '"' + (S.smtp.provider === p.id ? " selected" : "") +
        '>' + esc(p.label) + '</option>';
    }).join("");
    return '' +
      '<details><summary>✉️ Correo (SMTP)</summary>' +
      '<p class="small muted">Dale a tu agente la capacidad de enviar correos. Elige tu proveedor ' +
      'y usa una <b>contraseña de aplicación</b> (no tu contraseña normal).</p>' +
      '<label class="field"><span class="lab">Proveedor</span>' +
      '<select id="smtpProv">' + smtpOpts + '</select></label>' +
      '<div id="smtpNote" class="callout small" style="margin:0 0 12px"></div>' +
      '<div class="row"><label class="field grow"><span class="lab">Servidor (host)</span>' +
      '<input type="text" id="smtpHost" value="' + esc(S.smtp.host || "") + '"></label>' +
      '<label class="field" style="width:110px"><span class="lab">Puerto</span>' +
      '<input type="text" id="smtpPort" value="' + esc(S.smtp.port || 587) + '"></label></div>' +
      '<label class="field"><span class="lab">Tu correo (usuario)</span>' +
      '<input type="text" id="smtpUser" value="' + esc(S.smtp.user || "") + '"></label>' +
      '<label class="field"><span class="lab">Contraseña de aplicación</span>' +
      '<input type="password" id="smtpPass" value="' + esc(S.smtp.password || "") + '"></label>' +
      '<label class="field"><span class="lab">Enviar prueba a</span>' +
      '<input type="text" id="smtpTo" placeholder="tu-otro-correo@ejemplo.com" value="' + esc(S.smtp.to_addr || "") + '"></label>' +
      '<div class="row"><button class="btn btn-soft btn-sm" id="smtpTest">Enviar prueba</button>' +
      '<button class="btn btn-primary btn-sm" id="smtpSave">Guardar en el agente</button></div>' +
      chLine("smtpPill") + '</details>';
  }

  // The long-term memory, seen from the owner's side: can HE open it?
  // ── the GitHub backup ─────────────────────────────────────────────────────
  // The first thing in Olivaw that sends an agent's files to a third party, so the page says
  // first what never leaves, and every agent starts OFF. The login is GitHub's own: a short
  // code typed on github.com (with a pasted token as the fallback), and the token is kept in
  // this computer's keystore, never on this page. See wizard/github_backup.py.
  var BK = { st: null, flow: null, timer: null, watch: null };

  // ── Olivaw HQ: enrolment, the three switches, what left ─────────────────
  var HQ = { st: null };

  function secHq() {
    return '<div class="card pad" id="hqBox"><span class="muted small">Comprobando…</span></div>' +
      '<div id="hqMore"></div>';
  }

  function eHq() { loadHq(); }

  function loadHq() {
    if (!el("hqBox")) return;
    api("hq/status", {}).then(function (st) {
      if (!st || !st.ok) {
        el("hqBox").innerHTML = '<span class="muted small">No pude leer el estado de Olivaw HQ.</span>';
        return;
      }
      HQ.st = st;
      if (st.enrolled) hqPaintEnrolled(st); else hqPaintEnroll(st);
    }).catch(function () {});
  }

  function hqWhen(t) {
    if (!t) return "nunca";
    try { return new Date(t * 1000).toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short" }); }
    catch (e) { return ""; }
  }

  function hqList(items) {
    return '<ul class="small" style="margin:6px 0 0 18px;padding:0">' +
      items.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join("") + '</ul>';
  }

  function hqPaintEnroll(st) {
    el("hqMore").innerHTML = "";
    el("hqBox").innerHTML =
      '<p style="margin-top:0">Si Olivaw HQ te acompaña, te dieron un <b>código de 10 ' +
      'letras y números</b>. Escríbelo aquí para conectar esta computadora.</p>' +
      '<p class="small muted">Al conectar sólo se envía la versión de Olivaw y el sistema ' +
      'operativo. Quién eres, HQ ya lo sabe por el código. Después <b>todo empieza ' +
      'apagado</b>: tú decides qué se comparte y qué puede hacer HQ.</p>' +
      '<label class="field"><span class="lab">Código de Olivaw HQ</span>' +
      '<input type="text" id="hqCode" autocomplete="off" placeholder="ABCDE-23456" ' +
      'style="text-transform:uppercase;max-width:220px"></label>' +
      '<button class="btn btn-primary" id="hqEnroll">Conectar con Olivaw HQ</button> ' +
      '<span class="pill" id="hqPill" style="display:none"></span>';
    el("hqEnroll").onclick = function () {
      var p = el("hqPill");
      p.style.display = "inline-flex";
      runTest(el("hqEnroll"), p, function () {
        return api("hq/enroll", { code: el("hqCode").value });
      }, "Conectando…").then(function (r) { if (r && r.ok) loadHq(); });
    };
  }

  function hqSwitch(key, on, title, body) {
    return '<li style="display:block;padding:12px 0;border-bottom:1px solid var(--line-2)">' +
      '<label class="row" style="align-items:center;gap:10px;cursor:pointer">' +
      '<input type="checkbox" data-hqc="' + key + '"' + (on ? " checked" : "") + '>' +
      '<b class="grow">' + title + '</b></label>' +
      '<div class="small muted" style="margin:4px 0 0 26px">' + body + '</div></li>';
  }

  function hqPaintEnrolled(st) {
    var c = st.consent || {}, cat = st.catalog || {};
    var sync = st.last_error
      ? '<span class="small" style="color:var(--err)">' + esc(st.last_error) + '</span>'
      : '<span class="small muted">Última conexión: ' + esc(hqWhen(st.last_hello)) + '</span>';
    var pre = (cat.preapprovable || []).map(function (p) {
      var on = (c.preapproved || []).indexOf(p.id) >= 0;
      return '<label class="row" style="gap:8px;align-items:center;margin:4px 0">' +
        '<input type="checkbox" data-hqpre="' + esc(p.id) + '"' + (on ? " checked" : "") +
        (c.support_fix ? "" : " disabled") + '>' + esc(p.label) + '</label>';
    }).join("");
    el("hqBox").innerHTML =
      '<div class="row" style="align-items:center">' + connDot(st.last_error ? "warn" : "ok") +
      '<div class="grow">Conectado a <b>Olivaw HQ</b><div>' + sync + '</div></div></div>' +
      '<ul style="list-style:none;margin:10px 0 0;padding:0">' +
      hqSwitch("reports", c.reports, "Informe semanal de uso",
        'Una vez por semana, para que HQ te recomiende cómo sacarle más provecho. Lleva:' +
        hqList(cat.report || []) + '<div style="margin-top:6px"><b>Nunca lleva:</b> ' +
        esc((cat.report_never || []).join(", ").toLowerCase()) + '. Antes de enviarse, cada ' +
        'informe queda guardado aquí abajo para que lo leas.</div>' +
        (st.last_report_period ? '<div style="margin-top:6px">Último informe enviado: <b>' +
          esc(st.last_report_period) + '</b> (' + esc(hqWhen(st.last_report_at)) + ').</div>' :
          '<div style="margin-top:6px">Se envía los lunes por la mañana, con la semana anterior.</div>') +
        '<button class="btn btn-soft btn-xs" id="hqPreview" style="margin-top:8px">Ver el informe ' +
        'de esta semana</button> <button class="btn btn-soft btn-xs" id="hqSummarize" ' +
        'style="margin-top:8px">Pedir a mi agente el resumen de la semana</button><pre class="small mono" id="hqPreviewOut" style="display:none;' +
        'white-space:pre-wrap;max-height:360px;overflow:auto;margin-top:8px"></pre>') +
      hqSwitch("support_read", c.support_read, "Soporte: puede ver",
        'El agente de soporte de HQ puede ver el estado de tus agentes y canales, tus ajustes ' +
        'y los registros de Olivaw, siempre <b>sin contraseñas ni tokens</b>. Así puede ' +
        'responder tus dudas y avisarte de un problema antes de que lo notes.') +
      hqSwitch("support_fix", c.support_fix, "Soporte: puede arreglar",
        'Lo que marques aquí lo arregla <b>sin preguntarte</b>, y te avisa por Telegram ' +
        'cuando lo hace:<div style="margin:6px 0">' + pre + '</div>' +
        '<b>Siempre te pide permiso antes de:</b>' + hqList(cat.always_asks || []) +
        '<div style="margin-top:6px"><b>Nunca puede:</b></div>' + hqList(cat.never || [])) +
      '</ul><span class="pill" id="hqPill" style="display:none;margin-top:10px"></span>' +
      '<p class="small muted" style="margin-top:12px">Con <b>Soporte: puede ver</b>, Olivaw ' +
      'mantiene una línea con HQ (sale de tu computadora; nada entra sin ella). Lo que el ' +
      'soporte arregle sin preguntarte te llega por Telegram; lo demás te lo pide aquí abajo, ' +
      'y cada cambio de ajuste se puede deshacer.</p>';
    var showReport = function (summarize) {
      var out = el("hqPreviewOut");
      out.style.display = "block";
      out.textContent = summarize ? "Tu agente está leyendo la semana, aquí en tu computadora " +
        "(tarda un minuto o dos)…" : "Contando…";
      api("hq/report/preview", { summarize: !!summarize }).then(function (r) {
        out.textContent = r && r.ok ? JSON.stringify(r.report, null, 2) : "No pude contarlo.";
      }).catch(function () { out.textContent = "No pude contarlo."; });
    };
    el("hqPreview").onclick = function () { showReport(false); };
    el("hqSummarize").onclick = function () { showReport(true); };
    var save = function (body) {
      var p = el("hqPill");
      p.style.display = "inline-flex";
      runTest(null, p, function () { return api("hq/consent", body); }, "Guardando…")
        .then(function (r) { if (r && r.ok) setTimeout(loadHq, 600); });
    };
    Array.prototype.forEach.call(document.querySelectorAll("[data-hqc]"), function (cb) {
      cb.onchange = function () {
        var b = {};
        b[cb.getAttribute("data-hqc")] = cb.checked;
        save(b);
      };
    });
    Array.prototype.forEach.call(document.querySelectorAll("[data-hqpre]"), function (cb) {
      cb.onchange = function () {
        var ids = [];
        Array.prototype.forEach.call(document.querySelectorAll("[data-hqpre]"), function (x) {
          if (x.checked) ids.push(x.getAttribute("data-hqpre"));
        });
        save({ preapproved: ids });
      };
    });
    hqPaintMore();
  }

  function hqRecs(st) {
    var recs = st.recommendations || [];
    if (!recs.length) return '';
    var lab = { interesa: "Te interesó", no: "No te interesó", hecha: "Ya la hiciste" };
    return '<h2>Recomendaciones de Olivaw HQ</h2>' + recs.map(function (r) {
      return '<div class="card pad" style="margin-bottom:10px"><b>' + esc(r.title) + '</b>' +
        '<div class="small" style="white-space:pre-wrap;margin:6px 0">' + esc(r.body) + '</div>' +
        (r.answer ? '<span class="pill ok">' + esc(lab[r.answer] || r.answer) + '</span>' :
          '<button class="btn btn-primary btn-xs" data-hqrec="' + esc(r.id) + '" data-a="interesa">' +
          'Me interesa</button> <button class="btn btn-soft btn-xs" data-hqrec="' + esc(r.id) +
          '" data-a="hecha">Ya lo hago</button> <button class="btn btn-soft btn-xs" ' +
          'data-hqrec="' + esc(r.id) + '" data-a="no">No, gracias</button>') + '</div>';
    }).join("");
  }

  function hqHelp() {
    return '<h2>Pedir ayuda a Olivaw HQ</h2>' +
      '<div class="card pad"><div id="hqLine" class="small muted" style="margin-bottom:8px"></div>' +
      '<label class="field"><span class="lab">¿En qué te ayudamos?</span>' +
      '<textarea id="hqAsk" rows="3" placeholder="Por ejemplo: mi agente no contesta en ' +
      'Telegram desde ayer"></textarea></label>' +
      '<button class="btn btn-primary btn-sm" id="hqAskSend">Enviar a Olivaw HQ</button> ' +
      '<span class="pill" id="hqAskPill" style="display:none"></span>' +
      '<div class="small" style="margin-top:10px">¿Prefieres Telegram? ' +
      '<button class="btn btn-soft btn-xs" id="hqTg">Hablar con soporte por Telegram</button> ' +
      '<span class="pill" id="hqTgPill" style="display:none"></span>' +
      '<div id="hqTgLink" style="margin-top:6px"></div></div>' +
      '<div id="hqTickets" style="margin-top:12px"></div></div>' +
      '<div id="hqApprovals"></div>' +
      '<h2>Lo que hizo soporte en esta computadora</h2>' +
      '<div class="card pad" id="hqDid"><span class="muted small">Leyendo…</span></div>' +
      '<div id="hqChanges"></div>';
  }

  function hqPaintSupport() {
    if (!el("hqTickets")) return;
    api("hq/support/state", {}).then(function (r) {
      if (!r || !r.ok) return;
      var c = (HQ.st && HQ.st.consent) || {};
      var line = r.line || {};
      el("hqLine").innerHTML = !c.support_read
        ? 'El soporte no puede ver esta computadora (interruptor apagado). Tus preguntas ' +
          'igual llegan a Olivaw HQ.'
        : line.connected ? connDot("ok") + ' Línea de soporte conectada desde ' +
          esc(hqWhen(line.since)) + '.'
        : connDot("warn") + ' Línea de soporte desconectada' +
          (line.error ? ' (' + esc(line.error) + ')' : '') + '. Se reconecta sola.';
      var who = { cliente: "Tú", hq: "Olivaw HQ" };
      el("hqTickets").innerHTML = (r.tickets || []).map(function (t) {
        return '<details style="margin:6px 0"' + (t.status === "respondido" ? " open" : "") +
          '><summary><b>' + esc(t.subject || "Consulta") + '</b> <span class="small muted">· ' +
          esc(t.status || "") + '</span></summary>' +
          (t.messages || []).map(function (m) {
            return '<div class="small" style="margin:6px 0 6px 12px;white-space:pre-wrap"><b>' +
              esc(who[m.who] || m.who) + ':</b> ' + esc(m.text) + '</div>';
          }).join("") +
          // «¿Te ayudó?» once HQ has answered: a yes teaches its support agent.
          ((t.messages || []).some(function (m) { return m.who === "hq"; })
            ? (t.rated === undefined || t.rated === null
               ? '<div class="small row" style="gap:6px;margin:4px 0 6px 12px">¿Te ayudó? ' +
                 '<button class="btn btn-ghost btn-xs" data-hqrate="' + esc(t.id) +
                 '" data-yes="1">👍 Sí</button><button class="btn btn-ghost btn-xs" ' +
                 'data-hqrate="' + esc(t.id) + '" data-yes="0">👎 No</button></div>'
               : '<div class="small muted" style="margin:4px 0 6px 12px">' +
                 (t.rated ? "👍 Te ayudó." : "👎 No te ayudó: una persona lo revisa.") + '</div>')
            : '') +
          '<div class="row" style="gap:6px;margin-left:12px"><input type="text" class="grow" ' +
          'data-hqrt="' + esc(t.id) + '" placeholder="Responder…"><button class="btn btn-soft ' +
          'btn-xs" data-hqrs="' + esc(t.id) + '">Enviar</button></div></details>';
      }).join("");
      Array.prototype.forEach.call(document.querySelectorAll("[data-hqrate]"), function (b) {
        b.onclick = function () {
          b.disabled = true;
          api("hq/support/rate", { ticket: b.getAttribute("data-hqrate"),
                                   helped: b.getAttribute("data-yes") === "1" })
            .then(function (x) { toast((x && x.detail) || "Listo"); hqPaintSupport(); });
        };
      });
      Array.prototype.forEach.call(document.querySelectorAll("[data-hqrs]"), function (b) {
        b.onclick = function () {
          var id = b.getAttribute("data-hqrs");
          var inp = document.querySelector('[data-hqrt="' + id + '"]');
          b.disabled = true;
          api("hq/support/reply", { ticket: id, text: inp.value }).then(hqPaintSupport);
        };
      });
      var pend = (r.approvals || []).filter(function (a) { return a.status === "pendiente"; });
      el("hqApprovals").innerHTML = pend.length ? '<h2>Olivaw HQ te pide permiso</h2>' +
        pend.map(function (a) {
          return '<div class="card pad" style="margin-bottom:10px;border-left:3px solid ' +
            'var(--warn,#f0b44c)"><b>' + esc(a.label) + '</b><div class="small muted" ' +
            'style="margin:4px 0 8px">Pedido ' + esc(hqWhen(a.at)) + '. Vence en 24 horas.</div>' +
            '<button class="btn btn-primary btn-xs" data-hqap="' + esc(a.id) + '" data-yes="1">' +
            'Permitir</button> <button class="btn btn-soft btn-xs" data-hqap="' + esc(a.id) +
            '" data-yes="0">No permitir</button> <span class="pill" data-hqapp="' + esc(a.id) +
            '" style="display:none"></span></div>';
        }).join("") : "";
      Array.prototype.forEach.call(document.querySelectorAll("[data-hqap]"), function (b) {
        b.onclick = function () {
          var id = b.getAttribute("data-hqap");
          var p = document.querySelector('[data-hqapp="' + id + '"]');
          p.style.display = "inline-flex";
          runTest(b, p, function () {
            return api("hq/support/decide", { id: id, yes: b.getAttribute("data-yes") === "1" });
          }, "Aplicando…").then(function () { setTimeout(hqPaintSupport, 1200); });
        };
      });
      var ch = (r.changes || []).filter(function (c) { return c.route === "set_setting"; });
      el("hqChanges").innerHTML = ch.length ? '<h2>Ajustes que cambió el soporte</h2>' +
        '<div class="card pad">' + ch.map(function (c) {
          return '<div class="row small" style="align-items:center;gap:8px;margin:4px 0">' +
            '<span class="grow">' + esc(hqWhen(c.at)) + ' · ' + esc((c.args || {}).clave) +
            ' (' + esc((c.args || {}).agente || "") + '): ' + esc(String(c.old)) + ' → ' +
            esc(String(c.new)) + '</span>' + (c.undone ? '<span class="pill">Deshecho</span>' :
            '<button class="btn btn-soft btn-xs" data-hqundo="' + esc(c.id) + '">Deshacer</button>') +
            '</div>';
        }).join("") + '</div>' : "";
      Array.prototype.forEach.call(document.querySelectorAll("[data-hqundo]"), function (b) {
        b.onclick = function () {
          b.disabled = true;
          api("hq/support/undo", { id: b.getAttribute("data-hqundo") }).then(hqPaintSupport);
        };
      });
      var did = r.history || [];
      el("hqDid").innerHTML = did.length ? did.map(function (h) {
        return '<div class="small" style="margin:3px 0">' + (h.ok ? "✓ " : "✕ ") +
          esc(hqWhen(h.t)) + ' · ' + esc(h.label || h.route) +
          (h.ok ? "" : ' <span class="muted">(' + esc(h.error || "") + ')</span>') + '</div>';
      }).join("") : '<span class="muted small">Nada todavía. Cada vez que el soporte mire ' +
        'algo, quedará anotado aquí.</span>';
    }).catch(function () {});
  }

  function hqPaintMore() {
    var box = el("hqMore");
    if (!box) return;
    box.innerHTML = hqRecs(HQ.st || {}) + hqHelp() +
      '<h2>Lo que ha salido hacia Olivaw HQ</h2>' +
      '<div class="card pad" id="hqSent"><span class="muted small">Leyendo…</span></div>' +
      '<h2>Desconectar</h2><div class="card pad">' +
      '<label class="row" style="gap:8px;align-items:center"><input type="checkbox" id="hqErase">' +
      'Pedir a Olivaw HQ que borre también todo lo que esta computadora le envió</label>' +
      '<button class="btn btn-soft btn-sm" id="hqLeave" style="margin-top:10px">' +
      'Desconectar de Olivaw HQ</button> <span class="pill" id="hqLeavePill" ' +
      'style="display:none"></span></div>';
    api("hq/sent", {}).then(function (r) {
      var rows = (r && r.sent) || [];
      el("hqSent").innerHTML = rows.length ? rows.map(function (x) {
        return '<details style="margin:4px 0"><summary class="small">' + esc(hqWhen(x.t)) +
          ' · <span class="mono">' + esc(x.to) + '</span></summary><pre class="small mono" ' +
          'style="white-space:pre-wrap;margin:6px 0">' + esc(JSON.stringify(x.body, null, 2)) +
          '</pre></details>';
      }).join("") : '<span class="muted small">Nada todavía.</span>';
    }).catch(function () {});
    Array.prototype.forEach.call(document.querySelectorAll("[data-hqrec]"), function (b) {
      b.onclick = function () {
        b.disabled = true;
        api("hq/recommendation/answer", { id: b.getAttribute("data-hqrec"),
                                            answer: b.getAttribute("data-a") })
          .then(function () { loadHq(); });
      };
    });
    el("hqAskSend").onclick = function () {
      var p = el("hqAskPill");
      p.style.display = "inline-flex";
      runTest(el("hqAskSend"), p, function () {
        return api("hq/support/ask", { text: el("hqAsk").value });
      }, "Enviando…").then(function (r) {
        if (r && r.ok) { el("hqAsk").value = ""; hqPaintSupport(); }
      });
    };
    el("hqTg").onclick = function () {
      var p = el("hqTgPill");
      p.style.display = "inline-flex";
      runTest(el("hqTg"), p, function () {
        return api("hq/support/telegram", {});
      }, "Preparando…").then(function (r) {
        if (r && r.ok && /^https:\/\/t\.me\//.test(r.link || "")) {
          el("hqTgLink").innerHTML = '<a class="btn btn-primary btn-xs" target="_blank" ' +
            'rel="noopener" href="' + esc(r.link) + '">Abrir el chat de soporte en Telegram</a>' +
            ' <span class="small muted">Toca Iniciar en Telegram. El enlace vale 30 minutos ' +
            'y conecta ese chat con tu Olivaw; puedes desconectarlo con /desconectar.</span>';
        }
      });
    };
    hqPaintSupport();
    el("hqLeave").onclick = function () {
      var force = el("hqLeave").getAttribute("data-force") === "1";
      if (!force && !confirm("¿Desconectar esta computadora de Olivaw HQ?")) return;
      var p = el("hqLeavePill");
      p.style.display = "inline-flex";
      runTest(el("hqLeave"), p, function () {
        return api("hq/leave", { erase: el("hqErase").checked, force: force });
      }, "Desconectando…").then(function (r) {
        if (r && r.needs_force) {
          el("hqLeave").setAttribute("data-force", "1");
          el("hqLeave").textContent = "Desconectar sólo esta computadora";
        } else if (r && r.ok) {
          setTimeout(loadHq, 900);
        }
      });
    };
  }

  // ── all of Olivaw in one folder (portable.py) ──────────────────────────────────
  var PORT = { timer: null };

  function secPortable() {
    return '<div class="card pad"><h3 style="margin-top:0">Hacer un respaldo</h3>' +
      '<label class="ptopt small">' +
      '<input type="radio" name="ptMode" value="completo" checked> <span><b>Completo</b> — ' +
      'para cambiarte de computadora o tenerlo por si acaso. Lleva todo: personalidad, ' +
      'memoria, conversaciones, rutinas, su carpeta de trabajo (con tu bóveda de Obsidian) y ' +
      'las llaves de sus canales. <b>Es privado:</b> guárdalo como guardarías tu ' +
      'computadora.</span></label>' +
      '<label class="ptopt small">' +
      '<input type="radio" name="ptMode" value="compartir"> <span><b>Para compartir</b> — ' +
      'sólo la receta de cada agente: quién es, sus habilidades, sus rutinas y sus notas de ' +
      'trabajo. Sin memoria, sin conversaciones, sin archivos y sin llaves.</span></label>' +
      '<div id="ptAgents" class="small" style="margin:10px 0"></div>' +
      '<div class="row" style="gap:8px;flex-wrap:wrap">' +
      '<button class="btn btn-primary btn-sm" id="ptExport">Hacer el respaldo</button>' +
      '<button class="btn btn-ghost btn-sm" id="ptOpenDest">Abrir la carpeta de respaldos</button>' +
      '</div><div id="ptDest" class="muted small" style="margin-top:6px"></div></div>' +
      '<div class="card pad" style="margin-top:14px"><h3 style="margin-top:0">Importar</h3>' +
      '<div class="small muted">Elige un respaldo de la lista, o pega la ruta de la carpeta ' +
      'si la copiaste a otro lugar.</div>' +
      '<div id="ptFound" style="margin:8px 0"></div>' +
      '<div class="row" style="gap:8px"><input type="text" id="ptPath" class="grow" placeholder="' +
      'C:\\Users\\…\\Olivaw respaldo 2026-12-17 0930">' +
      '<button class="btn btn-soft btn-sm" id="ptInspect">Revisar</button></div>' +
      '<div id="ptPlan" style="margin-top:10px"></div></div>' +
      '<div id="ptJob" style="margin-top:14px"></div>';
  }

  function ptJob(st) {
    var box = el("ptJob");
    if (!box) return;
    var j = st && st.job;
    if (!j) { box.innerHTML = ""; return; }
    if (j.running) {
      box.innerHTML = '<div class="callout small">⏳ ' + esc(j.step || "Trabajando…") +
        ' <span class="muted">Puedes seguir usando Olivaw mientras tanto.</span></div>';
      return;
    }
    clearInterval(PORT.timer); PORT.timer = null;
    if (!j.ok) {
      box.innerHTML = '<div class="callout err small">' + esc(j.detail || "No se pudo.") + '</div>';
      return;
    }
    var r = j.result || {};
    if (j.kind === "export") {
      var mb = Math.max(1, Math.round((r.bytes || 0) / 1048576));
      box.innerHTML = '<div class="callout small">✅ Listo: ' + (r.files || 0) +
        ' archivos, ' + mb + ' MB.<br><span class="mono">' + esc(r.path || "") + '</span>' +
        (r.skipped && r.skipped.length ? '<br><span class="muted">' + r.skipped.length +
          ' archivo(s) estaban en uso y no se copiaron; el resto está completo.</span>' : '') +
        '<div style="margin-top:8px"><button class="btn btn-soft btn-sm" id="ptOpenDone">' +
        'Abrir la carpeta</button></div></div>';
      var o = el("ptOpenDone");
      if (o) o.onclick = function () { api("portable/open", { path: r.path }); };
    } else {
      box.innerHTML = '<div class="callout small">✅ ' + esc(r.detail || "Importado.") +
        (r.agents || []).map(function (a) { return '<br>· ' + esc(a.name); }).join("") +
        (r.kind === "compartir" ? '<br>Conecta sus canales (Telegram, WhatsApp) en la ' +
          'página de cada uno.' : '<br>Si vienen de otra computadora, apaga Olivaw allá: ' +
          'dos computadoras con el mismo bot se roban los mensajes.') + '</div>';
    }
    loadPortable();
  }

  function pollPortable() {
    if (PORT.timer) return;
    PORT.timer = setInterval(function () {
      if (!el("ptJob")) { clearInterval(PORT.timer); PORT.timer = null; return; }
      api("portable/status", {}).then(ptJob);
    }, 1500);
  }

  function loadPortable() {
    api("portable/status", {}).then(function (st) {
      if (!el("ptAgents") || !st) return;
      el("ptDest").textContent = "Se guarda en: " + (st.dest || "");
      el("ptAgents").innerHTML = '<div class="muted" style="margin-bottom:4px">Agentes:</div>' +
        (st.agents || []).map(function (a) {
          return '<label style="margin-right:12px"><input type="checkbox" class="ptAg" ' +
            'value="' + esc(a.slug) + '" checked> ' + esc(a.name) + '</label>';
        }).join("");
      el("ptFound").innerHTML = (st.found || []).length
        ? st.found.map(function (f) {
            return '<div class="row small" style="gap:8px;margin:4px 0">' +
              '<button class="btn btn-ghost btn-sm ptPick" data-path="' + esc(f.path) +
              '">Elegir</button><span><b>' + esc(f.name) + '</b> <span class="muted">· ' +
              esc((f.agents || []).join(", ")) + '</span></span></div>';
          }).join("")
        : '<span class="muted small">Todavía no hay respaldos en la carpeta de siempre.</span>';
      Array.prototype.forEach.call(document.querySelectorAll(".ptPick"), function (b) {
        b.onclick = function () { el("ptPath").value = b.getAttribute("data-path"); inspectPortable(); };
      });
      ptJob(st);
      if (st.job && st.job.running) pollPortable();
    });
  }

  function inspectPortable() {
    var path = (el("ptPath").value || "").trim(), box = el("ptPlan");
    if (!path) return;
    box.innerHTML = '<span class="muted small">Revisando…</span>';
    api("portable/inspect", { path: path }).then(function (r) {
      if (!r || !r.ok) {
        box.innerHTML = '<div class="callout warn small">' + esc((r && r.detail) ||
          "No pude leer esa carpeta.") + '</div>';
        return;
      }
      var hasMain = (r.agents || []).some(function (a) { return a.slug === "default"; });
      box.innerHTML = '<div class="small"><b>' + (r.kind === "compartir"
        ? "Agentes para compartir" : "Respaldo completo") + '</b> del ' +
        esc(String(r.created || "").replace("T", " ").slice(0, 16)) + '</div>' +
        '<ul class="small" style="margin:6px 0 8px 18px;padding:0">' +
        (r.agents || []).map(function (a) {
          return '<li>' + esc(a.name || a.slug) + (a.slug === "default"
            ? ' <span class="muted">— entra como agente nuevo (o reemplaza al principal, abajo)</span>'
            : (a.renamed ? ' <span class="muted">— ya tienes uno con ese nombre: entra como «' +
               esc(a.new_slug) + '»</span>' : '')) + '</li>';
        }).join("") + '</ul>' +
        (hasMain ? '<label class="ptopt small">' +
          '<input type="checkbox" id="ptReplace"> <span>Que el agente principal del respaldo ' +
          '<b>reemplace</b> al de esta computadora (lo de ahora se guarda aparte, no se ' +
          'borra). Úsalo en una computadora recién instalada.</span></label>' : '') +
        '<div class="muted small" style="margin:6px 0">Nunca se sobrescribe un agente que ya ' +
        'tengas.</div><button class="btn btn-primary btn-sm" id="ptImport">Importar</button>';
      el("ptImport").onclick = function () {
        var rep = el("ptReplace") && el("ptReplace").checked;
        if (rep && !confirm("¿Reemplazar al agente principal de esta computadora? Lo de " +
            "ahora se guarda en una carpeta aparte.")) return;
        this.disabled = true;
        api("portable/import", { path: path, replace_main: rep }).then(function (s) {
          if (!s || !s.ok) { toast((s && s.detail) || "No pude empezar"); return; }
          pollPortable();
        });
      };
    });
  }

  function ePortable() {
    loadPortable();
    el("ptOpenDest").onclick = function () {
      api("portable/status", {}).then(function (st) { api("portable/open", { path: st.dest }); });
    };
    el("ptInspect").onclick = inspectPortable;
    el("ptExport").onclick = function () {
      var mode = (document.querySelector('input[name="ptMode"]:checked') || {}).value || "completo";
      var slugs = Array.prototype.filter.call(document.querySelectorAll(".ptAg"),
        function (c) { return c.checked; }).map(function (c) { return c.value; });
      if (!slugs.length) { toast("Elige al menos un agente"); return; }
      api("portable/export", { mode: mode, slugs: slugs }).then(function (r) {
        if (!r || !r.ok) { toast((r && r.detail) || "No pude empezar"); return; }
        pollPortable();
      });
    };
  }

  function secBackup() {
    return '<div class="callout small" style="margin-bottom:14px"><b>Qué nunca sale de este ' +
      'equipo:</b> archivos <code>.env</code>, llaves y certificados, bases de datos (ahí ' +
      'viven las conversaciones), registros y perfiles del navegador. El diario de cada noche ' +
      'dice <b>qué hizo</b> el agente, no lo que se habló. Los repositorios son siempre ' +
      '<b>privados</b>: antes de cada subida lo vuelvo a comprobar, y a uno que se haya vuelto ' +
      'público no le subo nada.<br><b>Qué se sube:</b> el contexto del agente (código, textos, ' +
      'documentos, imágenes pequeñas), para que en otro equipo pueda seguir trabajando. ' +
      'Videos, audio, modelos, comprimidos, temporales y archivos de más de 20 MB se quedan ' +
      'aquí, y si la carpeta pasa de 1 GB se quedan también las subcarpetas más grandes. Todo ' +
      'lo que no se sube queda listado en <code>.olivaw/inventario.md</code>, dentro del ' +
      'respaldo.</div>' +
      '<h2>Tu cuenta de GitHub</h2>' +
      '<div class="card pad" id="bkAccount"><span class="muted small">Comprobando…</span></div>' +
      '<h2>Qué agentes se respaldan</h2>' +
      '<div class="card pad" id="bkAgents"><span class="muted small">Comprobando…</span></div>';
  }

  function eBackup() { loadBackup(); }

  function loadBackup() {
    if (!el("bkAccount")) return;
    api("backup/status", {}).then(function (st) {
      if (!st || !st.ok) {
        el("bkAccount").innerHTML = '<span class="muted small">No pude leer el respaldo.</span>';
        return;
      }
      BK.st = st;
      bkPaintAccount(st);
      bkPaintAgents(st);
      // A backup started here keeps running after the button; watch it until it is done.
      var busy = Object.keys(st.agents || {}).some(function (k) { return st.agents[k].running; });
      clearTimeout(BK.watch);
      if (busy) BK.watch = setTimeout(loadBackup, 4000);
    }).catch(function () {});
  }

  function bkPaintAccount(st) {
    var box = el("bkAccount");
    if (!box) return;
    if (st.linked) {
      var a = st.account || {};
      box.innerHTML = '<div class="row" style="align-items:center">' + connDot("ok") +
        '<div class="grow">Conectado a GitHub como <b>' + esc(a.login || "") + '</b>' +
        '<div class="small muted">' + (a.via === "token" ? "Con un token que pegaste." :
          "Con la app de Olivaw.") + ' El acceso está guardado en el llavero de este ' +
        'equipo.</div></div>' +
        '<button class="btn btn-soft btn-sm" id="bkUnlink">Desconectar</button></div>' +
        '<label class="field" style="margin-top:12px"><span class="lab">Respaldar cada noche a ' +
        'las <span class="hint">0–23 h</span></span><input type="number" id="bkHour" min="0" ' +
        'max="23" step="1" value="' + esc(st.hour) + '"></label>' +
        '<span class="pill" id="bkPill" style="display:none"></span>';
      el("bkUnlink").onclick = function () {
        api("backup/unlink", {}).then(loadBackup);
      };
      el("bkHour").onchange = function () {
        var p = el("bkPill");
        p.style.display = "inline-flex";
        runTest(null, p, function () {
          return api("backup/hour", { hour: parseInt(el("bkHour").value, 10) });
        }, "Guardando…");
      };
      return;
    }
    var app = !!st.app;
    box.innerHTML =
      (app ? '<button class="btn btn-primary" id="bkLogin">Iniciar sesión con GitHub</button>' +
        '<div id="bkCode" style="margin-top:12px"></div>' : '') +
      '<details style="margin-top:12px"' + (app ? '' : ' open') + '><summary>' +
      (app ? '¿Prefieres pegar un token?' : 'Conectar con un token de GitHub') + '</summary>' +
      '<p class="small muted">En GitHub: <b>Settings → Developer settings → Personal access ' +
      'tokens</b>. Uno clásico con el permiso <code>repo</code>, o uno «fine-grained» con ' +
      'acceso de lectura y escritura a <i>Contents</i> y <i>Administration</i>. Se guarda en el ' +
      'llavero de este equipo; no vuelve a mostrarse.</p>' +
      '<label class="field"><span class="lab">Token</span>' +
      '<input type="password" id="bkToken" autocomplete="off" placeholder="ghp_… o github_pat_…">' +
      '</label><button class="btn btn-soft btn-sm" id="bkTokenSave">Conectar</button> ' +
      '<span class="pill" id="bkTokPill" style="display:none"></span></details>';
    if (el("bkLogin")) el("bkLogin").onclick = bkStartLogin;
    el("bkTokenSave").onclick = function () {
      var p = el("bkTokPill"), t = el("bkToken");
      p.style.display = "inline-flex";
      runTest(this, p, function () { return api("backup/token", { token: t.value }); },
              "Comprobando con GitHub…").then(function (r) {
        t.value = "";                         // never left sitting in the page
        if (r && r.ok) loadBackup();
      });
    };
  }

  function bkStartLogin() {
    var box = el("bkCode"), b = el("bkLogin");
    b.disabled = true;
    api("backup/login/start", {}).then(function (r) {
      if (!r || !r.ok) {
        box.innerHTML = '<div class="callout err small">' + esc((r && r.detail) || "No pude empezar.") + '</div>';
        b.disabled = false;
        return;
      }
      BK.flow = r.flow;
      box.innerHTML = '<div class="callout small">Abre <a href="' + esc(r.verification_uri) +
        '" target="_blank" rel="noopener">' + esc(r.verification_uri) + '</a> y escribe este ' +
        'código:<div class="bkcode">' + esc(r.user_code) + '</div>Yo me doy cuenta solo ' +
        'cuando lo aceptes.</div>';
      try { window.open(r.verification_uri, "_blank", "noopener"); } catch (e) { /* popup blocked */ }
      bkPoll();
    });
  }

  function bkPoll() {
    clearTimeout(BK.timer);
    if (!BK.flow) return;
    BK.timer = setTimeout(function () {
      api("backup/login/poll", { flow: BK.flow }).then(function (r) {
        if (r && r.ok && r.state === "pending") { bkPoll(); return; }
        BK.flow = null;
        if (r && r.ok) { toast(r.detail || "Conectado a GitHub"); loadBackup(); return; }
        var box = el("bkCode");
        if (box) box.innerHTML = '<div class="callout err small">' +
          esc((r && r.detail) || "No se completó.") + '</div>';
        if (el("bkLogin")) el("bkLogin").disabled = false;
      });
    }, 5000);
  }

  function bkWhen(t) {
    if (!t) return "";
    var d = new Date(t * 1000);
    return d.toLocaleDateString("es-MX", { day: "numeric", month: "short" }) + " " +
      d.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" });
  }

  function bkPaintAgents(st) {
    var box = el("bkAgents");
    if (!box) return;
    if (!st.linked) {
      box.innerHTML = '<span class="muted small">Primero conecta tu cuenta de GitHub.</span>';
      return;
    }
    box.innerHTML = '<ul class="cfacts bklist">' + (st.targets || []).map(function (t) {
      var row = (st.agents || {})[t.slug] || {};
      var a = agentBySlug(t.slug) || { slug: t.slug };
      var on = !!row.enabled && !!row.repo;
      var last = row.running ? '<span class="pill load"><span class="spinner"></span>Respaldando…</span>'
        : row.last_error ? '<span class="small" style="color:var(--err)">' + esc(row.last_error) + '</span>'
        : row.last_ok ? '<span class="small muted">Último respaldo: ' + esc(bkWhen(row.last_ok)) +
          (row.last_commit ? ' · ' + esc(row.last_commit) : '') + '</span>'
        : on ? '<span class="small muted">Todavía no se ha respaldado.</span>' : '';
      return '<li style="display:block;padding:10px 0;border-bottom:1px solid var(--line-2)">' +
        '<div class="row" style="align-items:center;gap:10px">' +
        '<input type="checkbox" data-bkon="' + esc(t.slug) + '"' + (on ? " checked" : "") + '>' +
        '<b class="grow">' + esc(agentLabel(a)) + '</b>' +
        (on ? '<button class="btn btn-soft btn-xs" data-bkrun="' + esc(t.slug) + '"' +
          (row.running ? " disabled" : "") + '>Respaldar ahora</button>' : '') + '</div>' +
        '<div class="small muted" style="margin:4px 0 4px 26px">Repositorio: ' +
        (on ? '<b>' + esc(row.repo) + '</b> (privado)' :
          '<input type="text" data-bkrepo="' + esc(t.slug) + '" value="' +
          esc(row.repo ? row.repo.split("/").pop() : t.repo_default) + '" style="width:220px">') +
        '<div>Carpeta: <span class="mono">' + esc(t.workspace) + '</span></div></div>' +
        '<div style="margin-left:26px">' + last + '</div></li>';
    }).join("") + '</ul><span class="pill" id="bkAgPill" style="display:none"></span>';

    Array.prototype.forEach.call(box.querySelectorAll("[data-bkon]"), function (cb) {
      cb.onchange = function () {
        var slug = cb.getAttribute("data-bkon"), p = el("bkAgPill");
        var repo = box.querySelector('[data-bkrepo="' + slug + '"]');
        var a = agentBySlug(slug) || { slug: slug };
        p.style.display = "inline-flex";
        runTest(null, p, function () {
          return api("backup/enable", { slug: slug, on: cb.checked,
                                        repo: repo ? repo.value : "", name: agentLabel(a) });
        }, cb.checked ? "Creando el repositorio privado…" : "Guardando…").then(loadBackup);
      };
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-bkrun]"), function (b) {
      b.onclick = function () {
        b.disabled = true;
        api("backup/run", { slug: b.getAttribute("data-bkrun") }).then(function (r) {
          toast((r && r.detail) || "Respaldando…");
          setTimeout(loadBackup, 600);
        });
      };
    });
  }

  function secVault(bare) {
    return (bare ? '' :
      '<h2 style="margin-top:26px">Memoria en Obsidian</h2>' +
      '<p class="muted small" style="margin-top:-6px">Lo que tu agente recuerda son notas de ' +
      'texto. En Obsidian puedes leerlas, corregirlas y ver cómo se conectan.</p>' +
      '') +
      '<div id="obsBox" class="card pad"><span class="muted small">Comprobando…</span></div>';
  }

  // Sleep + weekly retrospective: the agent's own upkeep, not a channel — but this is the
  // post-setup page, and it is where someone finishing the wizard will actually see it.
  function secRoutines(bare) {
    return (bare ? '' :
      '<h2 style="margin-top:26px">Rutinas automáticas <span class="muted" ' +
      'style="font-weight:400;font-size:15px">(recomendado)</span></h2>' +
      '<p class="muted small" style="margin-top:-6px">Igual que una persona: de madrugada repasa ' +
      'el día y guarda lo que importa; los domingos revisa su semana y se corrige.</p>' +
      '') +
      '<div id="selfcareBox" class="card pad"><span class="muted small">Revisando…</span></div>' +
      // Shown on the console page too, unlike the heading above it: this is a second
      // panel on the same page, and an unlabelled card under "Rutinas automáticas"
      // reads as more of the same routine rather than as every job on the machine.
      '<h2 style="margin-top:26px">Todas las tareas programadas</h2>' +
      '<p class="muted small" style="margin-top:-6px">Las que tú o tus agentes han ' +
      'creado. Aquí decides cuánto ruido hace cada una: de serie llegan con tres ' +
      'líneas de encabezado encima y una frase en inglés debajo, y un vigilante que ' +
      'revisa cada seis horas te avisa también cuando todo está bien.</p>' +
      '<div id="cronBox" class="card pad"><span class="muted small">Revisando…</span></div>';
  }

  // What came out of those routines and needs a yes or a no.
  function secProposals(bare) {
    return (bare ? '' :
      '<h2 style="margin-top:26px">Lo que Olivaw propone</h2>' +
      '<p class="muted small" style="margin-top:-6px">Cuando ve algo que podría hacer por ti, lo ' +
      'propone aquí y espera. No construye nada sin tu sí — y lo que descartes no vuelve a ' +
      'proponerlo.</p>' +
      '') +
      '<div id="propBox" class="card pad"><span class="muted small">Cargando…</span></div>';
  }
  // ── self-care routines (nightly consolidation + weekly retrospective) ───────
  function selfcareHtml(st) {
    if (!st || !st.ok) {
      return '<span class="muted small">' +
        esc((st && st.detail) || "No pude leer las rutinas programadas.") + '</span>';
    }
    var rows = ["daily", "weekly"].map(function (k) {
      var j = (st.jobs || {})[k] || {};
      var on = !!j.installed;
      return '<div class="sc-row">' +
        '<div class="sc-main"><div class="sc-title">' +
        '<span class="pill ' + (on ? "ok" : "load") + '">' + (on ? "✓ activa" : "inactiva") +
        '</span> <b>' + esc(j.label || k) + '</b></div>' +
        '<div class="muted small">' + esc(j.what || "") + '</div>' +
        (on ? '<div class="muted small">Horario <code>' + esc(j.schedule || "") + '</code>' +
              (j.next_run ? ' · próxima: ' + esc(String(j.next_run).slice(0, 16)) : "") +
              (j.last_run ? ' · última: ' + esc(String(j.last_run).slice(0, 16)) : "") +
              '</div>'
            : '<div class="muted small">Se instalará a las ' +
              esc(cronHuman(j.default_schedule || "")) + '</div>') +
        '</div>' +
        '<div class="sc-side">' +
        (on ? '<button class="btn btn-soft btn-sm" data-scrun="' + k + '">Probar ahora</button>'
            : '') +
        '<button class="btn btn-ghost btn-sm" data-scview="' + k + '">Ver instrucciones</button>' +
        '</div></div>';
    }).join("");
    var anyOff = !((st.jobs || {}).daily || {}).installed ||
                 !((st.jobs || {}).weekly || {}).installed;
    return rows +
      '<div class="row" style="margin-top:12px;gap:10px;flex-wrap:wrap">' +
      '<button class="btn btn-primary btn-sm" id="scInstall">' +
      (anyOff ? "Activar las rutinas" : "Reinstalar / actualizar") + '</button>' +
      '<button class="btn btn-ghost btn-sm" id="scRemove">Quitar</button>' +
      '<span class="muted small">Memoria larga: <code>' +
      esc(st.agent_memory || st.vault || st.workspace || "") + '</code></span></div>' +
      '<div id="scOut" style="margin-top:10px"></div>';
  }

  // ── the vault, from the owner's side ──────────────────────────────────────
  function obsHtml(st) {
    if (!st || !st.ok) return '<span class="muted small">No pude comprobar Obsidian.</span>';
    var job = st.install_job || {};
    var steps = (st.steps || []).map(function (x) {
      return '<div class="ob-step"><span class="ob-dot ' + (x.ok ? "on" : "off") + '">' +
        (x.ok ? "✓" : "·") + '</span><span class="' + (x.ok ? "" : "muted") + '">' +
        esc(x.label) + '</span></div>';
    }).join("");
    var btns = [];
    if (!st.installed) {
      btns.push(job.state === "running"
        ? '<button class="btn btn-soft btn-sm" disabled>Instalando Obsidian…</button>'
        : '<button class="btn btn-primary btn-sm" id="obsInstall">Instalar Obsidian</button>');
    }
    if (!st.registered || !st.vault_exists) {
      btns.push('<button class="btn ' + (st.installed ? "btn-primary" : "btn-soft") +
        ' btn-sm" id="obsPrepare">Preparar el vault</button>');
    }
    if (st.installed && st.vault_exists) {
      btns.push('<button class="btn ' + (st.opened ? "btn-ghost" : "btn-primary") +
        ' btn-sm" id="obsOpen">Abrir en Obsidian</button>');
    }
    btns.push('<button class="btn btn-ghost btn-sm" id="obsCheck">Volver a comprobar</button>');
    return '<div class="ob-steps">' + steps + '</div>' +
      '<div class="muted small" style="margin-top:8px">' +
      (st.vault ? 'Vault: <code>' + esc(st.vault) + '</code> · ' + st.notes + ' notas' : 'Sin vault todavía') +
      '</div>' +
      (st.healthy ? "" : '<div class="callout small" style="margin:10px 0 0">' +
        esc(st.detail || "") + '</div>') +
      (job.state === "failed" && !st.installed
        ? '<div class="callout warn small" style="margin:10px 0 0">No pude instalarlo solo. ' +
          'Descárgalo de obsidian.md e instálalo a mano; luego pulsa «Volver a comprobar».</div>'
        : "") +
      '<div class="row" style="margin-top:12px;gap:10px;flex-wrap:wrap">' + btns.join("") +
      '</div><div id="obsOut" style="margin-top:10px"></div>';
  }

  var obsPoll = null;
  function paintObs() {
    if (!el("obsBox")) return;
    api("obsidian/status", {}).then(function (st) {
      var box = el("obsBox");
      if (!box) return;
      box.innerHTML = obsHtml(st);
      wireObs();
      // A winget install takes minutes; keep looking until it lands or gives up.
      var running = st && st.install_job && st.install_job.state === "running";
      if (running && !obsPoll) obsPoll = setInterval(paintObs, 5000);
      if (!running && obsPoll) { clearInterval(obsPoll); obsPoll = null; }
    });
  }

  function wireObs() {
    var out = el("obsOut");
    function act(id, route, working, done) {
      var b = el(id);
      if (!b) return;
      b.onclick = function () {
        b.disabled = true;
        var prev = b.textContent;
        b.textContent = working;
        api(route, {}).then(function (r) {
          b.disabled = false; b.textContent = prev;
          if (out && r && (r.detail || (r.problems && r.problems.length))) {
            out.innerHTML = '<div class="callout ' + (r.ok ? "" : "warn") + ' small">' +
              esc(r.detail || (r.problems || []).join(" · ")) + '</div>';
          }
          if (r && r.changed && r.changed.length && out) {
            out.innerHTML = '<div class="callout small">' +
              r.changed.map(esc).join("<br>") + '</div>';
          }
          if (done) toast(done);
          paintObs();
        });
      };
    }
    act("obsInstall", "obsidian/install", "Instalando…", null);
    act("obsPrepare", "obsidian/prepare", "Preparando…", "Vault listo 📓");
    act("obsOpen", "obsidian/open", "Abriendo…", null);
    act("obsCheck", "obsidian/status", "Comprobando…", null);
  }

  // ── proposals: the agent asks, the owner answers, the agent remembers ─────
  function propHtml(r) {
    if (!r || !r.ok) return '<span class="muted small">No pude leer las propuestas.</span>';
    var pend = r.pending || [];
    var decided = (r.proposals || []).filter(function (p) {
      return p.state !== "pendiente";
    });
    var html = "";
    if (!pend.length) {
      html += '<span class="muted small">Nada pendiente de tu decisión. ' +
        'La rutina nocturna te propondrá algo cuando vea un motivo real — no por rellenar.</span>';
    }
    html += pend.map(function (p) {
      return '<div class="sc-row"><div class="sc-main">' +
        '<div class="sc-title"><span class="pill load">te toca decidir</span> <b>' +
        esc(p.title) + '</b></div>' +
        (p.why ? '<div class="muted small">' + esc(p.why) + '</div>' : "") +
        '<div class="muted small">' +
        (p.category ? esc(p.category) : "") +
        (p.effort ? ' · esfuerzo ' + esc(p.effort) : "") +
        (p.proposed ? ' · propuesta el ' + esc(p.proposed) : "") + '</div>' +
        (p.body ? '<details style="margin-top:4px"><summary class="small">Ver qué haría ' +
          'exactamente</summary><div class="md small">' + mdHtml(p.body) + '</div></details>' : "") +
        '<input type="text" class="prop-note" data-note="' + esc(p.id) + '" ' +
        'placeholder="Comentario (opcional): «hazlo pero…», «no, mejor…»">' +
        '</div><div class="sc-side">' +
        '<button class="btn btn-primary btn-sm" data-yes="' + esc(p.id) + '">Hazlo</button>' +
        '<button class="btn btn-ghost btn-sm" data-no="' + esc(p.id) + '">No</button>' +
        '</div></div>';
    }).join("");
    if (decided.length) {
      var pill = { aceptada: "ok", hecha: "ok", rechazada: "warn", descartada: "load" };
      html += '<details style="margin-top:12px"><summary class="small">Historial (' +
        decided.length + ')</summary><div style="margin-top:6px">' +
        decided.map(function (p) {
          return '<div class="prop-hist"><span class="pill ' + (pill[p.state] || "load") + '">' +
            esc(p.state) + '</span> <span>' + esc(p.title) + '</span>' +
            (p.decided ? ' <span class="muted small">· ' + esc(p.decided) + '</span>' : "") +
            '</div>';
        }).join("") + '</div></details>';
    }
    // The file ships with headings, an intro line and HTML comments. One bullet is what tells
    // us something was actually learned; anything less is the empty template.
    var learned = String(r.learning || "").replace(/<!--[\s\S]*?-->/g, "");
    if (/^[ \t]*[-*+][ \t]+\S/m.test(learned)) {
      html += '<details style="margin-top:8px"><summary class="small">Qué ha aprendido de tus ' +
        'respuestas</summary><div class="md small" style="margin-top:6px">' +
        mdHtml(r.learning) + '</div></details>';
    }
    return html + '<div id="propOut" style="margin-top:10px"></div>';
  }

  function paintProps() {
    if (!el("propBox")) return;
    api("proposals/list", {}).then(function (r) {
      var box = el("propBox");
      if (!box) return;
      box.innerHTML = propHtml(r);
      wireProps();
    });
  }

  function wireProps() {
    var box = el("propBox");
    if (!box) return;
    function answer(id, state) {
      var note = box.querySelector('[data-note="' + id + '"]');
      var comment = note ? note.value : "";
      Array.prototype.forEach.call(box.querySelectorAll("button"), function (b) {
        b.disabled = true;
      });
      api("proposals/decide", { id: id, state: state, comment: comment }).then(function (r) {
        if (r && r.ok) {
          toast(state === "aceptada"
            ? "Anotado: lo hará esta noche 🌙"
            : "Anotado. No volverá a proponerlo.");
        }
        paintProps();
        if (r && !r.ok) {
          var out = el("propOut");
          if (out) out.innerHTML = '<div class="callout warn small">' +
            esc(r.detail || "No pude guardar tu respuesta") + '</div>';
        }
      });
    }
    Array.prototype.forEach.call(box.querySelectorAll("[data-yes]"), function (b) {
      b.onclick = function () { answer(b.getAttribute("data-yes"), "aceptada"); };
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-no]"), function (b) {
      b.onclick = function () { answer(b.getAttribute("data-no"), "rechazada"); };
    });
  }

  function cronHuman(spec) {
    var p = String(spec || "").split(/\s+/);
    if (p.length < 5) return spec;
    var days = { "0": "domingos", "1": "lunes", "2": "martes", "3": "miércoles",
                 "4": "jueves", "5": "viernes", "6": "sábados" };
    var hhmm = ("0" + p[1]).slice(-2) + ":" + ("0" + p[0]).slice(-2);
    if (p[4] === "*") return "las " + hhmm + " todos los días";
    return "los " + (days[p[4]] || p[4]) + " a las " + hhmm;
  }

  // ── every scheduled routine on the machine ────────────────────────────────
  // Read-only except for two checkboxes. Creating, pausing and deleting jobs stays with
  // `hermes cron` and with the agent: that side owns the scheduling grammar, the
  // injection scanner and the one-shot dispatch claim, and a second writer of jobs.json
  // is how a paused job starts firing again.
  var CRON = { st: null, only: "" };

  // What a schedule actually says, in Spanish, or the expression if we cannot say it
  // honestly. `cronHuman` assumes ONE hour, ONE minute and ONE weekday - so `0 2,8,14,20
  // * * *` became "las 2,8,14,20:00", which reads as a time and is not one, and
  // `0 9 * * 2-6` became "los 2-6 a las 09:00", which is Walt's own morning digest.
  //
  // Weekday ranges and lists are not edge cases; they are what half a real crontab looks
  // like. Everything else falls back to <code>, which tells the truth and lets the owner
  // recognise the line she or her agent wrote.
  var CJ_DAY = ["domingo", "lunes", "martes", "mi\u00e9rcoles", "jueves", "viernes",
                "s\u00e1bado"];
  var CJ_DAYS = ["domingos", "lunes", "martes", "mi\u00e9rcoles", "jueves", "viernes",
                 "s\u00e1bados"];

  function cjList(names) {
    if (names.length === 1) return names[0];
    return names.slice(0, -1).join(", ") + " y " + names[names.length - 1];
  }

  function cjWhen(spec) {
    var raw = String(spec || "");
    var code = raw ? '<code>' + esc(raw) + '</code>' : '<i>sin horario</i>';
    var p = raw.split(/\s+/);
    if (p.length < 5) return code;
    var mi = p[0], hh = p[1], dom = p[2], mon = p[3], dow = p[4];
    if (!/^\d{1,2}$/.test(mi) || !/^\d{1,2}$/.test(hh) || mon !== "*") return code;
    if (+mi > 59 || +hh > 23) return code;
    var at = "las " + ("0" + hh).slice(-2) + ":" + ("0" + mi).slice(-2);

    if (dom === "*") {
      if (dow === "*") return esc(at + " todos los d\u00edas");
      if (/^[0-6]$/.test(dow)) return esc("los " + CJ_DAYS[+dow] + " a " + at);
      var range = /^([0-6])-([0-6])$/.exec(dow);
      if (range && +range[1] < +range[2]) {
        return esc("de " + CJ_DAY[+range[1]] + " a " + CJ_DAY[+range[2]] + ", a " + at);
      }
      if (/^[0-6](,[0-6])+$/.test(dow)) {
        var picked = dow.split(",").map(function (d) { return CJ_DAYS[+d]; });
        return esc("los " + cjList(picked) + " a " + at);
      }
      return code;
    }
    // A day of the month, with no weekday: the monthly invoice reminder.
    if (dow === "*" && /^\d{1,2}$/.test(dom) && +dom >= 1 && +dom <= 31) {
      return esc("el d\u00eda " + dom + " de cada mes a " + at);
    }
    return code;
  }

  function cjSwitch(job, prof, field, label, title) {
    var on = field === "clean" ? job.clean
      : (field === "can_wait" ? job.can_wait : job.only_on_error);
    return '<label class="cjsw" title="' + esc(title) + '">' +
      '<input type="checkbox" class="cjf" data-p="' + esc(prof) + '" data-i="' +
      esc(job.id) + '" data-f="' + field + '"' + (on ? " checked" : "") + '> ' +
      esc(label) + '</label>';
  }

  // A failed run, in plain words, with the two ways out: run it again, or ask a person
  // with the routine and its error already filled in (routine_help.py). The raw error is
  // still there, folded, for whoever wants it.
  function cjWhy(job, prof) {
    var w = job.why;
    // A computer that predates the explanations still sends the raw error: show that.
    if (!w) {
      return (job.last_status && job.last_status !== "ok" && job.last_error)
        ? '<div class="small">' + esc(job.last_error) + '</div>' : "";
    }
    var raw = job.last_error || job.last_delivery_error || "";
    return '<div class="callout warn small cjwhy" style="margin-top:6px">' +
      '<b>' + esc(w.title) + '.</b> ' + esc(w.what) +
      '<div style="margin-top:4px">' + esc(w.fix) + '</div>' +
      '<div class="row" style="margin-top:8px;gap:6px;flex-wrap:wrap">' +
      '<button class="btn btn-soft btn-sm cjretry" data-p="' + esc(prof) + '" data-i="' +
      esc(job.id) + '"' + (w.retry ? "" : ' disabled title="' +
      esc("Todavía no: reintentarla ahora volvería a fallar.") + '"') + '>🔁 Reintentar</button>' +
      '<button class="btn btn-ghost btn-sm cjhelp" data-p="' + esc(prof) + '" data-i="' +
      esc(job.id) + '">💬 Pedir ayuda</button></div>' +
      '<div class="cjhelpbox" style="display:none;margin-top:8px"></div>' +
      (raw ? '<details style="margin-top:6px"><summary class="muted">Ver el error técnico' +
        '</summary><div class="small mono" style="white-space:pre-wrap">' + esc(raw) +
        '</div></details>' : '') +
      '</div>';
  }

  // Wired on any container that holds cjWhy boxes: the routines tab and the dashboard.
  function wireWhy(box, after) {
    if (!box) return;
    Array.prototype.forEach.call(box.querySelectorAll(".cjretry"), function (b) {
      b.onclick = function () {
        b.disabled = true; b.textContent = "Reintentando…";
        api("cron/retry", { profile: b.getAttribute("data-p"), id: b.getAttribute("data-i") })
          .then(function (r) {
            toast((r && r.detail) || (r && r.ok ? "Listo" : "No pude reintentarla"));
            if (r && r.ok) { b.textContent = "✅ En camino"; }
            else { b.disabled = false; b.textContent = "🔁 Reintentar"; }
            if (after) setTimeout(after, 1500);
          });
      };
    });
    Array.prototype.forEach.call(box.querySelectorAll(".cjhelp"), function (b) {
      b.onclick = function () {
        var wrap = b.closest(".cjwhy"), out = wrap && wrap.querySelector(".cjhelpbox");
        if (!out) return;
        if (out.style.display !== "none") { out.style.display = "none"; return; }
        var body = { profile: b.getAttribute("data-p"), id: b.getAttribute("data-i") };
        out.style.display = "";
        out.innerHTML = '<span class="muted">Preparando el mensaje…</span>';
        api("cron/help", body).then(function (r) {
          if (!r || !r.ok) {
            out.innerHTML = esc((r && r.detail) || "No pude prepararlo.");
            return;
          }
          // Shown first, sent only on the second click: nothing about a routine leaves
          // the computer until the owner has read what it is.
          out.innerHTML = '<div class="muted">Esto es lo que le llega a soporte:</div>' +
            '<div class="small mono" style="white-space:pre-wrap;margin:6px 0;padding:8px;' +
            'border:1px solid var(--line);border-radius:8px">' + esc(r.text) + '</div>' +
            (r.enrolled
              ? '<button class="btn btn-primary btn-sm cjsend">Enviar y abrir Telegram</button>'
              : '<div class="muted" style="margin-bottom:6px">Esta computadora no está ' +
                'conectada con Olivaw HQ, así que lo copio y abro el chat de soporte: ' +
                'sólo pégalo ahí.</div>' +
                '<button class="btn btn-primary btn-sm cjcopy">Copiar y abrir Telegram</button>');
          var send = out.querySelector(".cjsend"), copy = out.querySelector(".cjcopy");
          if (copy) copy.onclick = function () {
            try { navigator.clipboard.writeText(r.text); } catch (e) { /* shown anyway */ }
            window.open(r.bot || TG_SUPPORT, "_blank", "noopener");
            toast("Copiado: pégalo en el chat de soporte");
          };
          if (send) send.onclick = function () {
            // The tab opens now, inside the click, or the browser blocks it.
            var w = null;
            try { w = window.open("", "_blank"); } catch (e) { w = null; }
            send.disabled = true; send.textContent = "Enviando…";
            body.send = true;
            api("cron/help", body).then(function (s) {
              var link = s && /^https:\/\/t\.me\/[A-Za-z0-9_]+\?start=[A-Za-z0-9_-]+$/
                .test(s.link || "") ? s.link : TG_SUPPORT;
              if (s && s.ok) {
                out.innerHTML = '✅ ' + esc(s.detail || "Enviado.") +
                  ' <span class="muted">Te contestamos aquí, en «Ayuda», y por Telegram.</span>';
                if (w && !w.closed) { try { w.opener = null; } catch (e) {} w.location.href = link; }
              } else {
                if (w && !w.closed) w.close();
                send.disabled = false; send.textContent = "Enviar y abrir Telegram";
                toast((s && s.detail) || "No pude enviarlo");
              }
            });
          };
        });
      };
    });
  }

  function cjRow(job, prof) {
    var bits = [cjWhen(job.schedule)];
    if (job.where) bits.push("por " + esc(job.where));
    else if (job.deliver === "local") bits.push("sin aviso");
    if (job.deferred && job.deferred.to) {
      bits.push("⏸️ movida a las " + esc(String(job.deferred.to).slice(11, 16)) +
        " por el límite de 5 horas");
    }
    if (job.last_status) {
      bits.push((job.last_status === "ok" ? "✅ " : "⚠️ ") + esc(job.last_status) +
        (job.last_run ? " · " + esc(String(job.last_run).slice(0, 16).replace("T", " ")) : ""));
    }
    return '<div class="cjrow' + (job.enabled ? "" : " off") + '">' +
      '<div class="grow"><div><b>' + esc(job.name) + '</b>' +
      (job.enabled ? "" : ' <span class="tmtag">en pausa</span>') +
      (job.script ? ' <span class="tmtag">script</span>' : "") + '</div>' +
      '<div class="muted small">' + bits.join(" · ") + '</div>' +
      cjWhy(job, prof) +
      '</div><div class="cjsws">' +
      cjSwitch(job, prof, "clean", "Sin encabezado",
        "Llega sólo el mensaje: sin «Cronjob Response», sin el identificador y sin la " +
        "frase en inglés del final. Si la tarea falla, el encabezado vuelve, porque ahí " +
        "lo que importa es saber cuál falló.") +
      cjSwitch(job, prof, "can_wait", "Puede esperar",
        "Si a la hora de la rutina ya usaste casi todo tu límite de 5 horas de Claude, " +
        "Olivaw la mueve a justo después de que se libere, para que te quede Claude para " +
        "lo tuyo. Te avisa cuando la mueve.") +
      cjSwitch(job, prof, "only", "Sólo si falla",
        "Cuando la tarea termina bien no te escribe nada. La ejecución y su salida se " +
        "guardan igual: lo que se calla es el aviso.") +
      '</div></div>';
  }

  // `only` is a slug: the agent's own page shows its routines and nothing else, while
  // "El equipo" shows the machine. Same call, same rows, same switches - the filter is
  // the whole difference, so the two pages can never drift apart.
  function cronHtml(st, only) {
    if (!st || !st.ok) {
      return '<span class="muted small">No pude leer las tareas programadas.</span>';
    }
    var mine = function (a) { return !only || a.slug === only; };
    var ags = (st.agents || []).filter(mine)
      .filter(function (a) { return (a.jobs || []).length; });
    var broken = (st.agents || []).filter(mine)
      .filter(function (a) { return a.ok === false; });
    var head = "";
    // Only ever complain about the patch when something actually depends on it. On a
    // machine where nobody has ticked a box it is absent on purpose, and a warning about
    // a feature the owner is not using is just noise with a yellow border.
    var wanted = false;
    ags.forEach(function (a) {
      (a.jobs || []).forEach(function (j) { if (j.clean || j.only_on_error) wanted = true; });
    });
    var p = st.patch || {};
    if (wanted && !p.active) {
      head += '<div class="callout warn small"><b>Guardé lo que marcaste, pero Hermes ' +
        'todavía no lo está leyendo.</b> ' + esc(p.detail || "") +
        ' Mientras tanto las tareas siguen avisando como antes.</div>';
    }
    broken.forEach(function (a) {
      head += '<div class="callout warn small"><b>' + esc(a.name) + ':</b> ' +
        esc(a.detail || "no pude leer sus tareas") + '</div>';
    });
    if (!ags.length) {
      return head + '<span class="muted small">' +
        (only ? 'Este agente todavía no tiene ninguna tarea programada. Las crea él mismo '
              : 'Todavía no hay ninguna tarea programada. Las crea tu agente ') +
        'cuando le pides algo que se repite — «revísalo cada lunes», ' +
        '«avísame si se cae el sitio» — y entonces aparecen aquí.</span>';
    }
    return head + ags.map(function (a) {
      // One agent's own page already says whose routines these are, twice: in the title
      // and in the sidebar. A third heading repeating the name is noise.
      return (only ? '' :
        '<div class="cjag"><b>' + esc(a.name) + '</b> <span class="muted small">· ' +
        a.jobs.length + (a.jobs.length === 1 ? " tarea" : " tareas") + '</span></div>') +
        a.jobs.map(function (j) { return cjRow(j, a.profile || a.slug); }).join("");
    }).join("") +
      '<p class="muted small" style="margin:12px 0 0">Crear, pausar o borrar una tarea se ' +
      'lo pides a tu agente por su canal. Aquí sólo se decide cómo te avisa.</p>';
  }

  function paintCron(only) {
    var box = el("cronBox");
    if (!box) return;
    // Remembered, because a switch repaints from the server's answer and must land back
    // on the same page it was ticked on - not on the whole machine's list.
    if (only !== undefined) CRON.only = only || "";
    api("cron/list", {}).then(function (st) {
      box = el("cronBox");
      if (!box) return;
      CRON.st = st;
      box.innerHTML = cronHtml(st, CRON.only);
      wireCron();
      wireWhy(box, function () { paintCron(); });
    });
  }

  function wireCron() {
    var box = el("cronBox");
    if (!box) return;
    Array.prototype.forEach.call(box.querySelectorAll(".cjf"), function (c) {
      c.onchange = function () {
        var body = { profile: c.getAttribute("data-p"), id: c.getAttribute("data-i") };
        var f = c.getAttribute("data-f");
        body[f === "clean" ? "clean" : (f === "can_wait" ? "can_wait" : "only_on_error")] =
          c.checked;
        c.disabled = true;
        api("cron/flags", body).then(function (r) {
          c.disabled = false;
          // Repaint from what came back, never from what we hoped we wrote: the answer
          // carries the job as it now is on disk, and the patch state with it.
          if (r && r.ok) { toast("Listo"); paintCron(); }
          else { c.checked = !c.checked; toast((r && r.detail) || "No pude guardarlo"); }
        });
      };
    });
  }

  function paintSelfcare() {
    var box = el("selfcareBox");
    if (!box) return;
    api("selfcare/status", {}).then(function (st) {
      box = el("selfcareBox");
      if (!box) return;
      box.innerHTML = selfcareHtml(st);
      wireSelfcare();
    });
  }

  function wireSelfcare() {
    var box = el("selfcareBox");
    if (!box) return;
    var out = el("scOut");
    if (el("scInstall")) {
      el("scInstall").onclick = function () {
        var b = this;
        b.disabled = true; b.textContent = "Activando…";
        api("selfcare/install", {}).then(function (r) {
          if (r && r.ok) toast("Rutinas activadas 🌙");
          else if (out) out.innerHTML = '<div class="callout warn small">' +
            esc((r && (r.detail || JSON.stringify(r.results || {}))) || "No pude activarlas") +
            '</div>';
          paintSelfcare();
        });
      };
    }
    if (el("scRemove")) {
      el("scRemove").onclick = function () {
        api("selfcare/remove", {}).then(function () { toast("Rutinas quitadas"); paintSelfcare(); });
      };
    }
    Array.prototype.forEach.call(box.querySelectorAll("[data-scrun]"), function (b) {
      b.onclick = function () {
        b.disabled = true; b.textContent = "Encolando…";
        api("selfcare/run", { key: b.getAttribute("data-scrun") }).then(function (r) {
          b.disabled = false; b.textContent = "Probar ahora";
          if (out) {
            out.innerHTML = '<div class="callout small">' +
              (r && r.ok ? "Se ejecutará en el próximo tick del programador (menos de un minuto). " +
                           "Te llegará el resumen por tu canal."
                         : esc((r && r.detail) || "No pude encolarla")) + '</div>';
          }
        });
      };
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-scview]"), function (b) {
      b.onclick = function () {
        api("selfcare/preview", { key: b.getAttribute("data-scview") }).then(function (r) {
          if (!r || !r.ok || !out) return;
          out.innerHTML = '<details open><summary>' + esc(r.label) +
            ' — instrucciones que ejecutará</summary><pre style="white-space:pre-wrap">' +
            esc(r.prompt) + '</pre></details>';
        });
      };
    });
  }

  function eChannels() {
    // Guarded on purpose: this same function wires the wizard's one long page AND each
    // single-section page of the console, so anything that costs a request has to ask
    // whether its own markup is on screen. Everything below is already el()-guarded.
    if (el("selfcareBox")) paintSelfcare();
    // WHICH list this page is, resolved here rather than left to whatever the last page
    // set: cronBox is rendered by two different sections - one agent's routines and the
    // whole machine's - and without this the team list stayed filtered to the agent you
    // had been looking at a moment before.
    if (el("cronBox")) {
      paintCron(S.view === "console" && curSec().id === "tareas"
        ? ((curAgent() || {}).slug || "") : "");
    }
    if (el("obsBox")) paintObs();
    if (el("propBox")) paintProps();
    if (S.view !== "console" && !S.applied) return;
    var prof = targetProfile(), ws = targetWorkspace();

    // Conversation memory / history
    var histPill = el("histPill");
    if (el("histStatus")) el("histStatus").onclick = function () {
      var b = this; b.disabled = true;
      api("channel/history-status", { profile: prof }).then(function (r) {
        b.disabled = false;
        var box = el("histBox"); if (!r) { box.innerHTML = ""; return; }
        var rows = Object.keys(r.platforms || {}).map(function (p) {
          return '<div class="small">' + (r.platforms[p] ? "✅" : "⬜") + " " + esc(p) +
            (r.platforms[p] ? " — memoria activa" : " — sin memoria") + "</div>";
        }).join("");
        box.innerHTML = rows + (r.enabled_telegram ? "" :
          '<div class="callout warn small" style="margin-top:6px">En Telegram aún no está activa. ' +
          'Pulsa «Activar memoria» y marca «Session Search».</div>');
      });
    };
    if (el("histEnable")) el("histEnable").onclick = function () {
      histPill.style.display = "inline-flex";
      runTest(this, histPill, function () { return api("channel/history-enable", { profile: prof }); }, "Abriendo…")
        .then(function (r) { if (r && r.ok) toast("Marca «Session Search» en tu canal, guarda y reinicia el gateway."); });
    };
    if (el("histList")) el("histList").onclick = function () {
      var b = this; b.disabled = true;
      api("channel/sessions-recent", { profile: prof }).then(function (r) {
        b.disabled = false;
        el("histBox").innerHTML = '<pre>' + esc((r && r.detail) || "—") + '</pre>';
      });
    };

    // Capabilities: image/video setup (launches hermes setup tools)
    var capPill = el("capPill");
    if (el("capImg")) el("capImg").onclick = function () {
      capPill.style.display = "inline-flex";
      runTest(this, capPill, function () { return api("channel/tools-setup", { profile: prof }); }, "Abriendo…");
    };

    // Connectors (MCP)
    var mcpPill = el("mcpPill");
    if (el("mcpCat")) el("mcpCat").onclick = function () {
      var b = this; b.disabled = true;
      api("channel/mcp-catalog", { profile: prof }).then(function (r) {
        b.disabled = false;
        var box = el("mcpList");
        if (!r || !r.ok || !(r.servers || []).length) { box.innerHTML = '<span class="muted small">Catálogo no disponible.</span>'; return; }
        box.innerHTML = r.servers.map(function (s) {
          return '<div class="row" style="justify-content:space-between;border-bottom:1px solid var(--line-2);padding:6px 0">' +
            '<div class="grow"><b class="small">' + esc(s.name) + '</b> <span class="muted small">' + esc(s.desc || "") + '</span></div>' +
            '<button class="btn btn-soft btn-sm" data-mcp="' + esc(s.name) + '">Instalar</button></div>';
        }).join("");
        Array.prototype.forEach.call(box.querySelectorAll("[data-mcp]"), function (btn) {
          btn.onclick = function () {
            mcpPill.style.display = "inline-flex";
            runTest(btn, mcpPill, function () { return api("channel/mcp-install", { profile: prof, name: btn.getAttribute("data-mcp") }); }, "Abriendo…");
          };
        });
      });
    };
    if (el("mcpMine")) el("mcpMine").onclick = function () {
      var b = this; b.disabled = true;
      api("channel/mcp-list", { profile: prof }).then(function (r) {
        b.disabled = false;
        el("mcpList").innerHTML = '<pre>' + esc((r && r.detail) || "—") + '</pre>';
      });
    };
    if (el("mcpAdd")) el("mcpAdd").onclick = function () {
      mcpPill.style.display = "inline-flex";
      var name = (el("mcpName") || {}).value, url = (el("mcpUrl") || {}).value;
      runTest(this, mcpPill, function () { return api("channel/mcp-add", { profile: prof, name: name, url: url }); }, "Abriendo…");
    };

    var wa = el("waPair"), waPill = el("waPill");
    function pollQr(tries) {
      api("channel/whatsapp-qr", { profile: prof }).then(function (r) {
        var box = el("waQrBox"); if (!box) return;
        if (r && r.connected) {
          box.style.display = "block";
          box.innerHTML = '<div class="callout small">✅ WhatsApp conectado. Ahora guarda tu número abajo.</div>';
          return;
        }
        if (r && r.qr) {
          box.style.display = "block";
          box.innerHTML = '<div class="muted small" style="margin-bottom:6px">' + esc(r.detail || "") + '</div>' +
            '<pre style="line-height:1;font-size:9px">' + esc(r.qr) + '</pre>';
          return;
        }
        box.style.display = "block";
        box.innerHTML = '<span class="muted small">' + esc((r && r.detail) || "Esperando el código…") + '</span>';
        if ((tries || 0) < 12) setTimeout(function () { pollQr((tries || 0) + 1); }, 2500);
      });
    }
    if (wa) wa.onclick = function () {
      waPill.style.display = "inline-flex";
      runTest(this, waPill, function () { return api("channel/whatsapp", { profile: prof, cloud: false }); }, "Iniciando…")
        .then(function () { setTimeout(function () { pollQr(0); }, 2500); });
    };
    if (el("waQr")) el("waQr").onclick = function () { pollQr(0); };
    if (el("waCloud")) el("waCloud").onclick = function () {
      waPill.style.display = "inline-flex";
      runTest(this, waPill, function () { return api("channel/whatsapp", { profile: prof, cloud: true }); }, "Abriendo…");
    };
    if (el("waUsers")) el("waUsers").oninput = function () { S.wa_users = this.value; save(); };
    if (el("waSave")) el("waSave").onclick = function () {
      waPill.style.display = "inline-flex";
      runTest(this, waPill, function () {
        return api("channel/whatsapp-save", { profile: prof, allowed_users: S.wa_users || "",
                                              home_channel: (S.wa_users || "").split(",")[0].trim() });
      }, "Guardando…");
    };

    // ── when should a WhatsApp conversation reach the owner? ──────────────────
    // ── how this agent makes images ────────────────────────────────────────
    // Which route is right depends on the brain, so the server decides and this only
    // renders it. A Codex agent needs no setup at all; a Claude one has a free route the
    // old card never mentioned, because that card only knew about API keys.
    function loadImg() {
      api("images/status", { profile: prof }).then(function (r) {
        var box = el("imgRoutes");
        if (!box || !r || !r.ok) return;
        box.innerHTML = '<div class="small muted" style="margin-bottom:6px">' +
          'Cerebro de este agente: <b>' + esc(r.engine === "codex" ? "Codex" : "Claude Code") +
          '</b></div>' +
          r.routes.map(function (rt) {
            var mark = rt.ready ? "✅" : (rt.available ? "○" : "—");
            var best = rt.id === r.recommended
              ? ' <span class="chip">recomendado</span>' : "";
            return '<div class="row" style="gap:8px;align-items:flex-start;padding:5px 0;' +
              'border-bottom:1px solid var(--line-2)"><span>' + mark + '</span>' +
              '<div class="grow"><b class="small">' + esc(rt.label) + '</b>' + best +
              '<br><span class="muted small">' + esc(rt.cost) + ' — ' + esc(rt.note) +
              '</span></div></div>';
          }).join("");
      });
    }
    if (el("imgRoutes")) loadImg();

    // ── which browser the agent drives ─────────────────────────────────────
    var brwPill = el("brwPill");
    // How to tell this agent's window from the other five on the taskbar. Worth saying
    // out loud rather than leaving the owner to notice it: the colour is recognisable but
    // not self-explanatory, and the name in the title is the part she can actually read.
    function brwLook(st) {
      var look = (st && st.look) || {};
      if (!look.hex) return "";
      return '<div class="brwlook"><span class="brwswatch" style="background:' +
        esc(look.hex) + '"></span><span>Su ventana va <b>de este color</b>' +
        (look.labelling
          ? ' y el título empieza por <b>' + esc(targetName() || "su nombre") +
            esc(look.separator || " · ") + '</b>, así que la reconoces en la barra de ' +
            'tareas y al cambiar de ventana.'
          : '. (El nombre en el título está desactivado en este equipo.)') +
        '</span></div>';
    }

    function paintBrw(st) {
      var box = el("brwBox");
      if (!box) return;
      if (!st || !st.ok) { box.innerHTML = "No pude comprobarlo."; return; }
      // Sharing a window is the one state where "connected" is true and the feature is
      // still broken, so it gets its own branch ahead of the happy one.
      var shared = (st.shared_with || []);
      if (st.mode === "cdp" && st.connected && shared.length) {
        box.innerHTML = '⚠️ <b>Comparte ventana</b> con: <b>' + esc(shared.join(", ")) +
          '</b>. Mientras estén juntos se pisan las pestañas: si los dos navegan a la vez, ' +
          'el último le cambia la página al otro. Pulsa <b>«Usar un navegador real»</b> ' +
          'para abrirle la suya.' +
          '<br><span class="muted">Ahora: puerto ' + esc(String(st.port || "")) + '</span>';
      } else if (st.mode === "cdp" && st.connected) {
        box.innerHTML = '✅ <b>Navegador real</b> — ' + esc(st.browser || "Chrome") +
          '. Esa ventana es suya y de nadie más; lo que abras ahí lo ve él.' +
          brwLook(st) +
          '<br><span class="muted">Perfil: ' + esc(st.data_dir || "") +
          ' · puerto ' + esc(String(st.port || "")) + '</span>';
      } else if (st.mode === "cdp") {
        box.innerHTML = '⚠️ Está configurado en navegador real, pero la ventana ' +
          '<b>ya no está abierta</b>. Pulsa «Usar un navegador real» para reabrirla.';
      } else if (!st.browser_found) {
        box.innerHTML = '🔍 Ahora usa un <b>navegador invisible</b>. No encontré Chrome, ' +
          'Edge ni Brave en este equipo, así que el modo real no está disponible.';
      } else {
        box.innerHTML = '🔍 Ahora usa un <b>navegador invisible</b>: puede leer y buscar, ' +
          'pero no tiene ninguna sesión iniciada. Para sitios donde haga falta entrar con ' +
          'tu cuenta, usa el navegador real.';
      }
    }
    function loadBrw() {
      api("browser/status", { profile: prof }).then(paintBrw);
      // Fast signals only (CLI on PATH + extension paired). The honest confirmation costs a
      // whole `claude -p` round trip, so it stays behind a button rather than making the
      // panel sit there for a minute.
      api("browser/delegation", {}).then(function (d) {
        var box = el("brwDeleg");
        if (!box || !d) return;
        box.innerHTML = (d.ready ? "✅ " : "○ ") + esc(d.detail || "");
      });
    }
    var brwDelegPill = el("brwDelegPill");
    if (el("brwDelegTest")) el("brwDelegTest").onclick = function () {
      brwDelegPill.style.display = "inline-flex";
      runTest(this, brwDelegPill, function () {
        return api("browser/delegation-test", {});
      }, "Preguntándole a Claude Code…");
    };
    if (el("brwOn")) el("brwOn").onclick = function () {
      brwPill.style.display = "inline-flex";
      runTest(this, brwPill, function () {
        return api("browser/enable", { profile: prof, name: targetName() });
      }, "Abriendo…").then(loadBrw);
    };
    if (el("brwOff")) el("brwOff").onclick = function () {
      brwPill.style.display = "inline-flex";
      runTest(this, brwPill, function () {
        return api("browser/disable", { profile: prof });
      }, "Cambiando…").then(loadBrw);
    };
    if (el("brwBox")) loadBrw();

    // ── agents talking to agents ───────────────────────────────────
    // Server-owned, like the conversation policy: the limits live in intercom.json, an
    // agent can be told to change them, and a value cached in this page would silently
    // put the old one back the next time the owner pressed Save.
    var icPill = el("icPill");
    function paintIc(st) {
      var box = el("icBox");
      if (!box) return;
      if (!st || !st.ok) { box.innerHTML = "No pude comprobarlo."; return; }
      var others = (st.agents || []).length;
      var used = st.quota ? st.quota.used : 0, cap = st.quota ? st.quota.limit : 0;
      if (others < 2) {
        box.innerHTML = '👤 Por ahora sólo hay <b>un agente</b> en este equipo, ' +
          'así que no hay con quién hablar. En cuanto crees otro, se verán entre ellos.';
      } else if (st.enabled) {
        box.innerHTML = '✅ <b>Activado</b> — tus agentes pueden preguntarse entre ' +
          'ellos <b>por donde el mapa de arriba lo permita</b>.<br><span class="muted">Van ' +
          used + ' de ' + cap + ' llamadas esta hora.</span>';
      } else {
        box.innerHTML = '⛔ <b>Desactivado</b> — y esto manda sobre el mapa: ningún ' +
          'agente puede escribirle a otro, tenga el enlace que tenga. Si uno lo intenta, ' +
          'se le dice que no y ahí queda.';
      }
      if (el("icTurns")) el("icTurns").value = st.max_turns || 8;
      if (el("icHour")) el("icHour").value = st.hourly_limit || 30;
      var th = el("icThreads");
      if (th) {
        var rows = (st.threads || []);
        th.innerHTML = rows.length
          ? '<b class="small">Conversaciones recientes</b>' + rows.map(function (t) {
              return '<div class="row small" style="gap:8px;align-items:center">' +
                '<span class="muted">' + esc(t.from) + ' → ' + esc(t.to) + '</span>' +
                '<span class="muted">' + t.turns + ' turnos</span>' +
                '<a href="#" data-th="' + esc(t.id) + '" class="icShow">ver</a></div>';
            }).join("")
          : '';
        Array.prototype.forEach.call(th.querySelectorAll(".icShow"), function (a) {
          a.onclick = function (e) {
            e.preventDefault();
            api("intercom/thread", { thread: a.getAttribute("data-th") }).then(function (r) {
              var pre = document.createElement("pre");
              pre.className = "small";
              pre.style.cssText = "white-space:pre-wrap;max-height:300px;overflow:auto";
              pre.textContent = (r && r.text) || "";
              a.parentNode.parentNode.appendChild(pre);
              a.style.display = "none";
            });
          };
        });
      }
    }
    function loadIc() { api("intercom/status", {}).then(paintIc); }
    TEAM.reloadIc = loadIc;   // so a team edit can refresh the quota line below it
    function icSave(patch, label) {
      icPill.style.display = "inline-flex";
      runTest(this, icPill, function () { return api("intercom/save", patch); },
              label || "Guardando\u2026").then(paintIc);
    }
    if (el("icOn")) el("icOn").onclick = function () {
      icSave.call(this, { enabled: true }, "Activando\u2026");
    };
    if (el("icOff")) el("icOff").onclick = function () {
      icSave.call(this, { enabled: false }, "Desactivando\u2026");
    };
    if (el("icSave")) el("icSave").onclick = function () {
      icSave.call(this, { max_turns: el("icTurns") ? el("icTurns").value : null,
                          hourly_limit: el("icHour") ? el("icHour").value : null });
    };
    if (el("icBox")) loadIc();

    // ── conversation lifetime ──────────────────────────────────────────────
    // Server-owned like the escalation panel, and for a stronger reason: the agent itself
    // can change this (tools/conversation_policy.py), so a value cached in the browser
    // would quietly overwrite a choice the agent made on the owner's behalf.
    var polPill = el("polPill");
    var POL = { policy: {}, defaults: {}, presets: [], preset: "", ctx: 0,
                configured: false, loaded: false };

    // Mirrors context_policy.trigger_tokens() so the summary shows the size Hermes will
    // ACTUALLY use: it never triggers under 64k tokens whatever the percentage says, and
    // raises the trigger to 75% for windows under 512k.
    function polTokens(pct, ctx) {
      if (!ctx || ctx <= 0) return 0;
      var p = ctx < 512000 ? Math.max(pct, 0.75) : pct;
      var v = Math.max(Math.floor(ctx * p), 64000);
      if (v >= ctx) return Math.max(1, Math.min(Math.floor(ctx * 0.85), ctx - 1));
      return v;
    }
    function polSay(p) {
      var mins = p.idle_minutes || 0, first;
      var when = mins < 60 ? (mins + " min")
        : (String(Math.round(mins / 6) / 10).replace(/\.0$/, "") + " h");
      var hh = ("0" + (p.at_hour || 0)).slice(-2) + ":00";
      if (p.mode === "both") first = "Empieza de cero tras " + when + " sin hablar, y cada día a las " + hh;
      else if (p.mode === "idle") first = "Empieza de cero tras " + when + " sin hablar";
      else if (p.mode === "daily") first = "Empieza de cero cada día a las " + hh;
      else first = "No empieza de cero nunca por su cuenta";
      if (!p.compact) return first + ". No resume: la conversación crece sin límite.";
      var t = polTokens(p.compact_at || 0.1, POL.ctx);
      return first + ". Resume al llegar a " +
        (t ? ("unos " + t.toLocaleString("es") + " tokens") :
             (Math.round((p.compact_at || 0) * 100) + "% de su memoria")) + ".";
    }
    function polPresetRow(pr) {
      return '<label class="row" style="gap:8px;align-items:flex-start;padding:6px 0;' +
        'border-bottom:1px solid var(--line-2)">' +
        '<input type="radio" name="polpreset" data-pol="' + esc(pr.id) + '"' +
        (POL.preset === pr.id ? " checked" : "") + '>' +
        '<span class="grow"><b class="small">' + esc(pr.label) + '</b><br>' +
        '<span class="muted small">' + esc(pr.note) + '</span></span></label>';
    }
    function paintPol() {
      if (!POL.loaded) return;
      var box = el("polPresets"), warn = el("polWarn");
      if (warn) {
        warn.innerHTML = POL.configured ? "" :
          '<div class="callout small">Este agente todavía usa los valores de fábrica de ' +
          'Hermes: <b>no empieza de cero nunca</b> y sólo resume al medio millón de tokens. ' +
          'Elige uno de abajo y guarda.</div>';
      }
      if (box) {
        box.innerHTML = POL.presets.map(polPresetRow).join("") +
          (POL.preset === "personalizado" ?
            '<div class="small muted" style="padding:6px 0">Ahora mismo tienes una ' +
            'combinación propia (ver «Ajustes finos»).</div>' : "");
        Array.prototype.forEach.call(box.querySelectorAll("[data-pol]"), function (r) {
          r.onchange = function () {
            POL.preset = r.getAttribute("data-pol");
            var found = null;
            POL.presets.forEach(function (p) { if (p.id === POL.preset) found = p; });
            if (found) POL.policy = polMerge(found.values);
            paintPol();
          };
        });
      }
      [["polMode", "mode"], ["polIdle", "idle_minutes"], ["polHour", "at_hour"]]
        .forEach(function (pr) { var i = el(pr[0]); if (i) i.value = POL.policy[pr[1]]; });
      if (el("polPct")) el("polPct").value = Math.round((POL.policy.compact_at || 0) * 100);
      var s = el("polSummary");
      if (s) s.innerHTML = "📋 " + esc(polSay(POL.policy));
    }
    // A preset names only what it changes, and the rest comes from Olivaw's defaults —
    // NOT from whatever is configured now. That is what context_policy.preset_policy()
    // does on the server and in the CLI, and this preview has to agree with it: a panel
    // that shows one thing and saves another is worse than no preview.
    function polMerge(values) {
      var out = {}, k;
      for (k in POL.defaults) if (POL.defaults.hasOwnProperty(k)) out[k] = POL.defaults[k];
      for (k in (values || {})) if (values.hasOwnProperty(k)) out[k] = values[k];
      return out;
    }
    function polRead() {
      var m = el("polMode"), i = el("polIdle"), h = el("polHour"), p = el("polPct");
      if (m) POL.policy.mode = m.value;
      if (i) POL.policy.idle_minutes = parseInt(i.value, 10) || POL.policy.idle_minutes;
      if (h) POL.policy.at_hour = parseInt(h.value, 10) || 0;
      if (p) POL.policy.compact_at = (parseFloat(p.value) || 10) / 100;
      POL.preset = "personalizado";
    }
    ["polMode", "polIdle", "polHour", "polPct"].forEach(function (id) {
      var i = el(id);
      if (i) i.onchange = function () { polRead(); var s = el("polSummary");
        if (s) s.innerHTML = "📋 " + esc(polSay(POL.policy)); };
    });
    function loadPol() {
      api("policy/get", { profile: prof }).then(function (r) {
        if (!r || !r.ok) return;
        POL.policy = r.policy || {}; POL.presets = r.presets || [];
        POL.defaults = r.defaults || {};
        POL.preset = r.preset || ""; POL.ctx = r.context_length || 0;
        POL.configured = !!r.configured; POL.loaded = true;
        paintPol();
      });
    }
    if (el("polSave")) el("polSave").onclick = function () {
      polPill.style.display = "inline-flex";
      // The gateway holds this setting in memory from boot, so saving restarts it — which
      // drops whatever turn is in flight. Say so before doing it, not after.
      runTest(this, polPill, function () {
        return api("policy/save", { profile: prof, preset: POL.preset, policy: POL.policy });
      }, "Guardando y reiniciando…").then(function () { loadPol(); });
    };
    if (el("polPresets")) loadPol();

    wireEscalation();
    loadGrouping();
    loadLimits();

    // Google Workspace (Gmail platform + Google Chat)
    var gwPill = el("gwPill"), gp = el("gwProv");
    function applyGw() {
      var o = (META.google_presets || {})[S.gw_prov || "gmail"];
      if (!o) return;
      if ((S.gw_prov || "gmail") !== "other") { S.gw_smtp = o.smtp_host; S.gw_imap = o.imap_host; }
      if (el("gwSmtp")) el("gwSmtp").value = S.gw_smtp || "";
      if (el("gwImap")) el("gwImap").value = S.gw_imap || "";
      var n = el("gwNote");
      if (n) n.innerHTML = esc(o.note || "") + (o.link ? ' <a href="' + esc(o.link) +
        '" target="_blank" rel="noopener noreferrer">crear contraseña de aplicación</a>' : "");
      save();
    }
    if (gp) { gp.onchange = function () { S.gw_prov = gp.value; applyGw(); }; if (!S.gw_prov) S.gw_prov = "gmail"; applyGw(); }
    [["gwAddr", "gw_addr"], ["gwSmtp", "gw_smtp"], ["gwImap", "gw_imap"], ["gwUsers", "gw_users"]].forEach(function (pr) {
      var i = el(pr[0]); if (i) i.oninput = function () { S[pr[1]] = i.value; save(); };
    });
    if (el("gwSave")) el("gwSave").onclick = function () {
      gwPill.style.display = "inline-flex";
      runTest(this, gwPill, function () {
        return api("channel/email-platform-save", {
          profile: prof, address: S.gw_addr || "", password: (el("gwPass") || {}).value || "",
          smtp_host: S.gw_smtp || "", imap_host: S.gw_imap || "",
          allowed_users: S.gw_users || S.gw_addr || ""
        });
      }, "Conectando…").then(function (r) { if (r && r.ok) toast("Correo conectado ✉️"); });
    };
    if (el("gcSave")) el("gcSave").onclick = function () {
      gwPill.style.display = "inline-flex";
      runTest(this, gwPill, function () {
        return api("channel/gchat-save", { profile: prof,
          service_account: (el("gcJson") || {}).value || "",
          allowed_users: (el("gcUsers") || {}).value || "" });
      }, "Conectando…");
    };

    var slackPill = el("slackPill");
    if (el("slackMan")) el("slackMan").onclick = function () {
      var b = this; b.disabled = true;
      api("channel/slack-manifest", { profile: prof }).then(function (r) {
        b.disabled = false;
        if (r && r.ok) { el("slackManWrap").style.display = "block"; el("slackManTxt").textContent = r.manifest; }
        else { slackPill.style.display = "inline-flex"; slackPill.className = "pill err"; slackPill.textContent = "✕ " + (r && r.detail); }
      });
    };
    if (el("slackSetup")) el("slackSetup").onclick = function () {
      slackPill.style.display = "inline-flex";
      runTest(this, slackPill, function () { return api("channel/slack-setup", { profile: prof }); }, "Abriendo…");
    };

    var whName = el("whName"), whDesc = el("whDesc"), whPill = el("whPill");
    if (whName) whName.oninput = function () { S.wh_name = whName.value.trim(); save(); };
    if (whDesc) whDesc.oninput = function () { S.wh_desc = whDesc.value; save(); };
    if (el("whAdd")) el("whAdd").onclick = function () {
      whPill.style.display = "inline-flex";
      runTest(this, whPill, function () {
        return api("channel/webhook-add", { profile: prof, name: S.wh_name, description: S.wh_desc, deliver: "telegram" });
      }, "Creando…");
    };
    if (el("whTest")) el("whTest").onclick = function () {
      whPill.style.display = "inline-flex";
      runTest(this, whPill, function () { return api("channel/webhook-test", { profile: prof, name: S.wh_name }); });
    };

    // Email
    var prov = el("smtpProv");
    function applyProvider() {
      var p = (META.smtp_providers || []).filter(function (x) { return x.id === S.smtp.provider; })[0];
      if (!p) return;
      if (p.id !== "other") { S.smtp.host = p.host; S.smtp.port = p.port; S.smtp.secure = p.secure; }
      if (el("smtpHost")) el("smtpHost").value = S.smtp.host || "";
      if (el("smtpPort")) el("smtpPort").value = S.smtp.port || 587;
      var note = el("smtpNote");
      if (note) note.innerHTML = esc(p.note || "") + (p.link ? ' <a href="' + esc(p.link) + '" target="_blank" rel="noopener noreferrer">obtener contraseña</a>' : "");
      save();
    }
    if (prov) { prov.onchange = function () { S.smtp.provider = prov.value; applyProvider(); }; applyProvider(); }
    [["smtpHost", "host"], ["smtpPort", "port"], ["smtpUser", "user"], ["smtpPass", "password"], ["smtpTo", "to_addr"]].forEach(function (pair) {
      var inp = el(pair[0]); if (inp) inp.oninput = function () { S.smtp[pair[1]] = inp.value; save(); };
    });
    var smtpPill = el("smtpPill");
    function smtpBody() {
      return { profile: prof, workspace: ws, host: S.smtp.host, port: S.smtp.port, user: S.smtp.user,
               password: S.smtp.password, from_addr: S.smtp.user, secure: S.smtp.secure, to_addr: S.smtp.to_addr };
    }
    if (el("smtpTest")) el("smtpTest").onclick = function () {
      smtpPill.style.display = "inline-flex";
      runTest(this, smtpPill, function () { return api("channel/email-test", smtpBody()); }, "Enviando…");
    };
    if (el("smtpSave")) el("smtpSave").onclick = function () {
      smtpPill.style.display = "inline-flex";
      runTest(this, smtpPill, function () { return api("channel/email-save", smtpBody()); }, "Guardando…")
        .then(function (r) { if (r && r.ok) toast("Correo configurado ✉️"); });
    };
  }

  // ── SOS console (an overlay, NOT a wizard step) ─────────────────────────────
  // The escape hatch: when the bridge/Hermes is down, Telegram is dead, so the owner can
  // still reach Claude Code from here — with the installation snapshot attached. We stream
  // every event (thinking, tool calls, tool results) so it's visible that it IS working.
  // Conversations live on the SERVER (each backed by a real Claude Code session), so they can
  // be reopened later and continued with the context still in place.
  var LIVE = null;   // transient: {question, events:[], done:false, reply:"", cursor:0}
  var SOS = { open: false, conv: null, turns: [], list: [] };

  // ── markdown → HTML ─────────────────────────────────────────────────────────
  // Claude answers in markdown; showing it raw ("**Terminus-8823**", ``` fences) reads as
  // broken to a non-technical owner. This is a deliberately small renderer: the source is
  // HTML-escaped FIRST and no raw HTML is ever passed through, so a reply — or a log line
  // quoted inside one — cannot inject markup. Links are limited to http(s).
  function mdHtml(src) {
    var text = String(src == null ? "" : src).replace(/\r\n/g, "\n");
    var fences = [], codes = [];

    // fenced blocks first, so nothing inside them gets markdown treatment
    text = text.replace(/```[ \t]*[\w+#.-]*[ \t]*\n([\s\S]*?)```/g, function (m, code) {
      fences.push('<pre class="md-pre"><code>' + esc(code.replace(/\n+$/, "")) + "</code></pre>");
      return "\u0001F" + (fences.length - 1) + "\u0001";
    });
    text = esc(text);                       // everything below operates on safe text
    text = text.replace(/`([^`\n]+)`/g, function (m, c) {
      codes.push("<code>" + c + "</code>");
      return "\u0001C" + (codes.length - 1) + "\u0001";
    });

    function inline(s) {
      return s
        .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,
          '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
        .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g,
          '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>')
        .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
        .replace(/__([^_\n]+)__/g, "<strong>$1</strong>")
        .replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>")
        .replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
    }

    var lines = text.split("\n"), out = [], para = [], i = 0;
    function flush() {
      if (para.length) out.push("<p>" + inline(para.join("<br>")) + "</p>");
      para = [];
    }
    while (i < lines.length) {
      var ln = lines[i], t = ln.trim();
      if (/^\u0001F\d+\u0001$/.test(t)) { flush(); out.push(t); i++; continue; }
      var h = /^(#{1,6})\s+(.*)$/.exec(t);
      if (h) {
        flush();
        var lvl = h[1].length <= 1 ? 3 : 4;
        out.push("<h" + lvl + ">" + inline(h[2]) + "</h" + lvl + ">");
        i++; continue;
      }
      if (/^(?:[-*_]\s*){3,}$/.test(t)) { flush(); out.push("<hr>"); i++; continue; }
      if (/^&gt;\s?/.test(t)) {
        flush();
        var quote = [];
        while (i < lines.length && /^\s*&gt;\s?/.test(lines[i])) {
          quote.push(lines[i].replace(/^\s*&gt;\s?/, "")); i++;
        }
        out.push("<blockquote>" + inline(quote.join("<br>")) + "</blockquote>");
        continue;
      }
      var isUl = /^[-*•]\s+\S/.test(t), isOl = /^\d{1,2}[.)]\s+\S/.test(t);
      if (isUl || isOl) {
        flush();
        var items = [], tag = isUl ? "ul" : "ol";
        while (i < lines.length) {
          var lt = lines[i].trim();
          var m = isUl ? /^[-*•]\s+(.*)$/.exec(lt) : /^\d{1,2}[.)]\s+(.*)$/.exec(lt);
          if (!m) {
            // a wrapped continuation line belongs to the item above it
            if (items.length && lt && !/^([-*•]|\d{1,2}[.)])\s/.test(lt) &&
                /^\s{2,}/.test(lines[i])) {
              items[items.length - 1] += " " + lt; i++; continue;
            }
            break;
          }
          items.push(m[1]); i++;
        }
        out.push("<" + tag + ">" + items.map(function (x) {
          return "<li>" + inline(x) + "</li>";
        }).join("") + "</" + tag + ">");
        continue;
      }
      if (!t) { flush(); i++; continue; }
      para.push(t); i++;
    }
    flush();

    return out.join("")
      .replace(/\u0001C(\d+)\u0001/g, function (m, n) { return codes[+n] || ""; })
      .replace(/\u0001F(\d+)\u0001/g, function (m, n) { return fences[+n] || ""; });
  }

  // ── "Claude is asking you something" → an answer form ───────────────────────
  // A reply can end in up to four questions (see rescue.parse_ask). Each becomes buttons —
  // single- or multi-select — and the owner can go past just picking: type a different answer,
  // attach a comment to any option they picked, and leave one general comment about the whole
  // set. What we send back is the exact option wording plus those comments, so Claude gets an
  // unambiguous answer and the owner never has to retype anything.
  function normalizeAsk(a) {
    if (!a) return null;
    var qs = a.questions;
    // turns stored before multi-question support carry the flat single-question shape
    if (!qs && a.options) {
      qs = [{ id: "q1", header: "", question: a.question, options: a.options,
              multi: !!a.multi, allow_free: a.allow_free !== false }];
    }
    qs = (qs || []).filter(function (q) { return q && (q.options || []).length; });
    if (!qs.length) return null;
    return { questions: qs, allow_general: a.allow_general !== false };
  }

  function askHtml(ask, interactive) {
    var a = normalizeAsk(ask);
    if (!a) return "";
    var many = a.questions.length > 1;
    var body = a.questions.map(function (q, qi) {
      var opts = (q.options || []).map(function (o, oi) {
        return '<button type="button" class="ask-opt" data-oi="' + oi + '"' +
          (interactive ? "" : " disabled") + '>' +
          '<span class="ask-opt-lbl">' + esc(o.label) + '</span>' +
          (o.detail ? '<span class="ask-opt-detail">' + esc(o.detail) + '</span>' : '') +
          '</button>';
      }).join("");
      // One comment row per option, kept in the DOM and revealed when that option is picked,
      // so switching selections never loses what was already typed.
      var notes = (q.options || []).map(function (o, oi) {
        return '<label class="ask-note" data-oi="' + oi + '" hidden>' +
          '<span class="ask-note-for">' + esc(o.label) + '</span>' +
          '<input type="text" placeholder="comentario sobre esta opción (opcional)"></label>';
      }).join("");
      return '<div class="ask-q" data-qi="' + qi + '" data-multi="' + (q.multi ? 1 : 0) + '">' +
        '<div class="ask-q-head">' +
        (many ? '<span class="ask-num">' + (qi + 1) + '</span>' : '') +
        (q.header ? '<span class="ask-chip">' + esc(q.header) + '</span>' : '') +
        '<b>' + esc(q.question || "¿Cómo quieres seguir?") + '</b>' +
        (q.multi ? ' <span class="muted small">· puedes elegir varias</span>' : '') +
        '</div><div class="ask-opts">' + opts + '</div>' +
        (interactive ? '<div class="ask-notes">' + notes + '</div>' +
          (q.allow_free === false ? '' :
            '<input class="ask-free" type="text" placeholder="…o escribe otra respuesta">') : '') +
        '</div>';
    }).join("");

    return '<div class="ask-tool' + (interactive ? '' : ' ask-done') + '">' +
      '<div class="ask-head">🤔 <b>' +
      (many ? "Claude te pregunta " + a.questions.length + " cosas" : "Claude te pregunta") +
      '</b></div>' + body +
      (interactive ? (
        (a.allow_general ? '<label class="ask-general"><span class="lab muted small">' +
          'Comentario general (opcional)</span>' +
          '<textarea rows="2" placeholder="Algo que quieras añadir sobre todo esto…">' +
          '</textarea></label>' : '') +
        '<div class="ask-actions">' +
        '<button class="btn btn-primary btn-sm ask-send">' +
        (many ? "Enviar respuestas" : "Enviar respuesta") + '</button>' +
        '<span class="muted small">Elige y, si quieres, añade comentarios. Ctrl+Enter envía.' +
        '</span></div>') : '') +
      '</div>';
  }

  // Pure function (no DOM) so the exact text Claude receives is easy to reason about and test.
  function composeAnswer(ask, answers) {
    var a = normalizeAsk(ask);
    if (!a) return "";
    var general = (answers.general || "").trim();
    var qs = a.questions;
    var answered = qs.map(function (q, qi) { return answers.questions[qi] || {}; });

    // The common case — one question, one option, nothing else — stays a plain sentence.
    if (qs.length === 1 && !general) {
      var one = answered[0];
      var picks = one.picks || [];
      if (picks.length === 1 && !(picks[0].note || "").trim() && !(one.free || "").trim()) {
        return picks[0].label;
      }
    }

    var lines = [qs.length > 1 ? "Respondo a tus preguntas:" : "Mi respuesta:"];
    qs.forEach(function (q, qi) {
      var ans = answered[qi];
      var picks = (ans.picks || []).filter(function (p) { return p.label; });
      var free = (ans.free || "").trim();
      lines.push("");
      lines.push((qs.length > 1 ? (qi + 1) + ") " : "") +
        (q.header ? "[" + q.header + "] " : "") + q.question);
      if (!picks.length && !free) {
        lines.push("   (sin responder)");
        return;
      }
      picks.forEach(function (p) {
        var note = (p.note || "").trim();
        lines.push("   - " + p.label + (note ? "  (comentario: " + note + ")" : ""));
      });
      if (free) lines.push("   - otra respuesta: " + free);
    });
    if (general) {
      lines.push("");
      lines.push("Comentario general: " + general);
    }
    return lines.join("\n");
  }

  function wireAsk() {
    var tool = document.querySelector("#rescueMsgs .ask-tool:not(.ask-done)");
    if (!tool || !SOS.conv) return;
    var ask = normalizeAsk(LIVE ? LIVE.ask
      : ((SOS.turns || []).length ? SOS.turns[SOS.turns.length - 1].ask : null));
    if (!ask) return;

    function syncNotes(qEl) {
      Array.prototype.forEach.call(qEl.querySelectorAll(".ask-note"), function (n) {
        var oi = n.getAttribute("data-oi");
        var opt = qEl.querySelector('.ask-opt[data-oi="' + oi + '"]');
        if (opt && opt.classList.contains("sel")) n.removeAttribute("hidden");
        else n.setAttribute("hidden", "");      // text is kept, just not sent
      });
    }

    function collect() {
      var out = { questions: [], general: "" };
      var gen = tool.querySelector(".ask-general textarea");
      out.general = gen ? gen.value : "";
      Array.prototype.forEach.call(tool.querySelectorAll(".ask-q"), function (qEl) {
        var picks = [];
        Array.prototype.forEach.call(qEl.querySelectorAll(".ask-opt.sel"), function (b) {
          var oi = b.getAttribute("data-oi");
          var note = qEl.querySelector('.ask-note[data-oi="' + oi + '"] input');
          picks.push({ label: b.querySelector(".ask-opt-lbl").textContent,
                       note: note ? note.value : "" });
        });
        var free = qEl.querySelector(".ask-free");
        out.questions.push({ picks: picks, free: free ? free.value : "" });
      });
      return out;
    }

    function send() {
      if (tool.classList.contains("ask-done")) return;
      var answers = collect();
      var got = answers.questions.some(function (q) {
        return (q.picks || []).length || (q.free || "").trim();
      });
      if (!got) { toast("Elige una opción o escribe tu respuesta."); return; }
      var msg = composeAnswer(ask, answers);
      if (!msg.trim()) { toast("No pude leer tu respuesta."); return; }
      tool.classList.add("ask-done");
      Array.prototype.forEach.call(tool.querySelectorAll("button,input,textarea"),
        function (n) { n.disabled = true; });
      sendTurn(msg);
    }

    Array.prototype.forEach.call(tool.querySelectorAll(".ask-q"), function (qEl) {
      var multi = qEl.getAttribute("data-multi") === "1";
      Array.prototype.forEach.call(qEl.querySelectorAll(".ask-opt"), function (b) {
        b.onclick = function () {
          if (multi) {
            b.classList.toggle("sel");
          } else {
            var was = b.classList.contains("sel");
            Array.prototype.forEach.call(qEl.querySelectorAll(".ask-opt"),
              function (x) { x.classList.remove("sel"); });
            if (!was) b.classList.add("sel");     // clicking the pick again clears it
          }
          syncNotes(qEl);
          var sb = tool.querySelector(".ask-send");
          if (sb) sb.classList.add("ask-ready");
        };
      });
      syncNotes(qEl);
    });

    var sb = tool.querySelector(".ask-send");
    if (sb) sb.onclick = send;
    // Enter on a one-line field sends; Ctrl+Enter sends from anywhere in the form.
    Array.prototype.forEach.call(tool.querySelectorAll('input[type="text"]'), function (inp) {
      inp.onkeydown = function (ev) {
        if (ev.key === "Enter") { ev.preventDefault(); send(); }
      };
    });
    tool.onkeydown = function (ev) {
      if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); send(); }
    };
  }

  function evHtml(e) {
    var k = e.kind;
    if (k === "system") {
      return '<div class="ev ev-sys">⚙️ ' + esc(e.text) + '</div>';
    }
    if (k === "thinking") {
      return '<details class="ev ev-think" open><summary>💭 Razonando…</summary>' +
        '<div class="ev-body">' + esc(e.text) + '</div></details>';
    }
    if (k === "tool") {
      return '<div class="ev ev-tool">🔧 <b>' + esc(e.name || "herramienta") + '</b> ' +
        '<code>' + esc(e.text) + '</code></div>';
    }
    if (k === "tool_result") {
      return '<details class="ev ev-res"><summary>📄 resultado</summary>' +
        '<pre class="ev-body">' + esc(e.text) + '</pre></details>';
    }
    if (k === "text") {
      return '<div class="ev ev-text md">' + mdHtml(e.text) + '</div>';
    }
    if (k === "done") { return '<div class="ev ev-sys">✓ ' + esc(e.text) + '</div>'; }
    if (k === "error") { return '<div class="ev ev-err">✕ ' + esc(e.text) + '</div>'; }
    return '';
  }

  function turnHtml(t, interactive) {
    var out = '<div class="row" style="justify-content:flex-end">' +
      '<div class="card" style="max-width:82%;margin:0 0 10px;background:var(--panel-2)">' +
      '<div class="muted small" style="margin-bottom:4px">Tú</div>' +
      '<div style="white-space:pre-wrap">' + esc(t.question) + '</div></div></div>';
    // The model's answer arrives twice: streamed as `text` events, then again as the final
    // `reply`. Render it once — while streaming show the text events; once the reply is in,
    // drop the text events it already contains so the answer isn't duplicated.
    var reply = (t.reply || "").trim();
    var evs = (t.events || []).filter(function (e) {
      if (!reply || e.kind !== "text") return true;
      var txt = (e.text || "").trim();
      return !txt || reply.indexOf(txt) < 0;
    }).map(evHtml).join("");
    out += '<div class="card" style="margin:0 0 14px">' +
      '<div class="muted small" style="margin-bottom:6px">🤖 Claude' +
      (t.mode === "fix" ? ' <span class="badge">modo arreglo</span>' : '') + '</div>' +
      (evs ? '<div class="ev-list">' + evs + '</div>' : '') +
      (t.reply ? '<div class="ev-final md">' + mdHtml(t.reply) + '</div>' :
        (t.done ? '' : '<div class="ev ev-sys"><span class="spinner"></span> trabajando…</div>')) +
      askHtml(t.ask, !!interactive) +
      '</div>';
    return out;
  }

  function whenStr(ts) {
    if (!ts) return "";
    var d = new Date(ts * 1000), now = new Date();
    var same = d.toDateString() === now.toDateString();
    return same ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
                : d.toLocaleDateString([], { day: "2-digit", month: "short" });
  }

  function paintList() {
    var host = el("sosList");
    if (!host) return;
    if (!SOS.list.length) {
      host.innerHTML = '<div class="muted small" style="padding:14px 12px">Aún no hay ' +
        'conversaciones. Pregunta algo y quedará guardada aquí.</div>';
      return;
    }
    host.innerHTML = SOS.list.map(function (c) {
      var active = SOS.conv && SOS.conv.id === c.id;
      return '<div class="convo' + (active ? " active" : "") + '" data-id="' + esc(c.id) + '">' +
        '<div class="convo-top"><span class="convo-title">' + esc(c.title) + '</span>' +
        '<span class="convo-when">' + esc(whenStr(c.updated)) + '</span></div>' +
        '<div class="convo-sub">' + (c.archived ? "📦 archivo · " : "") +
        esc(String(c.turns)) + (c.turns === 1 ? " mensaje" : " mensajes") +
        (c.preview ? ' · ' + esc(c.preview.slice(0, 46)) : '') + '</div>' +
        '<button class="convo-del" data-del="' + esc(c.id) + '" title="Borrar">✕</button></div>';
    }).join("");
    Array.prototype.forEach.call(host.querySelectorAll(".convo"), function (node) {
      node.onclick = function (ev) {
        if (ev.target && ev.target.getAttribute("data-del")) return;
        openConv(node.getAttribute("data-id"));
      };
    });
    Array.prototype.forEach.call(host.querySelectorAll("[data-del]"), function (b) {
      b.onclick = function (ev) {
        ev.stopPropagation();
        var id = b.getAttribute("data-del");
        api("rescue/delete", { id: id }).then(function (r) {
          if (!r || !r.ok) { toast((r && r.detail) || "No pude borrarla."); return; }
          if (SOS.conv && SOS.conv.id === id) { SOS.conv = null; SOS.turns = []; paintMsgs(); }
          loadList();
        });
      };
    });
  }

  function loadList() {
    return api("rescue/conversations", { limit: 40 }).then(function (r) {
      SOS.list = (r && r.ok && r.conversations) || [];
      paintList();
      return SOS.list;
    });
  }

  function paintMsgs(force) {
    var msgs = el("rescueMsgs");
    var stick = force || atBottom();
    var turns = SOS.turns || [];
    var live = !!LIVE, archived = !!(SOS.conv && SOS.conv.archived);
    if (msgs) {
      msgs.innerHTML = turns.map(function (t, i) {
        return turnHtml(t, i === turns.length - 1 && !live && !archived);
      }).join("");
    }
    var head = el("sosConvTitle");
    if (head) {
      head.textContent = SOS.conv ? (SOS.conv.title || "Conversación")
                                  : "Nueva conversación";
    }
    var badge = el("sosConvBadge");
    if (badge) {
      var arch = SOS.conv && SOS.conv.archived;
      badge.innerHTML = SOS.conv
        ? (arch ? '<span class="badge">solo lectura</span>'
                : '<span class="muted small">Olivaw recuerda esta conversación</span>')
        : '<span class="muted small">Cuéntame qué está pasando</span>';
    }
    var comp = el("sosCompose");
    if (comp) comp.style.display = (SOS.conv && SOS.conv.archived) ? "none" : "";
    wireAsk();
    paintLive(stick);
  }

  function paintLive(force) {
    var host = el("rescueLive");
    if (!host) return;
    var stick = force || atBottom();
    host.innerHTML = LIVE ? turnHtml(LIVE) : "";
    if (stick) scrollDown();
  }

  // "Following the conversation" means parked at (or within 1% of) the bottom. If the owner
  // scrolled up to read something, new events must not drag them back down.
  function atBottom() {
    var sc = el("sosScroll");
    if (!sc) return true;
    var slack = Math.max(24, sc.scrollHeight * 0.01);
    return (sc.scrollHeight - sc.scrollTop - sc.clientHeight) <= slack;
  }

  function scrollDown() {
    var sc = el("sosScroll");
    if (sc) sc.scrollTop = sc.scrollHeight;
  }

  function openConv(id) {
    api("rescue/conversation", { id: id }).then(function (r) {
      if (!r || !r.ok) { toast((r && r.detail) || "No pude abrirla."); loadList(); return; }
      SOS.conv = r.conversation;
      SOS.turns = r.conversation.turns || [];
      paintList(); paintMsgs(true); scrollDown();
    });
  }

  function newConv() {
    SOS.conv = null; SOS.turns = [];
    paintList(); paintMsgs();
    var q = el("rescueQ"); if (q) { q.value = ""; q.focus(); }
  }

  function loadStatus() {
    var box = el("rescueStatus");
    if (!box) return;
    api("rescue/context", {}).then(function (c) {
      if (!box) return;
      if (!c || !c.ok) { box.innerHTML = '<span class="muted small">No pude leer el estado.</span>'; return; }
      // Name the brain this install actually runs, everywhere the console mentions it.
      // The server decided which brain this is and what to call it (rescue.engine_status,
      // which asks the RUNNING bridge). Mapping the string here as well was how the page
      // ended up saying "Claude Code" on a Codex install: two places deciding the same
      // thing, and only one of them had the evidence.
      var est = c.engine_status || {};
      paintSosLabels(est.label || (c.engine === "codex" ? "Codex" : "Claude Code"));
      // A brain that is configured but whose CLI is missing is the one failure the console
      // cannot talk its way out of - it is the thing it would run. Say so up front rather
      // than letting the first question fail with "not installed".
      var warnBox = el("sosBrainWarn");
      if (warnBox) {
        warnBox.innerHTML = (est.available === false)
          ? '<div class="callout warn small">' + esc(est.detail || "") + '</div>' : "";
      }
      var b = (c.bridges || []).map(function (x) {
        return '<span class="pill ' + (x.up ? "ok" : "err") + '" style="margin:0 6px 0 0">' +
          (x.up ? "✓" : "✕") + " puente :" + esc(x.port) + '</span>';
      }).join("");
      box.innerHTML = '<div class="row" style="flex-wrap:wrap;gap:6px">' + b +
        '<span class="pill ' + (c.hermes_installed ? "ok" : "err") + '" style="margin:0">' +
        (c.hermes_installed ? "✓" : "✕") + ' Hermes</span>' +
        (function () {
          var cx = c.engine === "codex";
          var okCli = cx ? c.codex_installed : c.claude_installed;
          return '<span class="pill ' + (okCli ? "ok" : "err") + '" style="margin:0">' +
            (okCli ? "✓" : "✕") + (cx ? " Codex" : " Claude") + '</span>';
        })() +
        '<span class="muted small" style="margin-left:auto">v' + esc(c.version || "?") + '</span></div>' +
        (c.bridge_down ? '<div class="callout warn small" style="margin:10px 0 0">El puente no responde: ' +
          'por eso tu agente no contesta en Telegram. Pregunta abajo y te digo cómo revivirlo.</div>' : "");
    });
  }

  function pollLive() {
    if (!LIVE || !LIVE.job_id) return;
    api("rescue/poll", { job_id: LIVE.job_id, cursor: LIVE.cursor || 0 }).then(function (r) {
      if (!LIVE) return;
      if (!r || !r.ok) {
        LIVE.events.push({ kind: "error", text: (r && r.detail) || "Se perdió la consulta." });
        LIVE.done = true; paintLive(); finishLive(); return;
      }
      (r.events || []).forEach(function (e) { LIVE.events.push(e); });
      LIVE.cursor = r.cursor || LIVE.cursor;
      if (r.reply) LIVE.reply = r.reply;
      if (r.ask) LIVE.ask = r.ask;
      LIVE.done = !!r.done;
      paintLive();
      if (!LIVE.done) setTimeout(pollLive, 800); else finishLive();
    }).catch(function (e) {
      if (!LIVE) return;
      LIVE.events.push({ kind: "error", text: String(e) });
      LIVE.done = true; paintLive(); finishLive();
    });
  }

  function finishLive() {
    if (!LIVE) return;
    var cid = LIVE.conversation_id;
    // Adopt the finished turn locally FIRST. This used to null LIVE - the only copy of the
    // answer on screen - and then hope rescue/conversation handed it back. When that call
    // failed, or simply ran before the turn had been written, the question and the answer
    // vanished with nothing left to reopen. Reported as "the response arrived and then the
    // message was deleted". The reload below is now a reconciliation, never the only copy.
    var justDone = { ts: Date.now() / 1000, question: LIVE.question, mode: LIVE.mode,
                     reply: LIVE.reply || "", ask: LIVE.ask || null,
                     events: LIVE.events || [] };
    LIVE = null;
    SOS.turns = (SOS.turns || []).concat([justDone]);
    paintMsgs(true);
    var sb = el("rescueSend"); if (sb) { sb.disabled = false; sb.textContent = "Preguntar"; }
    if (!cid) { loadList(); return; }
    // The server owns the transcript, so prefer its version - but only when it actually has
    // one at least as complete as what we are holding. A short answer must never overwrite
    // a longer transcript.
    api("rescue/conversation", { id: cid }).then(function (r) {
      var stick = atBottom();
      var srv = (r && r.ok && r.conversation) ? r.conversation : null;
      if (srv && (srv.turns || []).length >= (SOS.turns || []).length) {
        SOS.conv = srv;
        SOS.turns = srv.turns || [];
      } else if (srv) {
        // Keep our turns; take the metadata (title, session, archived flag).
        var mine = SOS.turns;
        SOS.conv = srv;
        SOS.turns = mine;
      }
      paintMsgs(stick); loadList(); if (stick) scrollDown();
    }).catch(function () { loadList(); });
  }

  function askSos() {
    var qEl = el("rescueQ");
    var q = (qEl && qEl.value) || "";
    if (!q.trim()) { toast("Escribe tu pregunta."); return; }
    if (qEl) qEl.value = "";
    sendTurn(q);
  }

  function sendTurn(q) {
    if (!q || !q.trim()) return;
    if (LIVE) { toast("Espera a que termine la consulta anterior."); return; }
    var fix = !!(el("rescueFix") && el("rescueFix").checked);
    var sb = el("rescueSend");
    if (sb) { sb.disabled = true; sb.textContent = "Trabajando…"; }
    LIVE = { question: q, mode: fix ? "fix" : "diagnose", events: [], cursor: 0,
             reply: "", done: false, job_id: null,
             conversation_id: SOS.conv ? SOS.conv.id : "" };
    paintLive(true);
    api("rescue/start", { question: q, allow_fix: fix,
                          conversation_id: SOS.conv ? SOS.conv.id : "" })
      .then(function (r) {
        if (!LIVE) return;
        if (!r || !r.ok) {
          LIVE.events.push({ kind: "error", text: (r && r.detail) || "No pude iniciar." });
          LIVE.done = true; paintLive(); finishLive(); return;
        }
        LIVE.job_id = r.job_id;
        LIVE.mode = r.mode || LIVE.mode;
        LIVE.conversation_id = r.conversation_id || LIVE.conversation_id;
        if (!SOS.conv || SOS.conv.id !== r.conversation_id) {
          SOS.conv = { id: r.conversation_id, title: r.title || "Conversación" };
          SOS.turns = SOS.turns || [];
          paintMsgs(); loadList();
        }
        pollLive();
      });
  }

  // This screen is Olivaw talking to its owner, so it says Olivaw - on a Claude machine and
  // on a Codex one alike. It used to introduce itself by the brain's brand name, which on a
  // Codex install made the help screen present itself as somebody else's product, and in
  // either case named something the owner never chose to talk to. The brain is still stated
  // where it is a technical fact: the event stream reports which CLI actually ran, and the
  // "cerebro" section is where it can be changed.
  function paintSosLabels(brain) {
    var sub = el("sosSub");
    if (sub) {
      sub.textContent = "Habla con Olivaw sobre tu instalación — sin pasar por tu agente";
    }
    Array.prototype.forEach.call(document.querySelectorAll("[data-brain-name]"), function (n) {
      n.textContent = "Habla con Olivaw";
    });
    var fab = el("sosFab");
    // The tooltip is the one place the brain stays visible: useful when diagnosing, and it
    // is not the label anybody reads first.
    if (fab) {
      fab.title = "¿Algo falla? Habla con Olivaw" + (brain ? " (motor: " + brain + ")" : "");
    }
    var foot = el("sosSideFoot");
    if (foot) {
      foot.textContent = "Se guardan en tu equipo y Olivaw mantiene el contexto: " +
        "puedes retomarlas cuando quieras.";
    }
  }

  function openSos(convId) {
    var sos = el("sos");
    if (!sos) return;
    SOS.open = true;
    sos.hidden = false;
    document.body.classList.add("sos-open");
    document.documentElement.style.overflow = "hidden";
    loadStatus();
    loadList().then(function (list) {
      var want = convId || (SOS.conv && SOS.conv.id);
      if (want) { openConv(want); return; }
      // Reopen where the owner left off — like coming back to a Claude Code session.
      var first = list.filter(function (c) { return !c.archived; })[0];
      if (first) openConv(first.id); else { paintMsgs(); }
    });
    var q = el("rescueQ"); if (q) setTimeout(function () { q.focus(); }, 60);
  }

  function closeSos() {
    var sos = el("sos");
    if (!sos) return;
    SOS.open = false;
    sos.hidden = true;
    document.body.classList.remove("sos-open");
    document.documentElement.style.overflow = "";
    if (location.hash) {
      try { history.replaceState(null, "", location.pathname + location.search); }
      catch (e) { location.hash = ""; }
    }
  }

  (function wireSos() {
    var hb = el("helpBtn");
    if (hb) hb.onclick = function () { openSos(); };
    // the floating twin, for when the sidebar is hidden
    var fab = el("sosFab");
    if (fab) fab.onclick = function () { openSos(); };
    if (el("sosClose")) el("sosClose").onclick = closeSos;
    if (el("sosNew")) el("sosNew").onclick = newConv;
    var send = el("rescueSend");
    if (send) send.onclick = askSos;
    var qbox = el("rescueQ");
    if (qbox) qbox.onkeydown = function (ev) {
      if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); askSos(); }
    };
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape" && SOS.open) closeSos();
    });
  })();
  // Telegram support, one click from anywhere (sidebar, SOS header, the floating 💬).
  // Connected to Olivaw HQ, the click asks HQ for a one-time link that also connects the
  // chat with this Olivaw, so support can look at it; otherwise, or if HQ does not answer,
  // it opens the plain bot, which passes the message on to a person all the same.
  var TG_SUPPORT = "https://t.me/olivaw_support_bot";
  function openTgSupport(ev) {
    if (ev) ev.preventDefault();
    // The tab is opened now, inside the click, or the browser blocks it as a popup; it is
    // pointed at the link once HQ has answered.
    var w = null;
    try { w = window.open("", "_blank"); } catch (e) { w = null; }
    function go(link) {
      if (w && !w.closed) {
        try { w.opener = null; } catch (e) { /* cross-origin already */ }
        w.location.href = link;
      } else {
        location.href = link;
      }
    }
    var done = false;
    var timer = setTimeout(function () { if (!done) { done = true; go(TG_SUPPORT); } }, 8000);
    api("hq/support/telegram", {}).then(function (r) {
      if (done) return;
      done = true; clearTimeout(timer);
      go(r && r.ok && /^https:\/\/t\.me\/[A-Za-z0-9_]+\?start=[A-Za-z0-9_-]+$/.test(r.link || "")
         ? r.link : TG_SUPPORT);
    }, function () {
      if (done) return;
      done = true; clearTimeout(timer);
      go(TG_SUPPORT);
    });
  }
  (function wireTgHelp() {
    Array.prototype.forEach.call(document.querySelectorAll(".tg-help"), function (a) {
      a.onclick = openTgSupport;
    });
  })();
  // ── boot ──────────────────────────────────────────────────────────────
  // ── the opening ─────────────────────────────────────────────────────────────
  // Olivaw checks a fair amount when it opens, and it used to do all of it behind one grey
  // line reading "Revisando tu computadora…". That reads as a hang, and it spends the one
  // moment the owner is definitely watching on nothing.
  //
  // So the splash ticks off each check AS IT REALLY LANDS. The progress is genuine - every
  // row is a call that resolved - which is the difference between a slow machine looking
  // busy and looking broken. A fake progress bar would have been less code and a small lie.
  var BOOT = {
    steps: [
      { id: "state", label: "Leyendo tu equipo" },
      { id: "agents", label: "Buscando tus agentes" },
      { id: "brain", label: "Comprobando el cerebro" },
      { id: "conn", label: "Viendo cómo está conectado" },
    ],
    at: 0, t0: 0, done: false,
  };

  function bootPaint() {
    var ul = el("bootSteps");
    if (!ul) return;
    ul.innerHTML = BOOT.steps.map(function (s, i) {
      var cls = s.bad ? "bad" : (i < BOOT.at ? "done" : (i === BOOT.at ? "on" : ""));
      var mark = s.bad ? "!" : (i < BOOT.at ? "✓" : "");
      return '<li class="' + cls + '"><span class="boot-tick">' + mark + '</span>' +
        esc(s.label) + '</li>';
    }).join("");
  }

  function bootStep(id, bad) {
    for (var i = 0; i < BOOT.steps.length; i++) {
      if (BOOT.steps[i].id === id) {
        if (bad) BOOT.steps[i].bad = true;
        BOOT.at = Math.max(BOOT.at, i + 1);
        break;
      }
    }
    bootPaint();
  }

  function bootSay(text) {
    var n = el("bootSub");
    if (n) n.textContent = text;
  }

  // A minimum on screen, because the alternative is a flash. On a warm machine every call
  // resolves in well under a second, and a splash that appears and vanishes inside 200ms
  // reads as a glitch rather than as an opening.
  var BOOT_MIN_MS = 900;
  // ...and a ceiling. If a check hangs - a wedged gateway, a CLI that never returns - the
  // console underneath is perfectly usable, and a splash that waits forever turns a slow
  // check into a dead app.
  var BOOT_MAX_MS = 9000;

  function bootDone() {
    if (BOOT.done) return;
    BOOT.done = true;
    var wait = Math.max(0, BOOT_MIN_MS - (Date.now() - BOOT.t0));
    setTimeout(function () {
      var b = el("boot");
      if (!b) return;
      if (b.classList && b.classList.add) b.classList.add("gone");
      // Taken out of the document rather than just hidden: it covers the whole viewport,
      // and a transition that never fires (reduced motion, a stalled tab) would otherwise
      // leave an invisible sheet over everything the owner is trying to click.
      setTimeout(function () { if (b.remove) b.remove(); }, 600);
    }, wait);
  }

  function boot() {
    BOOT.t0 = Date.now();
    bootPaint();
    setTimeout(bootDone, BOOT_MAX_MS);
    // The panel still gets its own placeholder: the splash sits over it, and if anything
    // here throws, what is underneath must not be an empty white page.
    el("panel").innerHTML = '<div style="text-align:center;padding:60px 0;color:var(--muted)">' +
      '<div class="spinner" style="margin:0 auto 14px;width:26px;height:26px;color:var(--accent)"></div>' +
      'Revisando tu computadora…</div>';
    api("state", {}).then(function (st) {
      bootStep("state", !(st && st.ok));
      bootSay(st && st.ok ? "Reconociendo lo que ya tienes…" : "Sigo, pero algo no contestó…");
      if (st && st.ok) {
        META.providers = st.providers || [];
        META.usecases = st.usecases || [];
        META.starters = st.starters || [];
        META.hermes = st.hermes || {};
        META.agents = st.agents || { default: null, extra: [] };
        META.smtp_providers = st.smtp_providers || [];
        META.image_options = st.image_options || [];
        META.google_presets = st.google_presets || {};
        META.default_provider = st.default_provider || "claude-code";
        var d = st.defaults || {};
        // fill only empty fields (don't clobber a resumed session)
        S.python = d.python || S.python;
        if (!S.claude) S.claude = d.claude || "";
        if (!S.codex) S.codex = d.codex || "";
        if (!S.install_dir) S.install_dir = d.install_dir || "";
        if (!S.workspace) S.workspace = d.workspace || "";
        if (!S.hermes_config) S.hermes_config = d.hermes_config || "";
        if (!S.repo || S.repo === "Walt9819/olivaw") S.repo = d.repo || S.repo;
        META.version = st.version || "";
      }
      // The version line, straight away and from META - no network. The badge needs a
      // real check, which runs in the background so a slow or offline GitHub delays
      // nothing on screen. On a first install there is nothing to badge: it just
      // downloaded the latest release minutes ago.
      paintVersion(null);
      if (hasAnyAgent()) {
        api("update/status", {}).then(paintVersion).catch(function () {});
      }
      // Open on the brain this machine was installed with, unless the owner has since picked
      // one here: answering "Codex" in the installer and then finding Claude selected is being
      // asked the same question twice.
      if (!S.providerPicked && META.default_provider) S.provider = META.default_provider;
      // "Already set up" was only remembered in THIS browser, so a different browser or cleared
      // storage hid the extras step (channels, routines) for an agent that is demonstrably
      // running. Trust the machine over localStorage: a live bridge means setup happened.
      if (!S.applied && META.agents && META.agents.default && META.agents.default.bridge_up) {
        S.applied = true;
      }
      S._max = Math.max(S._max || 0, S.step || 0);
      if (S.applied) S._max = STEPS.length - 1;
      // Which of the two UIs opens. The stepper is for the first install on this machine;
      // after that the console is home, unless we were left mid-install (adding a second
      // agent, say), in which case finishing that comes first.
      if (!hasAnyAgent()) S.view = "setup";
      else if (S.view !== "setup") S.view = "console";
      // Deep link: #channels / #agent … opens straight to that step, and #rescue (or #sos)
      // opens the help console over whatever step you were on. The desktop shortcut and
      // support links can point right at the help console.
      var want = (location.hash || "").replace(/^#/, "").trim().toLowerCase();
      var wantSos = (want === "rescue" || want === "sos" || want === "ayuda" || want === "help");
      if (want && !wantSos) {
        // #canales, #gasto, #entre-agentes… open a console section; the old step names
        // (#agent, #channels) still work and drop you into the wizard where they used to.
        if (want === "channels" || want === "agentes" || want === "agents") {
          want = (want === "channels") ? "canales" : "home";
        }
        var isSec = CONSOLE.some(function (x) { return x.id === want; });
        if (isSec && hasAnyAgent()) {
          S.view = "console"; S.sec = want;
          // …and the sidebar half it lives in, or a team page opens under the agents list.
          S.nav = navOf(curSec());
        }
        else {
          var idx = STEPS.map(function (x) { return x.id; }).indexOf(want);
          if (idx >= 0) { S.view = "setup"; S.step = idx; S._max = Math.max(S._max || 0, idx); }
        }
      }
      bootStep("agents");
      bootSay(hasAnyAgent() ? "Comprobando el cerebro…" : "Preparando la instalación…");
      render();
      if (wantSos) openSos();

      // A machine with no agents yet has nothing to check and nobody waiting on a status:
      // it goes straight into the guided install rather than ticking two rows about
      // things that do not exist.
      if (!hasAnyAgent()) { bootStep("brain"); bootStep("conn"); bootDone(); return; }

      // The last two rows are REAL work the console needs anyway - the brain's session and
      // the machine snapshot - so the splash is spent doing something rather than waiting
      // out a timer. Whatever they return is already painted by the panels themselves;
      // here they only move the ticks.
      api("session/status", {}).then(function (s) {
        bootStep("brain", !!(s && s.needs_login));
        bootSay(s && s.needs_login
          ? "Tu cerebro necesita que vuelvas a entrar."
          : "Casi listo…");
      }).catch(function () { bootStep("brain", true); }).then(function () {
        return api("dashboard", { fast: true });
      }).then(function () { bootStep("conn"); })
        .catch(function () { bootStep("conn", true); })
        .then(bootDone);
    }).catch(function () {
      // The server did not answer at all. Take the splash away rather than leaving a
      // cheerful animation over an error the owner needs to read.
      BOOT.done = false;
      bootDone();
      el("panel").innerHTML = '<h1>No pude conectar con el asistente.</h1>' +
        '<p class="muted">Cierra esta pestaña y vuelve a ejecutar el instalador.</p>';
    });
  }
  boot();
})();
