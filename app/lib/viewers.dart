// Files read IN the app: no other app needed, and always a way to keep a copy.
//
// Most of what an agent hands over is Markdown - reports, summaries, notes - and the
// phone used to pass it to "whatever opens .md", which on most phones is nothing: the
// owner got a download and a file manager. Audio was the same. So the kinds an agent
// actually produces open here:
//
//   * Markdown  - rendered, with the same renderer as the chat; "texto" shows the source
//   * text/code - .txt .log .json .yaml .xml .py ... as monospace, JSON pretty-printed
//   * CSV / TSV - as a table, scrollable both ways
//   * HTML      - as readable text (no browser needed); "código" shows the source
//   * audio     - .mp3 .m4a .wav .ogg .opus .aac .flac, with play/pause and a slider
//   * PDF       - page by page, drawn by Android itself (no library, no other app)
//
// Every viewer has the download button in its bar: reading in the app is the default,
// never the only option. Anything else (Office files, video, archives) still goes to
// whichever app the phone has, or is saved.

import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';

import 'markdown.dart';
import 'native.dart';
import 'strings.dart';

enum ViewKind { markdown, text, csv, html, audio, pdf, none }

const _text = {
  'txt', 'log', 'json', 'yaml', 'yml', 'xml', 'ini', 'cfg', 'conf', 'toml', 'py', 'js',
  'ts', 'dart', 'sh', 'bat', 'ps1', 'sql', 'css', 'env', 'srt', 'vtt', 'rtf'
};
const _audio = {'mp3', 'm4a', 'wav', 'ogg', 'oga', 'opus', 'aac', 'flac', 'amr', '3gp'};

String extOf(String name) {
  final dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.substring(dot + 1).toLowerCase();
}

ViewKind viewKindOf(String name) {
  final e = extOf(name);
  if (e == 'md' || e == 'markdown') return ViewKind.markdown;
  if (e == 'csv' || e == 'tsv') return ViewKind.csv;
  if (e == 'html' || e == 'htm') return ViewKind.html;
  if (e == 'pdf') return ViewKind.pdf;
  if (_audio.contains(e)) return ViewKind.audio;
  if (_text.contains(e)) return ViewKind.text;
  return ViewKind.none;
}

/// Text out of bytes that may not be UTF-8 (a CSV from Excel often is not).
String decodeText(Uint8List bytes) {
  final utf = utf8.decode(bytes, allowMalformed: true);
  final bad = '\uFFFD'.allMatches(utf).length;
  if (bad > 0 && bad * 50 > utf.length) return latin1.decode(bytes, allowInvalid: true);
  return utf.startsWith('\uFEFF') ? utf.substring(1) : utf;
}

/// Open [bytes] in the right viewer. False when this app has none for that kind.
Future<bool> openViewer(BuildContext context, String name, Uint8List bytes) async {
  final kind = viewKindOf(name);
  if (kind == ViewKind.none) return false;
  await Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) {
    switch (kind) {
      case ViewKind.audio:
        return AudioViewer(name: name, bytes: bytes);
      case ViewKind.pdf:
        return PdfViewer(name: name, bytes: bytes);
      default:
        return TextualViewer(name: name, bytes: bytes, kind: kind);
    }
  }));
  return true;
}

Future<void> saveBytes(BuildContext context, String name, Uint8List bytes) async {
  final messenger = ScaffoldMessenger.of(context);
  try {
    final where = await Native.save(name, bytes);
    messenger.showSnackBar(SnackBar(content: Text(trp('Guardado en {0}', [where]))));
  } on NativeError catch (e) {
    messenger.showSnackBar(SnackBar(content: Text(e.message)));
  }
}

List<Widget> _bar(BuildContext context, String name, Uint8List bytes,
        {List<Widget> extra = const []}) =>
    [
      ...extra,
      IconButton(
        tooltip: tr('Descargar'),
        icon: const Icon(Icons.download_outlined),
        onPressed: () => saveBytes(context, name, bytes),
      ),
    ];

// ── text, Markdown, CSV, HTML ─────────────────────────────────────────────────────

