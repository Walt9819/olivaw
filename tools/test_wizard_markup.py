r"""Every element the wizard's JavaScript reaches for must actually exist in its markup.

app.js builds its HTML as concatenated strings and then wires it up by id. Nothing checks
that the two halves agree, so deleting or renaming one line of markup leaves a handler
silently bound to `null` - the button is simply dead, and it looks fine in review. That is
exactly the mistake made while adding the escalation panel: an edit dropped `waPill`, and
the WhatsApp pairing status would have stopped updating with no error anywhere.

This cross-checks the ids the code addresses against the ids it renders, and asserts the
escalation panel is wired end to end. It then runs tools/wizard_console.mjs, which loads
app.js in Node against a stub DOM and drives the agent console for real - the only way to
catch a renderer that throws, or a panel that quietly configures the wrong agent.

Run: python tools/test_wizard_markup.py
"""

import io
import os
import re
import subprocess
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.path.join(ROOT, "src", "wizard", "web", "app.js")

PASSED, FAILED = [], []


def check(name, cond, extra=""):
    (PASSED if cond else FAILED).append(name)
    print(("  ok   " if cond else "  FAIL ") + name + (("\n       " + str(extra))
                                                       if (extra and not cond) else ""))


def main():
    src = io.open(APP, encoding="utf-8").read()
    server = io.open(os.path.join(ROOT, "src", "wizard", "wizard_server.py"),
                     encoding="utf-8").read()

    print("=== app.js is valid JavaScript ===")
    node = shutil.which("node")
    if node:
        p = subprocess.run([node, "--check", APP], capture_output=True, text=True, timeout=60)
        check("node --check passes", p.returncode == 0, p.stderr[-400:])
    else:
        print("  skip (node not available)")

    # Ids the markup creates: literal attributes in app.js, ids produced through
    # chLine("x"), and the static shell in index.html - the page frame (panel, stepper,
    # toast, the SOS console) lives there, not in the JS.
    shell = io.open(os.path.join(ROOT, "src", "wizard", "web", "index.html"),
                    encoding="utf-8").read()
    rendered = set(re.findall(r'id="([A-Za-z0-9_]+)"', src))
    rendered |= set(re.findall(r'chLine\("([A-Za-z0-9_]+)"\)', src))
    # An element built in code carries its id as a property rather than as an
    # attribute inside a template string: bar.id = "staleBar". Reading only id="..."
    # reported every one of those as never rendered - a scanner crying wolf about code
    # that is perfectly fine, and a scanner people learn to ignore is worse than none.
    rendered |= set(re.findall(r'\.id\s*=\s*"([A-Za-z0-9_]+)"', src))
    rendered |= set(re.findall(r'id="([A-Za-z0-9_]+)"', shell))
    # Ids the code looks up.
    referenced = set(re.findall(r'\bel\("([A-Za-z0-9_]+)"\)', src))

    print("\n=== every el(\"id\") the code uses is rendered somewhere ===")
    missing = sorted(referenced - rendered)
    check("no handler is bound to an element that is never rendered",
          not missing, "orphans: " + ", ".join(missing))
    print("       %d ids rendered, %d referenced" % (len(rendered), len(referenced)))

    print("\n=== the escalation panel is wired end to end ===")
    for wid in ("escOn", "escBody", "escList", "escWarn", "escPill",
                "escNewLabel", "escNewDesc", "escNewPri", "escAdd", "escSave"):
        check("%s is rendered" % wid, wid in rendered)
    for wid in ("escOn", "escAdd", "escSave"):
        check("%s has a handler" % wid, ('el("%s")' % wid) in src)

    print("\n=== the WhatsApp panel it was added to is intact ===")
    for wid in ("waPair", "waQr", "waCloud", "waUsers", "waSave", "waPill", "waQrBox"):
        check("%s survived the edit" % wid, wid in rendered)

    print("\n=== the agent's folder is asked for, not buried ===")
    for wid in ("wsPath", "wsPick", "wsDefault", "wsInfo"):
        check("%s is rendered" % wid, wid in rendered)
    for wid in ("wsPick", "wsDefault"):
        check("%s has a handler" % wid, ('el("%s")' % wid) in src)
    # Two folds are titled "Opciones avanzadas" (the brain step has one too), so anchor on
    # the Telegram one specifically - that is where the folder used to be hidden.
    check("it sits on the agent step, ahead of Telegram's advanced fold",
          src.index('id="wsPath"') < src.index("Opciones avanzadas (repositorio"))
    check("and it is not inside any fold at all",
          "<details" not in src[src.index("¿Dónde trabajará?"):src.index('id="wsPath"')])
    check("the old duplicate box under advanced options is gone",
          'field2("workspace"' not in src)
    check("the folder is explained, not merely labelled",
          "respaldar" in src and "trabajar" in src)
    check("it does not overstate what lives there",
          "no es donde se guarda su configuraci" in src.lower())
    check("leaving it blank still sends a concrete path, not an empty string",
          "S.workspace || S.wsSuggested" in src)

    print("\n=== the chat can carry a file, in and out ===")
    # The paperclip and the file input are one control in two halves: the button is what
    # the owner sees, the input is what actually opens the picker, and the button does
    # nothing at all without it. Losing either leaves a chat that looks able to attach.
    for wid in ("tkClip", "tkPick", "tkChips", "tkLog", "tkInput", "tkSend"):
        check("%s is rendered" % wid, wid in rendered)
    for wid in ("tkClip", "tkPick", "tkLog"):
        check("%s is wired" % wid, ('el("%s")' % wid) in src)
    check("the picker accepts more than one file at a time", 'id="tkPick" multiple' in src)
    check("a reply's files are rendered, not escaped into the sentence",
          'class="bubimg"' in src and 'class="bubfile"' in src)
    check("a download is fetched by id and never by path",
          'api("talk/file", { id: f.id })' in src)
    check("an attachment is uploaded by name and bytes, and the turn carries the ids",
          'api("talk/attach"' in src and "files: ids || []" in src)

    css = io.open(os.path.join(ROOT, "src", "wizard", "web", "app.css"),
                  encoding="utf-8").read()

    print("\n=== the browser panel says how to recognise this agent's window ===")
    check("the panel shows the window's colour", "brwLook(st)" in src
          and 'class="brwswatch"' in src)
    check("and it is styled", ".brwswatch{" in css and ".brwlook{" in css)
    # The colour comes from the server, which reads the slot that was actually assigned.
    # A colour chosen in the page would be a swatch that matches no window.
    check("the colour is the server's, not one the page invented",
          "look.hex" in src and "#" not in src[src.index("function brwLook"):
                                               src.index("function paintBrw")]
          .replace("'#'", ""))
    check("it says the title carries the name too, and which name",
          "targetName()" in src[src.index("function brwLook"):
                                src.index("function paintBrw")])
    # An owner who turned the title off must not be told it is on.
    check("and says so when the title half is switched off",
          "look.labelling" in src)

    print("\n=== agents can be grouped into named teams ===")
    check("the teams panel is rendered", "teamGroups" in rendered)
    check("and the create box with it", "tmGNew" in rendered and "tmGAdd" in rendered)
    check("every agent carries a way to move it", 'class="tmAsg"' in src)
    check("the per-agent page has its own team control", "agTeam" in rendered)
    # The map has to DRAW the teams, not just list them: a panel that files agents into
    # groups the picture ignores is a filing cabinet, not a map.
    check("the map draws a band per team",
          "tmteam" in src and "hulls + wires + boxes" in src)
    check("behind the wires, so a link is never hidden by a band",
          src.index("var hulls") < src.index("'</defs>' + hulls"))
    check("and the bands have styles to draw with", ".tmteam{" in css)
    check("each node can wear its team's colour", ".tmnd.tc0 rect{" in css)
    # Same specificity, so order decides. "Which team is it in" must never outrank "you
    # are hovering it", "it is selected", or "it is armed to be connected".
    check("but never over what the owner is doing to it right now",
          css.index(".tmnd.tc0 rect{") < css.index(".tmnd:hover rect{")
          and css.index(".tmnd.tc0 rect{") < css.index(".tmnd.arm rect{"))
    check("teammates are placed next to each other on the ring",
          "function tmOrder(" in src and "tmOrder(st)" in src)
    # The one invariant worth a markup test: nothing on this panel may write a link.
    grp = src[src.index("function tmGroupsHtml"):src.index("function tmName")]
    check("the teams panel cannot create a connection",
          "teams/link" not in grp and "teams/unlink" not in grp)
    check("an agent in no team is still a group the page draws",
          "Sin equipo" in src and "unassigned" in src)

    print("\n=== the scheduled routines can be told to be quiet ===")
    check("the panel is rendered", "cronBox" in rendered)
    check("and painted", 'el("cronBox")' in src and "paintCron()" in src)
    # Two switches, and they must stay two: one checkbox that meant both would make
    # "don't shout the header at me" also mean "don't tell me it ran", which is a
    # different decision with a different risk.
    check("there are two switches, not one",
          'cjSwitch(job, prof, "clean"' in src and 'cjSwitch(job, prof, "only"' in src)
    check("each one sends the field the server reads",
          '"clean" : (f === "can_wait" ? "can_wait" : "only_on_error")' in src)
    check("a job is named by its id and its agent, never by a path the page chose",
          'var body = { profile: c.getAttribute("data-p"), id: c.getAttribute("data-i") };'
          in src)
    # The page cannot know the answer it is about to get: the flag may be refused, and
    # the patch state travels with the reply. Painting from the server's answer is what
    # keeps a ticked box and a working switch the same thing.
    check("the row repaints from the server's answer, not from the click",
          "paintCron();" in src and "c.checked = !c.checked" in src)
    check("the panel never offers to create or delete a job",
          'api("cron/create"' not in src and 'api("cron/remove"' not in src)
    # A warning about a patch nobody needs is noise with a yellow border, and it would be
    # the first thing every owner saw on a page about her routines.
    check("it only warns about the patch when a switch depends on it",
          "wanted && !p.active" in src)

    print("\n=== the roster: a face, a name you can change, a pill to switch halves ===")
    html = io.open(os.path.join(ROOT, "src", "wizard", "web", "index.html"),
                   encoding="utf-8").read()
    css = io.open(os.path.join(ROOT, "src", "wizard", "web", "app.css"),
                  encoding="utf-8").read()
    check("the shell has somewhere to put the pill", 'id="navPill"' in html)
    check("and it is hidden with the tree during setup",
          'if (el("navPill")) el("navPill").hidden = !con;' in src)
    check("the pill has exactly two halves",
          '["agentes",' in src and '["equipo",' in src)
    # Landing on a page while the sidebar says you are somewhere else is a small lie the
    # whole navigation rests on, so goSec moves the pill rather than leaving it behind.
    check("jumping to a section moves the pill with it",
          "S.nav = navOf(CONSOLE[i]);" in src)
    check("switching halves lands on that half's front page",
          'S.sec = want === "equipo" ? "entre-agentes" : "home";' in src)

    check("every agent row draws a face", 'avatarHtml(a, "av-sm")' in src)
    check("the profile draws a big one", 'avatarHtml(a, "av-xl")' in src)
    # The colour is interpolated into a style attribute. The server only writes #RRGGBB
    # and this checks it anyway, because that is the one place where trusting an upstream
    # string turns a colour into a payload.
    check("the colour is validated before it reaches a style attribute",
          "function avHex(v) { return /^#[0-9A-Fa-f]{6}$/.test" in src)
    check("the picture URL carries the token and the version",
          '"&t=" + encodeURIComponent(TOKEN) + "&v="' in src)
    check("the agent's slug is encoded into it",
          "'<img src=\"/api/avatar?slug=' + encodeURIComponent(slug)" in src)

    for ident in ("agFace", "agFaceBox", "agFaceFile", "agFaceClear", "agFacePill",
                  "agRename", "agNameBox", "agNameInput", "agNameSave", "agNamePill",
                  "agTeamChip"):
        check("the profile renders and wires #%s" % ident,
              ('id="%s"' % ident) in src and ('el("%s")' % ident) in src)

    check("a photo is refused before it is read, not after",
          "f.size > 5 * 1024 * 1024" in src)
    check("renaming says what did not land, rather than a bare ok",
          'r.failed && r.failed.length' in src)
    # A write already knows its own answer, and agents_snapshot() costs a Hermes call per
    # profile plus a probe per bridge port. Refetching it to redraw one circle is how
    # choosing a colour came to take tens of seconds of spinner.
    check("a face or a name is patched onto the one agent, not refetched for all of them",
          "if (row) row.look = r.look;" in src and "row.name = r.name;" in src and
          'api("agents/list"' not in src.split("function wireFace()")[1].split(
              "function secAgentTasks")[0])
    check("and its initials follow the new name without asking the server for them",
          "initials: initialsOf(r.name)" in src and "function initialsOf(name)" in src)
    check("the team chip moves the agent through the same route the map uses",
          'api("teams/assign", { slug: a.slug, team: sel.value })' in src)

    # One agent's routines and the machine's are the same rows with a filter. The filter
    # is resolved from the section on screen, because leaving it to whatever the last
    # page set is how the team list stayed filtered to one agent.
    check("the routine list can be filtered to one agent",
          "function cronHtml(st, only)" in src)
    check("and the filter is decided by the page, not inherited",
          'curSec().id === "tareas"' in src)

    print("\n=== the phone page ===")
    check("there is a section for it, on the Equipo half",
          'id: "telefono", scope: "team"' in src)
    check("it is rendered and wired",
          "render: secPhone, wire: ePhone" in src and
          "function secPhone()" in src and "function ePhone()" in src)
    # The pairing code is read off one screen and typed into another, so the thing that
    # makes it safe is the two words - which must be shown, and must be explained as a
    # reason to STOP, not as decoration.
    check("the two words are shown during pairing", "phone/offer" in src and
          'esc(o.code || st.code' in src)
    check("and the page says what to do when they do not match",
          "no contin" in src and "ordenador" in src)
    check("every phone route the page calls exists on the server",
          all(('"%s"' % r) in server for r in
              ("phone/status", "phone/enable", "phone/offer", "phone/cancel",
               "phone/revoke", "phone/caps", "phone/firewall", "phone/relay")))
    # A permission the console can switch has to be a permission the server knows; a
    # checkbox for a capability nobody enforces is worse than no checkbox.
    check("the capabilities the page draws come from the server, not from the page",
          "(st.caps || [])" in src and "st.labels" in src)
    check("the page says the rendezvous cannot read anything",
          "cifrado de extremo a extremo" in src)
    for cls in (".pairgrid", ".paircode", ".swrow"):
        check("app.css styles %s" % cls, (cls + "{" in css) or (cls + " " in css))

    for cls in (".av", ".av-sm", ".av-xl", ".navpill", ".npb", ".agprof", ".agcam",
                ".agnamerow", ".fem", ".fsw"):
        check("app.css styles %s" % cls, (cls + "{" in css) or (cls + " " in css))
    # A face is a circle with text on a colour the server chose. White text on all eight
    # of those colours is the only combination that is always legible.
    check("the face has a shape but never its own colour",
          "border-radius:50%" in css and "background:" not in
          css.split(".av{")[1].split("}")[0])

    print("\n=== it talks to endpoints the server actually serves ===")
    server = io.open(os.path.join(ROOT, "src", "wizard", "wizard_server.py"),
                     encoding="utf-8").read()
    called = sorted(set(re.findall(r'api\("channel/([a-z0-9-]+)"', src)))
    plain = sorted(set(re.findall(
        r'api\("((?:workspace|telegram|policy|browser|images|talk|cron)/[a-z-]+)"', src)))
    routed = set(re.findall(r'route == "([a-z0-9/_-]+)"', server))
    missing_routes = [c for c in plain if c not in routed]
    check("every workspace/telegram/talk route the UI calls exists on the server",
          not missing_routes, "unrouted: " + ", ".join(missing_routes))
    # These do not go through api() directly - teamSave()/agtSave() take the route as
    # their last argument - so the generic sweep above cannot see them.
    team_routes = sorted(set(re.findall(r'"(teams/[a-z-]+)"', src)))
    check("the page calls at least the team routes it has buttons for",
          len(team_routes) >= 8, ", ".join(team_routes))
    # Most of them are dispatched from one `route in (...)` tuple rather than from a
    # `route == "x"` line, so the sweep's own regex cannot see them.
    served = routed | set(re.findall(r'"(teams/[a-z-]+)"', server))
    unrouted = [r for r in team_routes if r not in served]
    check("every teams/* route the page calls exists on the server",
          not unrouted, "unrouted: " + ", ".join(unrouted))

    handled = set(re.findall(r'sub == "([a-z0-9-]+)"', server))
    unknown = [c for c in called if c not in handled]
    check("no channel endpoint is called that the server does not handle",
          not unknown, "unhandled: " + ", ".join(unknown))
    for ep in ("escalation-get", "escalation-save"):
        check("%s is both called and handled" % ep, ep in called and ep in handled)
    # The conversation-lifetime panel is the one whose absence is silent AND expensive: a
    # dead save button leaves the agent on Hermes' "never restart" default, and the owner
    # only finds out from the bill.
    for ep in ("policy/get", "policy/save"):
        check("%s is both called and routed" % ep,
              ('api("%s"' % ep) in src and ep in routed, ep)
    # The preview and the save must agree on what a preset means. The server builds one
    # from Olivaw's defaults plus the preset's own keys (context_policy.preset_policy);
    # a browser that instead layered it over the CURRENT policy would show "empieza de
    # cero cada 2.5 h" and then save "nunca", because the recommended preset changes
    # nothing by name.
    merge = re.search(r"function polMerge\(values\)\s*\{(.*?)\n    \}", src, re.S)
    check("polMerge builds a preset from the defaults, as the server does",
          bool(merge) and "POL.defaults" in merge.group(1)
          and "POL.policy" not in merge.group(1),
          merge.group(1) if merge else "polMerge not found")
    check("and the server actually sends those defaults",
          '"defaults": context_policy.DEFAULTS' in server)

    print("\n=== the panel cannot promise what Telegram cannot deliver ===")
    check("the save button posts enabled/reasons/custom together",
          re.search(r'escalation-save".{0,200}enabled.{0,120}reasons.{0,120}custom',
                    src, re.S) is not None)
    check("a new custom reason is sent with an empty key for the server to assign",
          'indexOf("nuevo_") === 0' in src)
    check("the Telegram warning is surfaced, not swallowed",
          "telegram_ready" in src and "escWarn" in src)

    # The static checks above cannot see a renderer that throws, a handler bound to an
    # element this page never rendered, or a panel that sends the wrong agent's profile.
    # For that the code has to actually run, which is what the Node harness does.
    print("\n=== the console runs, and every panel targets the selected agent ===")
    if node:
        spec = os.path.join(ROOT, "tools", "wizard_console.mjs")
        p = subprocess.run([node, spec, ROOT], capture_output=True, text=True,
                           timeout=180, encoding="utf-8", errors="replace")
        out = (p.stdout or "") + (p.stderr or "")
        for line in out.splitlines():
            t = line.strip()
            if t.startswith("ok   "):
                check(t[5:], True)
            elif t.startswith("FAIL "):
                check(t[5:], False)
        check("the console harness passed", p.returncode == 0, out[-1200:])
    else:
        print("  skip (node not available)")

    print("\n%d passed, %d failed" % (len(PASSED), len(FAILED)))
    for f in FAILED:
        print("  - " + f)
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
