# -*- coding: utf-8 -*-
"""Build the two onboarding PDFs.

  python hq/guias/build_guides.py ["@tu_usuario_de_telegram"]

  1. Olivaw - Guia de bienvenida.pdf         - for the customer: send it before the call.
  2. Olivaw - Manual de alta (interno).pdf    - for you: the checklist, every time.

They land in  Documents\\Olivaw HQ\\Guias  (created if missing). The optional argument is how
customers reach you; it is printed in the customer guide.
"""
import os
import sys
from datetime import date

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (CondPageBreak, KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer,
                                Table, TableStyle)

OUT = os.path.join(os.path.expanduser("~"), "Documents", "Olivaw HQ", "Guias")
CONTACT = sys.argv[1] if len(sys.argv) > 1 else "@olivaw_support_bot en Telegram (t.me/olivaw_support_bot)"
RELEASES = "github.com/Walt9819/olivaw/releases/latest"
TODAY = date.today().strftime("%d/%m/%Y")

FONTS = r"C:\Windows\Fonts"
try:
    pdfmetrics.registerFont(TTFont("UI", os.path.join(FONTS, "segoeui.ttf")))
    pdfmetrics.registerFont(TTFont("UI-B", os.path.join(FONTS, "segoeuib.ttf")))
    pdfmetrics.registerFont(TTFont("UI-I", os.path.join(FONTS, "segoeuii.ttf")))
    pdfmetrics.registerFont(TTFont("UI-SB", os.path.join(FONTS, "seguisb.ttf")))
    pdfmetrics.registerFontFamily("UI", normal="UI", bold="UI-B", italic="UI-I",
                                  boldItalic="UI-B")
    BASE, BOLD = "UI", "UI-B"
except Exception:  # noqa: BLE001 - not on Windows: the built-in font still has accents
    BASE, BOLD = "Helvetica", "Helvetica-Bold"

INK = colors.HexColor("#1f2933")
MUTED = colors.HexColor("#5b6b7a")
ACCENT = colors.HexColor("#2563eb")
SOFT = colors.HexColor("#eef4ff")
WARN = colors.HexColor("#fff7e6")
WARN_EDGE = colors.HexColor("#f0b44c")
LINE = colors.HexColor("#d9e2ec")

S = {
    "title": ParagraphStyle("title", fontName=BOLD, fontSize=24, leading=29, textColor=INK,
                            spaceAfter=4),
    "sub": ParagraphStyle("sub", fontName=BASE, fontSize=12, leading=16, textColor=MUTED,
                          spaceAfter=14),
    "h1": ParagraphStyle("h1", fontName=BOLD, fontSize=15, leading=19, textColor=ACCENT,
                         spaceBefore=14, spaceAfter=6, keepWithNext=1),
    "h2": ParagraphStyle("h2", fontName=BOLD, fontSize=11.5, leading=15, textColor=INK,
                         spaceBefore=8, spaceAfter=3, keepWithNext=1),
    "p": ParagraphStyle("p", fontName=BASE, fontSize=10.5, leading=15, textColor=INK,
                        spaceAfter=5, alignment=TA_LEFT),
    "small": ParagraphStyle("small", fontName=BASE, fontSize=9, leading=12.5, textColor=MUTED,
                            spaceAfter=4),
    "li": ParagraphStyle("li", fontName=BASE, fontSize=10.5, leading=15, textColor=INK,
                         leftIndent=16, bulletIndent=4, spaceAfter=2),
    "code": ParagraphStyle("code", fontName="Courier", fontSize=9.5, leading=13,
                           textColor=INK, backColor=colors.HexColor("#f4f6f8"),
                           borderPadding=(5, 6, 5, 6), leftIndent=6, rightIndent=6,
                           spaceBefore=4, spaceAfter=8),
    "cell": ParagraphStyle("cell", fontName=BASE, fontSize=9.5, leading=13, textColor=INK),
    "cellb": ParagraphStyle("cellb", fontName=BOLD, fontSize=9.5, leading=13, textColor=INK),
}


def P(text, st="p"):
    return Paragraph(text, S[st])


def bullets(items, st="li"):
    return [Paragraph(t, S[st], bulletText="•") for t in items]


def steps(items):
    return [Paragraph(t, S["li"], bulletText="%d." % (i + 1)) for i, t in enumerate(items)]