/// What an HTML page says, without a browser: tags out, blocks kept as lines.
String htmlToText(String html) {
  var s = html.replaceAll(RegExp(r'<(script|style|head)[^>]*>[\s\S]*?</\1>', caseSensitive: false), '');
  s = s.replaceAll(RegExp(r'<br\s*/?>', caseSensitive: false), '\n');
  s = s.replaceAll(RegExp(r'</(p|div|h[1-6]|li|tr|section|article|header|footer)>',
      caseSensitive: false), '\n');
  s = s.replaceAll(RegExp(r'<li[^>]*>', caseSensitive: false), '• ');
  s = s.replaceAll(RegExp(r'<[^>]+>'), '');
  const ents = {'&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"',
                '&#39;': "'", '&aacute;': 'á', '&eacute;': 'é', '&iacute;': 'í',
                '&oacute;': 'ó', '&uacute;': 'ú', '&ntilde;': 'ñ'};
  ents.forEach((k, v) => s = s.replaceAll(k, v));
  s = s.replaceAllMapped(RegExp(r'&#(\d+);'), (m) => String.fromCharCode(int.parse(m[1]!)));
  return s.split('\n').map((l) => l.trim()).where((l) => l.isNotEmpty).join('\n\n');
}

/// Rows of a CSV/TSV, quotes and embedded commas respected.
List<List<String>> parseCsv(String text, {String? sep}) {
  final first = text.split('\n').first;
  sep ??= first.contains('\t')
      ? '\t'
      : (';'.allMatches(first).length > ','.allMatches(first).length ? ';' : ',');
  final rows = <List<String>>[];
  var row = <String>[];
  final cell = StringBuffer();
  var quoted = false;
  for (var i = 0; i < text.length; i++) {
    final c = text[i];
    if (quoted) {
      if (c == '"') {
        if (i + 1 < text.length && text[i + 1] == '"') {
          cell.write('"');
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell.write(c);
      }
    } else if (c == '"') {
      quoted = true;
    } else if (c == sep) {
      row.add(cell.toString());
      cell.clear();
    } else if (c == '\n' || c == '\r') {
      if (c == '\r' && i + 1 < text.length && text[i + 1] == '\n') i++;
      row.add(cell.toString());
      cell.clear();
      if (row.any((x) => x.isNotEmpty)) rows.add(row);
      row = <String>[];
    } else {
      cell.write(c);
    }
  }
  row.add(cell.toString());
  if (row.any((x) => x.isNotEmpty)) rows.add(row);
  return rows;
}

const int _maxChars = 600000;   // more than this is a log nobody reads on a phone

class TextualViewer extends StatefulWidget {
  const TextualViewer({super.key, required this.name, required this.bytes, required this.kind});
  final String name;
  final Uint8List bytes;
  final ViewKind kind;

  @override
  State<TextualViewer> createState() => _TextualViewerState();
}

class _TextualViewerState extends State<TextualViewer> {
  bool _source = false;
  late final String _text = () {
    var t = decodeText(widget.bytes);
    if (extOf(widget.name) == 'json') {
      try {
        t = const JsonEncoder.withIndent('  ').convert(jsonDecode(t));
      } catch (_) {/* not valid JSON: show it as it is */}
    }
    return t;
  }();

  bool get _cut => _text.length > _maxChars;
  String get _shown => _cut ? _text.substring(0, _maxChars) : _text;

  @override
  Widget build(BuildContext context) {
    final k = widget.kind;
    final canToggle = k == ViewKind.markdown || k == ViewKind.csv || k == ViewKind.html;
    Widget body;
    if (_source || k == ViewKind.text) {
      body = _mono(_shown);
    } else if (k == ViewKind.markdown) {
      body = SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(18, 14, 18, 40),
        child: Markdown(_shown, onLink: (u) => Native.openUrl(u)),
      );
    } else if (k == ViewKind.html) {
      body = SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(18, 14, 18, 40),
        child: SelectableText(htmlToText(_shown), style: const TextStyle(fontSize: 15, height: 1.45)),
      );
    } else {
      body = _table(parseCsv(_shown));
    }
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.name, overflow: TextOverflow.ellipsis),
        actions: _bar(context, widget.name, widget.bytes, extra: [
          if (k == ViewKind.html)
            IconButton(
              tooltip: tr('Abrir en el navegador'),
              icon: const Icon(Icons.open_in_browser),
              onPressed: () => Native.openFile(widget.name, widget.bytes).catchError((_) {}),
            ),
          if (canToggle)
            TextButton(
              onPressed: () => setState(() => _source = !_source),
              child: Text(_source ? tr('Vista') : tr('Texto')),
            ),
        ]),
      ),
      body: Column(children: [
        if (_cut)
          MaterialBanner(
            content: Text(tr('Es muy largo: aquí ves el principio. Descárgalo para verlo completo.')),
            actions: const [SizedBox.shrink()],
          ),
        Expanded(child: body),
      ]),
    );
  }

  Widget _mono(String t) => SingleChildScrollView(
        padding: const EdgeInsets.all(14),
        child: SelectableText(t,
            style: const TextStyle(fontFamily: 'monospace', fontSize: 12.5, height: 1.4)),
      );

  Widget _table(List<List<String>> rows) {
    if (rows.isEmpty) return Center(child: Text(tr('Está vacío.')));
    final shown = rows.length > 2000 ? rows.sublist(0, 2000) : rows;
    final width = shown.map((r) => r.length).fold<int>(0, (a, b) => a > b ? a : b);
    return Scrollbar(
      child: SingleChildScrollView(
        child: SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.all(10),
          child: Table(
            defaultColumnWidth: const IntrinsicColumnWidth(),
            border: TableBorder.all(color: Theme.of(context).dividerColor, width: 0.5),
            children: [
              for (var i = 0; i < shown.length; i++)
                TableRow(
                  decoration: i == 0
                      ? BoxDecoration(color: Theme.of(context).colorScheme.surfaceContainerHighest)
                      : null,
                  children: [
                    for (var c = 0; c < width; c++)
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                        child: ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 260),
                          child: Text(c < shown[i].length ? shown[i][c] : '',
                              style: TextStyle(
                                  fontSize: 13,
                                  fontWeight: i == 0 ? FontWeight.w600 : FontWeight.normal)),
                        ),
                      ),
                  ],
                ),
            ],
          ),
        ),
      ),
    );
  }
}

