r"""Ask the owner for permission - and make sure the question actually reaches them.

The agent runs this through its `terminal` tool when something needs the owner's yes:

    python ask_owner.py --what "Publicar la landing nueva en Firebase" \
        --why "Heraldo la terminó y Forja la revisó" --peer heraldo --thread ab12cd34
    python ask_owner.py --status <id>

The owner gets it on Telegram (with a one-time code) and in Olivaw -> Equipo. When they
approve, Olivaw itself runs a turn of THIS agent carrying the owner's authorisation, so the
agent does not need to stay waiting: it files the request, says so, and moves on.

Who is asking comes from the agent's own HERMES_HOME, never from what it types.
Exit codes: 0 filed (or already waiting) · 2 wrong usage.
"""

import argparse
import os
import sys

SRC = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, SRC)
import approvals                       # noqa: E402
import intercom                        # noqa: E402

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):  # pragma: no cover
        pass


def main(argv=None):
    ap = argparse.ArgumentParser(prog="ask_owner",
                                 description="Pedirle permiso a tu dueño.")
    ap.add_argument("--what", default="", help="qué quieres hacer, concreto")
    ap.add_argument("--why", default="", help="por qué hace falta")
    ap.add_argument("--peer", default="", help="slug del agente que te lo pidió, si hay")
    ap.add_argument("--thread", default="", help="hilo del intercom en que te lo pidió")
    ap.add_argument("--from", dest="sender", default="", help="tu slug (respaldo)")
    ap.add_argument("--status", default="", help="ver en qué quedó una petición")
    args = ap.parse_args(argv)

    if args.status:
        it = approvals.get(args.status)
        if not it:
            print("No existe la petición «%s»." % args.status, file=sys.stderr)
            return 2
        res = it.get("result") or {}
        print("Petición %s: %s" % (it["id"], {"pending": "esperando a tu dueño",
                                              "approved": "APROBADA",
                                              "denied": "RECHAZADA"}.get(it["status"],
                                                                        it["status"])))
        if res.get("state") == "running":
            print("Olivaw ya la está ejecutando contigo en segundo plano.")
        elif res.get("state"):
            print("Ejecución: %s" % res["state"])
        return 0

    who = intercom.me(args.sender)
    try:
        it = approvals.create(who, args.what, why=args.why, peer=args.peer,
                              thread=args.thread)
    except ValueError as e:
        print(str(e), file=sys.stderr)
        return 2
    if it.get("already_pending"):
        print("Eso ya está esperando a tu dueño (petición %s). No insistas." % it["id"])
        return 0
    print("PETICIÓN %s enviada a tu dueño." % it["id"])
    if it.get("notified"):
        print("Le llegó por Telegram y también la ve en Olivaw → Equipo.")
    else:
        print("No pude avisarle por Telegram; la ve en Olivaw → Equipo.")
    print("NO lo hagas todavía. Cuando tu dueño apruebe, Olivaw te lo vuelve a mandar con "
          "su autorización y entonces lo haces. Si te lo pidió otro agente, dile que "
          "quedó pedido (petición %s)." % it["id"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