def code(text):
    return Paragraph(text.replace(" ", "&nbsp;").replace("\n", "<br/>"), S["code"])


def box(flowables, bg=SOFT, edge=ACCENT):
    t = Table([[flowables]], colWidths=[170 * mm])
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), bg),
                           ("LINEBEFORE", (0, 0), (0, -1), 3, edge),
                           ("LEFTPADDING", (0, 0), (-1, -1), 10),
                           ("RIGHTPADDING", (0, 0), (-1, -1), 10),
                           ("TOPPADDING", (0, 0), (-1, -1), 7),
                           ("BOTTOMPADDING", (0, 0), (-1, -1), 7)]))
    return KeepTogether([t, Spacer(1, 8)])


def table(rows, widths, head=True):
    data = [[P(c, "cellb" if (head and i == 0) else "cell") for c in r]
            for i, r in enumerate(rows)]
    t = Table(data, colWidths=[w * mm for w in widths], repeatRows=1 if head else 0)
    st = [("GRID", (0, 0), (-1, -1), 0.5, LINE), ("VALIGN", (0, 0), (-1, -1), "TOP"),
          ("LEFTPADDING", (0, 0), (-1, -1), 6), ("RIGHTPADDING", (0, 0), (-1, -1), 6),
          ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 5)]
    if head:
        st.append(("BACKGROUND", (0, 0), (-1, 0), SOFT))
    t.setStyle(TableStyle(st))
    if len(rows) > 5:
        return [t, Spacer(1, 8)]     # long: may split across pages, the header repeats
    return KeepTogether([t, Spacer(1, 8)])


def build(path, title, story):
    def deco(c, doc):
        c.saveState()
        c.setStrokeColor(LINE)
        c.line(20 * mm, 15 * mm, letter[0] - 20 * mm, 15 * mm)
        c.setFont(BASE, 8.5)
        c.setFillColor(MUTED)
        c.drawString(20 * mm, 10 * mm, "%s  ·  %s" % (title, TODAY))
        c.drawRightString(letter[0] - 20 * mm, 10 * mm, "Página %d" % doc.page)
        c.restoreState()
    # A section heading never ends a page: start a new one if less than ~5 cm remain.
    flowed = []
    for f in story:
        if isinstance(f, list):          # a long table: spliced in as it is
            flowed.extend(f)
            continue
        if isinstance(f, Paragraph) and f.style.name == "h1":
            flowed.append(CondPageBreak(50 * mm))
        flowed.append(f)
    story = flowed
    doc = SimpleDocTemplate(path, pagesize=letter, leftMargin=20 * mm, rightMargin=20 * mm,
                            topMargin=18 * mm, bottomMargin=22 * mm, title=title,
                            author="Olivaw HQ", subject=title)
    doc.build(story, onFirstPage=deco, onLaterPages=deco)


# ── 1. for the customer ───────────────────────────────────────────────────────