// ── audio ─────────────────────────────────────────────────────────────────────────

String clock(int ms) {
  final s = (ms / 1000).floor();
  final h = s ~/ 3600, m = (s % 3600) ~/ 60, sec = s % 60;
  final two = sec.toString().padLeft(2, '0');
  return h > 0 ? '$h:${m.toString().padLeft(2, '0')}:$two' : '$m:$two';
}

class AudioViewer extends StatefulWidget {
  const AudioViewer({super.key, required this.name, required this.bytes});
  final String name;
  final Uint8List bytes;

  @override
  State<AudioViewer> createState() => _AudioViewerState();
}

class _AudioViewerState extends State<AudioViewer> {
  bool _loaded = false, _playing = false;
  int _pos = 0, _dur = 0;
  double? _drag;
  String _error = '';
  Timer? _tick;

  @override
  void initState() {
    super.initState();
    Native.probeDuration(widget.name, widget.bytes).then((ms) {
      if (mounted) setState(() => _dur = ms);
    });
  }

  @override
  void dispose() {
    _tick?.cancel();
    Native.playStop();
    super.dispose();
  }

  Future<void> _toggle() async {
    try {
      if (!_loaded) {
        final ms = await Native.playStart(widget.name, widget.bytes);
        setState(() {
          _loaded = true;
          _playing = true;
          if (ms > 0) _dur = ms;
          _error = '';
        });
        _tick ??= Timer.periodic(const Duration(milliseconds: 250), (_) => _poll());
      } else if (_playing) {
        await Native.playPause();
        setState(() => _playing = false);
      } else {
        await Native.playResume();
        setState(() => _playing = true);
      }
    } on NativeError catch (e) {
      setState(() => _error = e.message);
    }
  }