def welcome():
    s = [P("Bienvenido a Olivaw", "title"),
         P("Tu asistente de inteligencia artificial, en tu computadora y en tu Telegram. "
           "Esta guía te lleva de cero a tu primer mensaje, en unos 45 minutos.", "sub"),
         box([P("<b>No tienes que hacerlo solo.</b> La primera vez lo hacemos juntos en una "
                "videollamada: tú haces clic y yo te acompaño. Si algo no sale, me escribes a "
                "<b>%s</b>." % CONTACT)])]

    s += [P("1. Qué es Olivaw", "h1"),
          P("Olivaw instala en tu computadora uno o varios <b>agentes</b>: asistentes que "
            "piensan con Claude (la inteligencia artificial de Anthropic), recuerdan lo que "
            "les enseñas y trabajan por ti. Les hablas por <b>Telegram</b>, como a una "
            "persona: por texto o por nota de voz. Pueden investigar, redactar, organizar, "
            "preparar documentos y hacer tareas solas a la hora que les digas."),
          P("Tus conversaciones y tus archivos <b>se quedan en tu computadora</b>.")]

    s += [P("2. Antes de empezar", "h1"),
          P("Ten esto a la mano antes de la llamada:")]
    s += bullets([
        "<b>La computadora</b> donde vivirá Olivaw: Windows 10 u 11, o Mac. Conviene que "
        "se quede encendida, porque tus agentes trabajan desde ahí.",
        "<b>Una cuenta de pago de Claude</b> (plan Pro o Max) en <b>claude.com</b>. Es el "
        "\"cerebro\" de tus agentes. Ten tu correo y contraseña a la mano.",
        "<b>Telegram</b> instalado en tu celular, con tu cuenta.",
        "<b>Tu código de Olivaw HQ</b>: 10 letras y números, como <b>ABCDE-23456</b>. Te lo "
        "enviamos con esta guía. Sirve una sola vez y vence en 14 días.",
        "<b>45 minutos</b> sin prisa.",
    ])

    s += [P("3. Instalar Olivaw", "h1"),
          P("Entra a <b>%s</b> y descarga el archivo de tu computadora:" % RELEASES),
          table([["Tu computadora", "Descarga", "Qué hacer"],
                 ["<b>Windows</b>", "Olivaw-Instalar.cmd",
                  "Doble clic. Windows avisa una vez que el editor es desconocido: pulsa "
                  "<b>Más información</b> y luego <b>Ejecutar de todas formas</b>."],
                 ["<b>Mac</b>", "Olivaw-Instalar-Mac.zip",
                  "Doble clic para descomprimir. En el archivo que aparece: <b>clic derecho → "
                  "Abrir</b>, y confirma."]], [32, 48, 90]),
          P("Se abre una ventana que instala todo sola. La primera vez tarda varios minutos "
            "porque descarga lo que necesita. Al terminar se abre el <b>asistente de "
            "configuración</b> en tu navegador."),
          box([P("Si Windows dice que falta permiso, haz <b>clic derecho → Ejecutar como "
                 "administrador</b>. La misma ventana de instalación también te lo ofrece.")],
              WARN, WARN_EDGE)]

    s += [P("4. El asistente de configuración", "h1"),
          P("Te lleva paso a paso y prueba cada uno. No tienes que escribir comandos.")]
    s += steps([
        "<b>Conecta tu cuenta de Claude.</b> Un botón abre la ventana para iniciar sesión. "
        "Escribe tú tu correo y contraseña; nadie más debe verlos. Otro botón prueba que tu "
        "agente ya piensa.",
        "<b>Comprueba Hermes.</b> Es el motor de tus agentes; ya quedó listo. Sólo confirmas.",
        "<b>Ponle nombre y propósito</b> a tu agente: cómo se llama y para qué lo vas a usar "
        "(por ejemplo: \"asistente de mi consultorio\", \"ventas y redes sociales\").",
        "<b>Conéctalo a tu Telegram.</b> Vas a crear un bot, que es la cuenta de tu agente en "
        "Telegram. En tu celular, abre <b>@BotFather</b>, escribe <b>/newbot</b>, dale un "
        "nombre y un usuario que termine en <b>bot</b>. BotFather te responde con un "
        "<b>token</b>: cópialo y pégalo en el asistente. Tú quedas como su único dueño.",
        "Pulsa <b>Aplicar y activar</b>.",
    ])

    s += [P("5. Conectar con Olivaw HQ", "h1"),
          P("Olivaw HQ somos nosotros: el equipo que te acompaña para que le saques el mayor "
            "provecho. En Olivaw, abre la sección <b>Olivaw HQ</b>, escribe tu código y pulsa "
            "<b>Conectar con Olivaw HQ</b>. Al conectar sólo se envía la versión de Olivaw y "
            "el sistema operativo."),
          P("Después <b>todo empieza apagado</b> y tú decides qué encender:"),
          table([["Interruptor", "Para qué sirve"],
                 ["<b>Informe semanal de uso</b>",
                  "Cada lunes, un resumen de cómo usaste Olivaw: cuánto, por qué canal, qué "
                  "tipo de trabajo y qué habilidades. Tu propio agente lo escribe en tu "
                  "computadora y Olivaw le quita cualquier nombre, contacto o cifra antes de "
                  "enviarlo. Con eso te recomendamos mejoras."],
                 ["<b>Soporte: puede ver</b>",
                  "Nuestro agente de soporte puede ver el estado de tus agentes y tus ajustes, "
                  "sin contraseñas, para ayudarte rápido y avisarte de un problema antes de "
                  "que lo notes."],
                 ["<b>Soporte: puede arreglar</b>",
                  "Arregla sin preguntarte lo que tú marques: reconectar Telegram o WhatsApp, "
                  "reiniciar un agente, instalar una actualización. Te avisa por Telegram cada "
                  "vez. Lo demás siempre te pide permiso."]], [45, 125]),
          P("Si el soporte necesita algo que no pre-aprobaste, te avisa por Telegram y lo "
            "apruebas o lo rechazas en <b>Olivaw → Olivaw HQ</b>. Todo lo que mire o arregle "
            "queda anotado en <b>Lo que hizo soporte en esta computadora</b>, y cualquier "
            "ajuste que cambie se puede <b>deshacer</b> con un botón.", "small"),
          box([P("<b>Lo que nunca sale de tu computadora:</b> tus conversaciones, tus "
                 "archivos, tus contraseñas y los datos de tus clientes o contactos."),
               P("En la misma sección puedes ver <b>todo lo que se ha enviado</b>, apagar "
                 "cualquier interruptor y desconectarte pidiendo que se borre todo lo "
                 "enviado.")])]

    s += [P("6. Tus primeros pasos", "h1")]
    s += bullets([
        "Abre tu bot en Telegram y salúdalo. Cuéntale quién eres y en qué trabajas: así "
        "empieza a conocerte.",
        "Mándale una <b>nota de voz</b>: te entiende igual que por texto.",
        "Pídele algo real: \"investiga a mis tres competidores\", \"redacta la respuesta a "
        "este correo\", \"recuérdame cada viernes revisar pendientes\".",
        "Si le pides varias cosas seguidas, espera unos segundos entre mensaje y mensaje: "
        "las junta en una sola tarea.",
        "Si llega a su límite de uso, te avisa y <b>retoma solo</b> la tarea cuando se "
        "reinicia el límite. Si no quieres que siga, dile \"no continúes\".",
    ])

    s += [P("7. Si algo falla", "h1")]
    s += bullets([
        "En Olivaw, sección <b>Olivaw HQ → Pedir ayuda a Olivaw HQ</b>: escribe qué pasa y "
        "pulsa Enviar. Nuestro agente de soporte te contesta a cualquier hora (si le diste "
        "permiso de ver, revisa tu Olivaw antes de responder), y te avisa por Telegram. Si "
        "hace falta una persona, te escribimos nosotros.",
        "En Olivaw está <b>Olivaw SOS</b>: describe el problema y te ayuda a revisarlo, "
        "aunque Telegram no responda.",
        "Escríbenos a <b>%s</b>. Para que el soporte pueda revisar tu Olivaw, conecta ese "
        "chat una vez con el botón <b>Soporte por Telegram</b> (siempre a la vista en Olivaw); desde ahí "
        "nuestro agente te contesta en el mismo chat, a cualquier hora." % CONTACT,
        "Si hace falta que veamos tu pantalla: en Windows abre <b>Asistencia rápida</b> "
        "(búscala en el menú Inicio), elige <b>Obtener ayuda</b>, escribe el código que te "
        "damos y acepta. Puedes cerrar la sesión cuando quieras.",
    ])
    s += [Spacer(1, 6),
          P("Olivaw se actualiza solo, en silencio, cuando no lo estás usando. Te llega un "
            "aviso cuando hay novedades.", "small")]
    return s