  Future<void> _poll() async {
    final st = await Native.playState();
    if (!mounted) return;
    if (st == null) {
      // Finished: the native side lets go of the player at the end.
      setState(() {
        _loaded = false;
        _playing = false;
        _pos = 0;
      });
      return;
    }
    setState(() {
      _pos = (st['pos'] as num?)?.toInt() ?? _pos;
      _playing = st['playing'] == true;
      final d = (st['dur'] as num?)?.toInt() ?? 0;
      if (d > 0) _dur = d;
    });
  }

  @override
  Widget build(BuildContext context) {
    final c = Theme.of(context).colorScheme;
    final max = _dur > 0 ? _dur.toDouble() : 1.0;
    final value = (_drag ?? _pos.toDouble()).clamp(0.0, max);
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.name, overflow: TextOverflow.ellipsis),
        actions: _bar(context, widget.name, widget.bytes),
      ),
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Icon(Icons.graphic_eq, size: 72, color: c.primary),
            const SizedBox(height: 12),
            Text(widget.name, textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 24),
            Slider(
              value: value,
              max: max,
              onChanged: _loaded ? (v) => setState(() => _drag = v) : null,
              onChangeEnd: _loaded
                  ? (v) async {
                      await Native.playSeek(v.round());
                      setState(() {
                        _pos = v.round();
                        _drag = null;
                      });
                    }
                  : null,
            ),
            Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
              Text(clock(value.round())),
              Text(_dur > 0 ? clock(_dur) : '--:--'),
            ]),
            const SizedBox(height: 16),
            IconButton.filled(
              iconSize: 44,
              onPressed: _toggle,
              icon: Icon(_playing ? Icons.pause : Icons.play_arrow),
              tooltip: _playing ? tr('Pausa') : tr('Reproducir'),
            ),
            if (_error.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 16),
                child: Text(_error, style: TextStyle(color: c.error)),
              ),
          ]),
        ),
      ),
    );
  }
}

// ── PDF ───────────────────────────────────────────────────────────────────────────

class PdfViewer extends StatefulWidget {
  const PdfViewer({super.key, required this.name, required this.bytes});
  final String name;
  final Uint8List bytes;

  @override
  State<PdfViewer> createState() => _PdfViewerState();
}

class _PdfViewerState extends State<PdfViewer> {
  int _pages = -1;
  String _error = '';
  final Map<int, Future<Uint8List?>> _done = {};

  @override
  void initState() {
    super.initState();
    Native.pdfOpen(widget.bytes).then((n) {
      if (mounted) setState(() => _pages = n);
    }).catchError((e) {
      if (mounted) setState(() => _error = e.toString());
    });
  }

  @override
  void dispose() {
    Native.pdfClose();
    super.dispose();
  }

  // One at a time: PdfRenderer allows a single open page, so the pages are drawn in turn.
  Future<Uint8List?> _chain = Future.value(null);

  Future<Uint8List?> _page(int i, int width) =>
      _done[i] ??= (_chain = _chain.then((_) => Native.pdfPage(i, width)));

  @override
  Widget build(BuildContext context) {
    final px = (MediaQuery.of(context).size.width * MediaQuery.of(context).devicePixelRatio)
        .clamp(400, 2000)
        .round();
    Widget body;
    if (_error.isNotEmpty) {
      body = Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(_error)));
    } else if (_pages < 0) {
      body = const Center(child: CircularProgressIndicator());
    } else {
      body = InteractiveViewer(
        maxScale: 5,
        child: ListView.builder(
          itemCount: _pages,
          padding: const EdgeInsets.symmetric(vertical: 8),
          itemBuilder: (c, i) => Padding(
            padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 6),
            child: FutureBuilder<Uint8List?>(
              future: _page(i, px),
              builder: (c, s) => s.data == null
                  ? const AspectRatio(
                      aspectRatio: 0.72,
                      child: Center(child: CircularProgressIndicator(strokeWidth: 2)))
                  : Image.memory(s.data!, fit: BoxFit.fitWidth, gaplessPlayback: true),
            ),
          ),
        ),
      );
    }
    return Scaffold(
      appBar: AppBar(
        title: Text(_pages > 0 ? '${widget.name} · $_pages p.' : widget.name,
            overflow: TextOverflow.ellipsis),
        actions: _bar(context, widget.name, widget.bytes),
      ),
      body: body,
    );
  }
}