# ── 2. for you ────────────────────────────────────────────────────────────────

def manual():
    s = [P("Manual de alta de clientes", "title"),
         P("Uso interno de Olivaw HQ. Qué hacer antes, durante y después de dar de alta a "
           "alguien, a distancia.", "sub")]

    s += [P("El proceso en una mirada", "h1"),
          table([["Cuándo", "Qué", "Tiempo"],
                 ["Antes", "Crear su código, enviarle la guía y agendar la llamada", "5 min"],
                 ["Llamada", "Instalar, configurar, conectar HQ, primer mensaje", "45 min"],
                 ["Al colgar", "Confirmar que aparece en HQ con sus interruptores", "2 min"],
                 ["Primer lunes", "Leer su primer informe y mandar una recomendación", "10 min"],
                 ["Cada semana", "Revisar informes; recomendar cuando haya algo útil", "—"]],
                [28, 120, 22])]

    s += [P("1. Antes de la llamada", "h1"),
          P("<b>a) Crea su código</b> en tu computadora (el token de administrador vive en "
            "su llavero, así que funciona sólo ahí). En una terminal, dentro de la carpeta "
            "del proyecto:"),
          code('cd C:\\Users\\revol\\Documents\\hermes-bridge\n'
               'python tools/hq_admin.py code "Nombre del cliente"'),
          P("Te responde con el código (por ejemplo <b>K7MXQ-P2RTA</b>). Sirve una vez y "
            "vence en 14 días; si vence, crea otro. Usa un nombre que reconozcas: es lo único "
            "que une sus informes con esa persona, y vive sólo en HQ."),
          P("<b>b) Envíale por Telegram</b> la guía de bienvenida (el PDF) y este mensaje:"),
          box([P("<i>¡Hola! Te comparto la guía para instalar Olivaw. Antes de nuestra "
                 "llamada ten a la mano: la computadora donde va a vivir, tu cuenta de "
                 "Claude (plan Pro o Max) y Telegram en tu celular. Tu código de Olivaw HQ "
                 "es <b>XXXXX-XXXXX</b> (lo usaremos en la llamada). ¿Te parece el "
                 "[día] a las [hora]?</i>")]),
          P("<b>c) Agenda 45 minutos</b>. Si no tiene cuenta de Claude, que la cree antes: "
            "es lo que más tiempo quita en la llamada.")]

    s += [KeepTogether([P("2. Cómo conectarte a distancia", "h1"),
          table([["Opción", "Cuándo usarla", "Cómo"],
                 ["<b>Videollamada de Telegram con pantalla compartida</b>",
                  "La opción por defecto. Tú guías, el cliente hace clic. Nada que instalar, "
                  "y es el canal que seguirán usando.",
                  "Llámalo por Telegram, activa video y pídele <b>Compartir pantalla</b> desde "
                  "Telegram Desktop o desde su celular, si instala desde ahí."],
                 ["<b>Asistencia rápida</b> (Windows)",
                  "Cuando necesitas tomar el control: alguien con poca práctica, o un "
                  "problema que hay que revisar.",
                  "<b>Tú:</b> abre Asistencia rápida → <b>Ayudar a alguien</b> (pide tu cuenta "
                  "Microsoft) → te da un código de 6 caracteres. <b>Cliente:</b> Asistencia "
                  "rápida → <b>Obtener ayuda</b> → escribe el código → <b>Control total</b> → "
                  "Permitir."],
                 ["<b>Zoom</b> (Mac)",
                  "Clientes con Mac que necesitan que tomes el control.",
                  "Que comparta pantalla; tú pides <b>Solicitar control remoto</b> y él "
                  "acepta."]], [42, 58, 70])])]

    s += [P("3. Guion de la llamada", "h1")]
    s += steps([
        "<b>Saludo y expectativas</b> (3 min). Qué va a tener al final: su agente en "
        "Telegram. Que todo es suyo: su computadora, su cuenta de Claude, su bot.",
        "<b>Instalar</b> (10 min). Descarga desde la página de versiones; doble clic; en "
        "Windows: Más información → Ejecutar de todas formas. Mientras descarga, cuéntale "
        "qué puede pedirle a su agente.",
        "<b>Cuenta de Claude</b> (5 min). Si tienes el control, <b>devuélveselo</b>: él "
        "escribe su correo y contraseña. Prueba que el agente piensa.",
        "<b>Nombre y propósito</b> (5 min). Ayúdale a escribir para qué lo quiere, con "
        "ejemplos de su trabajo real. Eso define cómo arranca su agente.",
        "<b>Bot de Telegram</b> (7 min). En su celular, con @BotFather: /newbot, nombre, "
        "usuario terminado en bot. Él copia el token y lo pega. Aplicar y activar.",
        "<b>Olivaw HQ</b> (5 min). Sección Olivaw HQ → su código → Conectar. Explícale los "
        "tres interruptores. Recomendado: informe semanal encendido; soporte puede ver "
        "encendido; soporte puede arreglar encendido, con la lista que viene marcada.",
        "<b>Prueba</b> (7 min). Que salude a su bot, mande una nota de voz y pida algo "
        "real de su trabajo. Que pulse <b>Ver el informe de esta semana</b> para que vea "
        "con sus ojos qué recibe HQ.",
        "<b>Cierre</b> (3 min). Que cierre la Asistencia rápida. Dile cuándo le escribirás "
        "(el lunes, con su primer informe).",
    ])

    s += [box([P("<b>Reglas que no se rompen</b>")] + bullets([
        "Nunca escribas ni veas sus contraseñas, su token de BotFather ni su cuenta de Claude. "
        "Él los escribe; si tienes el control, devuélveselo en esos pasos.",
        "Nunca instales Olivaw con tu cuenta de Claude en su computadora.",
        "No enciendas un interruptor de HQ por él: lo enciende él, sabiendo qué hace.",
        "Antes de su primer informe debe aceptar el aviso de privacidad (pendiente de "
        "revisión legal: hq/AVISO_DE_PRIVACIDAD.md).",
    ]), WARN, WARN_EDGE)]

    s += [P("4. Al colgar: comprobar", "h1"),
          code("python tools/hq_admin.py installs"),
          P("Debe aparecer con su nombre, la versión de Olivaw, \"visto\" hace unos minutos "
            "y los interruptores que encendió. Copia su <b>id</b> (empieza con <b>ins_</b>): "
            "lo usarás para sus informes y recomendaciones.")]

    s += [P("5. Después: informes y recomendaciones", "h1"),
          P("Su primer informe llega el <b>lunes después de las 9:00</b> (hora de su "
            "computadora), con la semana anterior:"),
          code("python tools/hq_admin.py reports --install ins_xxxxxxxxxxxxxxxxxxxx"),
          P("Verás: conversaciones y mensajes, canales, rutinas y fallos, límites de uso, "
            "errores, giro, tipos de trabajo, temas, habilidades usadas y creadas, fricción, "
            "oportunidades y el resumen que escribió su agente. Con <b>--json</b> ves el "
            "informe completo."),
          P("Cuando veas algo útil, mándale una recomendación. Le llega en su siguiente "
            "conexión (como mucho en un día), con aviso por Telegram, y responde con un botón:"),
          code('python tools/hq_admin.py recommend ins_xxxxxxxxxxxxxxxxxxxx \\\n'
               '  "Automatiza tu reporte de los lunes" \\\n'
               '  "Vi que cada lunes le pides el mismo reporte. Puedo dejarle una rutina..."'),
          code("python tools/hq_admin.py recommendations --install ins_xxxxxxxxxxxxxxxxxxxx"),
          P("La lista muestra si está pendiente, entregada, o qué respondió: <b>interesa</b>, "
            "<b>hecha</b> (ya lo hace) o <b>no</b>."),
          P("<b>Ritmo sugerido:</b> primera semana, un mensaje el lunes con lo que viste en su "
            "informe. Primer mes, una recomendación por semana como máximo. Después, cuando "
            "haya algo que de verdad le ahorre tiempo.")]

    s += [P("6. Soporte: consultas y el agente de HQ", "h1"),
          P("Los clientes preguntan desde su consola (<b>Olivaw HQ → Pedir ayuda</b>) o en "
            "Telegram, al bot <b>@olivaw_support_bot</b>. El <b>agente de soporte</b> las "
            "contesta solo, por el mismo camino: corre en tu computadora, con tu cuenta de "
            "Claude, y sólo puede usar la línea de soporte de ESE cliente. Si necesita una "
            "persona, le dice al cliente que lo atenderán, marca la consulta "
            "<b>necesita_persona</b> y el bot de soporte te escribe con su nota. "
            "<b>Responde a ese mensaje</b> y tu respuesta le llega al cliente."),
          P("<b>Conectar el Telegram del cliente:</b> él pulsa <b>Olivaw HQ → Hablar con soporte "
            "por Telegram</b>, o tú le mandas un enlace (vale 30 minutos, una vez). Quien "
            "escribe al bot sin estar conectado (un interesado, por ejemplo) te llega a ti; "
            "contéstale respondiendo al mensaje."),
          code("python tools/hq_admin.py telegram-link ins_xxxxxxxxxxxxxxxxxxxx\n"
               "python tools/hq_admin.py telegram-status"),
          P("El agente arranca solo al iniciar sesión en Windows (archivo <b>Olivaw HQ - agente "
            "de soporte.vbs</b> en la carpeta Inicio); su registro está en "
            "<b>Documentos\\Olivaw HQ\\soporte.log</b>. A mano, en una terminal:"),
          code("python tools/hq_support_agent.py"),
          P("Con <b>--once</b> atiende lo pendiente y sale; con <b>--dry-run</b> te muestra lo "
            "que contestaría, sin enviar nada. Para atender tú una consulta:"),
          code('python tools/hq_admin.py tickets --status necesita_persona\n'
               'python tools/hq_admin.py ticket tk_xxxxxxxxxxxx\n'
               'python tools/hq_admin.py reply tk_xxxxxxxxxxxx "Tu respuesta" --status cerrado'),
          P("Para mirar tú su Olivaw (si encendió <b>Soporte: puede ver</b> y su computadora "
            "está prendida): <b>estado</b>, <b>diagnostico</b>, <b>registros</b> (con "
            "--arg agente=nombre), <b>ajustes</b>, <b>canal</b>, <b>limites</b>. Cada consulta "
            "queda anotada en su consola y en HQ."),
          code("python tools/hq_admin.py support ins_xxxxxxxxxxxxxxxxxxxx estado\n"
               "python tools/hq_admin.py support-status ins_xxxxxxxxxxxxxxxxxxxx"),
          P("<b>Reparar</b> (si encendió <b>Soporte: puede arreglar</b>): reconnect_channel, "
            "restart_agent, restart_brain, repair_plugin (con --arg agente=nombre), "
            "apply_update, y set_setting (--arg clave=agrupar_mensajes_s o retomar_tras_limite "
            "--arg valor=...). Lo que pre-aprobó se hace al instante y le avisa por Telegram; lo "
            "demás responde <b>needs_approval</b> y él lo aprueba en su consola. Los ajustes "
            "siempre se le preguntan y él puede deshacerlos."),
          code('python tools/hq_admin.py support ins_xxxxxxxxxxxxxxxxxxxx reconnect_channel --arg agente=default\n'
               'python tools/hq_admin.py repairs ins_xxxxxxxxxxxxxxxxxxxx')]

    s += [P("7. Problemas comunes", "h1"),
          table([["Lo que pasa", "Qué hacer"],
                 ["Windows bloquea el instalador", "Más información → Ejecutar de todas "
                  "formas. Si pide permisos: clic derecho → Ejecutar como administrador."],
                 ["\"Ese código no sirve\"", "Venció (14 días) o ya se usó. Crea otro con "
                  "<b>hq_admin.py code</b>."],
                 ["\"No pude comunicarme con Olivaw HQ\"", "Revisar su internet. Si su red "
                  "bloquea sitios, probar desde otra red o el celular como módem."],
                 ["El bot no contesta", "En Olivaw, la tarjeta del agente: <b>Reconectar</b> y "
                  "<b>Estado</b>. Si sigue: Olivaw SOS."],
                 ["El inicio de sesión de Claude falla", "Confirmar que su plan es Pro o Max. "
                  "Cerrar la ventana y pulsar de nuevo el botón."],
                 ["No aparece en <b>installs</b>", "Que abra la sección Olivaw HQ: si dice "
                  "conectado, espera un minuto y vuelve a listar."],
                 ["Quiere salir", "Sección Olivaw HQ → Desconectar, con \"borrar también todo "
                  "lo enviado\". Se borra en HQ en ese momento."]], [55, 115])]

    s += [P("8. Dónde vive cada cosa", "h1"),
          table([["Qué", "Dónde"],
                 ["Estas guías (PDF)", "Documents\\Olivaw HQ\\Guias"],
                 ["Rehacer las guías", "python hq/guias/build_guides.py \"@tu_telegram\""],
                 ["Comandos de HQ", "tools/hq_admin.py, en Documents\\hermes-bridge"],
                 ["Agente de soporte", "python tools/hq_support_agent.py (déjalo corriendo)"],
                 ["Olivaw HQ en internet", "https://olivaw-hq.olivaw.workers.dev (Cloudflare)"],
                 ["Instalador para clientes", RELEASES],
                 ["Aviso de privacidad (borrador)", "hq/AVISO_DE_PRIVACIDAD.md"],
                 ["Cómo funciona HQ por dentro", "hq/README.md"]], [55, 115])]
    return s


def main():
    os.makedirs(OUT, exist_ok=True)
    a = os.path.join(OUT, "Olivaw - Guia de bienvenida.pdf")
    b = os.path.join(OUT, "Olivaw - Manual de alta (interno).pdf")
    build(a, "Olivaw - Guía de bienvenida", welcome())
    build(b, "Olivaw HQ - Manual de alta de clientes", manual())
    print(a)
    print(b)


if __name__ == "__main__":
    main()
