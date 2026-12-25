// Two panels for the main screen: conversations in motion, and routine results.
//
// CONVERSACIONES answers "is anyone working on something, and is there anything new
// for me?" across every agent and every channel (Telegram, WhatsApp, this phone, the
// computer) - the agents tab only ever answered it one agent at a time. Working ones
// first, with a spinner; then the ones with an answer this phone has not opened yet;
// then the rest. "Seen" is remembered on the phone (ids and times only, never words).
//
// RUTINAS keeps what routines produce apart from conversations: a report every Monday
// is read differently from a chat, and mixed in with chats it was neither. Each routine
// opens to its own history, newest first, and two runs can be put side by side to see
// what changed from one week to the next.
//
// Both read the computer's activity.py, which reads Hermes' own records - so what is
// here is what Telegram received, kept after the chat has scrolled away.

import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'link.dart';
import 'markdown.dart';
import 'native.dart';
import 'strings.dart';

const _seenKey = 'olivaw.inbox.seen.v1';
const Duration inboxEvery = Duration(seconds: 15);

String ago(double epoch) {
  if (epoch <= 0) return '';
  final d = DateTime.now().difference(DateTime.fromMillisecondsSinceEpoch((epoch * 1000).round()));
  if (d.inMinutes < 1) return tr('ahora');
  if (d.inMinutes < 60) return '${d.inMinutes} min';
  if (d.inHours < 24) return '${d.inHours} h';
  if (d.inDays < 7) return '${d.inDays} d';
  final t = DateTime.fromMillisecondsSinceEpoch((epoch * 1000).round());
  return '${t.day}/${t.month}';
}

String stamp(double epoch) {
  final t = DateTime.fromMillisecondsSinceEpoch((epoch * 1000).round());
  String two(int n) => n.toString().padLeft(2, '0');
  return '${two(t.day)}/${two(t.month)}/${t.year} ${two(t.hour)}:${two(t.minute)}';
}

/// Which section a conversation goes in: working, new (an answer not opened yet), seen.
String sectionOf(Map<String, dynamic> c, Map<String, double> seen) {
  if (c['working'] == true) return 'working';
  final last = (c['last_at'] as num?)?.toDouble() ?? 0;
  final was = seen[(c['session_id'] ?? '').toString()] ?? 0;
  if (c['last_role'] == 'assistant' && last > was + 1) return 'new';
  return 'seen';
}

Future<Map<String, double>> loadSeen() async {
  final p = await SharedPreferences.getInstance();
  try {
    return (jsonDecode(p.getString(_seenKey) ?? '{}') as Map)
        .map((k, v) => MapEntry('$k', (v as num).toDouble()));
  } catch (_) {
    return {};
  }
}

Future<void> markSeen(String sid, double at) async {
  final p = await SharedPreferences.getInstance();
  final m = await loadSeen();
  m[sid] = at;
  // Keep the newest 400: an old conversation that comes back is new again anyway.
  final keep = Map.fromEntries((m.entries.toList()..sort((a, b) => b.value.compareTo(a.value)))
      .take(400));
  await p.setString(_seenKey, jsonEncode(keep));
}

// ── conversations ────────────────────────────────────────────────────────────────

const int inboxPage = 15;
const Duration inboxWait = Duration(seconds: 15);

/// Words for a failed inbox read. A computer that has not updated yet does not know the
/// request at all - say THAT, rather than an error the owner cannot act on.
String inboxError(Object e) {
  final s = e.toString().toLowerCase();
  if (s.contains('ruta desconocida') || s.contains('no permit') || s.contains('404')) {
    return tr('Tu computadora todavía no tiene esta función: se actualiza sola en cuanto tus agentes terminan lo que están haciendo.');
  }
  return humanError(e);
}

/// The first page of conversations, kept fresh for the whole main screen: the badge on
/// the tab, the "Pendientes" on the agents list and the Conversaciones tab all read it,
/// so one small request every [inboxEvery] serves all three.
class InboxWatcher extends ChangeNotifier {
  InboxWatcher(this.link);
  final Link link;
  List<Map<String, dynamic>> rows = [];
  Map<String, double> seen = {};
  bool loaded = false, more = false;
  double? next;
  String error = '';
  Timer? _timer;
  bool _busy = false;

  /// Working + answered-but-not-opened: what the badge counts.
  int get pending => rows.where((c) => sectionOf(c, seen) != 'seen').length;
  List<Map<String, dynamic>> get pendingRows =>
      rows.where((c) => sectionOf(c, seen) != 'seen').toList();

  void start() {
    refresh();
    _timer ??= Timer.periodic(inboxEvery, (_) => refresh());
  }

  void stop() {
    _timer?.cancel();
    _timer = null;
  }

  Future<void> refresh() async {
    if (_busy) return;
    _busy = true;
    try {
      final res = await link.reach('POST', '/api/activity/inbox',
          body: {'limit': inboxPage}, wait: inboxWait);
      seen = await loadSeen();
      if (res['ok'] == true) {
        rows = ((res['conversations'] as List?) ?? [])
            .map((e) => (e as Map).cast<String, dynamic>())
            .toList();
        more = res['more'] == true;
        next = (res['next'] as num?)?.toDouble();
        error = '';
      } else {
        error = inboxError((res['detail'] ?? '').toString());
      }
    } catch (e) {
      error = inboxError(e);
    } finally {
      loaded = true;
      _busy = false;
      notifyListeners();
    }
  }

  Future<void> reseen() async {
    seen = await loadSeen();
    notifyListeners();
  }
}

/// "Pendientes" at the top of the agents list: what is working and what has an answer
/// waiting, without opening a tab.
class PendingStrip extends StatelessWidget {
  const PendingStrip({super.key, required this.watcher, required this.onOpen, required this.onAll});
  final InboxWatcher watcher;
  final void Function(String slug, String sid) onOpen;
  final VoidCallback onAll;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: watcher,
      builder: (context, _) {
        final rows = watcher.pendingRows;
        if (rows.isEmpty) return const SizedBox.shrink();
        return Card(
          margin: const EdgeInsets.fromLTRB(12, 10, 12, 4),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 8, 0),
              child: Row(children: [
                Expanded(
                    child: Text('${tr('Pendientes')} (${rows.length})',
                        style: Theme.of(context).textTheme.titleSmall)),
                TextButton(onPressed: onAll, child: Text(tr('Ver todas'))),
              ]),
            ),
            for (final c in rows.take(3))
              _ConversationRow(
                c: c,
                section: sectionOf(c, watcher.seen),
                onTap: () async {
                  await markSeen((c['session_id'] ?? '').toString(),
                      (c['last_at'] as num?)?.toDouble() ?? 0);
                  onOpen((c['agent'] ?? '').toString(), (c['session_id'] ?? '').toString());
                  watcher.reseen();
                },
              ),
          ]),
        );
      },
    );
  }
}

class ConversationsTab extends StatefulWidget {
  const ConversationsTab({super.key, required this.link, required this.onOpen, this.watcher});
  final Link link;

  /// The main screen's watcher: its first page is drawn at once, before anything is asked.
  final InboxWatcher? watcher;

  /// Open agent [slug]'s chat at conversation [sid].
  final void Function(String slug, String sid) onOpen;

  @override
  State<ConversationsTab> createState() => _ConversationsTabState();
}

class _ConversationsTabState extends State<ConversationsTab> {
  List<Map<String, dynamic>> _rows = [];
  final List<Map<String, dynamic>> _older = [];   // pages after the first
  Map<String, double> _seen = {};
  bool _loading = true, _more = false, _paging = false;
  double? _next;
  String _error = '';
  Timer? _timer;
  late final InboxWatcher _w = widget.watcher ?? InboxWatcher(widget.link);
  final ScrollController _scroll = ScrollController();

  @override
  void initState() {
    super.initState();
    _w.addListener(_fromWatcher);
    if (_w.loaded) _fromWatcher();
    if (widget.watcher == null) {
      _w.start();
    } else {
      _w.refresh();
    }
    _scroll.addListener(() {
      if (_scroll.position.pixels > _scroll.position.maxScrollExtent - 400) _page();
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    _w.removeListener(_fromWatcher);
    if (widget.watcher == null) _w.stop();
    _scroll.dispose();
    super.dispose();
  }

  void _fromWatcher() {
    if (!mounted) return;
    setState(() {
      _rows = _w.rows;
      _seen = _w.seen;
      _loading = false;
      _error = _w.rows.isEmpty ? _w.error : '';
      if (_older.isEmpty) {
        _more = _w.more;
        _next = _w.next;
      }
    });
  }

  Future<void> _load({bool quiet = false}) async {
    _older.clear();
    await _w.refresh();
  }

  /// The next page, older than the last one shown - fetched as the list nears its end.
  Future<void> _page() async {
    if (_paging || !_more || _next == null) return;
    setState(() => _paging = true);
    try {
      final res = await widget.link.reach('POST', '/api/activity/inbox',
          body: {'limit': inboxPage, 'before': _next}, wait: inboxWait);
      if (!mounted) return;
      final have = {for (final r in [..._rows, ..._older]) r['session_id']};
      setState(() {
        _older.addAll(((res['conversations'] as List?) ?? [])
            .map((e) => (e as Map).cast<String, dynamic>())
            .where((r) => !have.contains(r['session_id'])));
        _more = res['more'] == true;
        _next = (res['next'] as num?)?.toDouble();
      });
    } catch (_) {
      // a page that did not come is tried again on the next scroll
    } finally {
      if (mounted) setState(() => _paging = false);
    }
  }

  Future<void> _tap(Map<String, dynamic> c) async {
    final sid = (c['session_id'] ?? '').toString();
    await markSeen(sid, (c['last_at'] as num?)?.toDouble() ?? 0);
    widget.onOpen((c['agent'] ?? '').toString(), sid);
    await _w.reseen();
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const Center(child: CircularProgressIndicator());
    if (_error.isNotEmpty && _rows.isEmpty) {
      return Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(_error)));
    }
    final groups = {'working': <Map<String, dynamic>>[], 'new': <Map<String, dynamic>>[],
                    'seen': <Map<String, dynamic>>[]};
    for (final c in [..._rows, ..._older]) {
      groups[sectionOf(c, _seen)]!.add(c);
    }
    final titles = {'working': tr('Trabajando ahora'), 'new': tr('Nuevas para ti'),
                    'seen': tr('Recientes')};
    return RefreshIndicator(
      onRefresh: _load,
      child: _rows.isEmpty
          ? ListView(children: [
              Padding(
                padding: const EdgeInsets.all(28),
                child: Text(tr('No hay conversaciones en las últimas dos semanas.'),
                    textAlign: TextAlign.center),
              )
            ])
          : ListView(controller: _scroll, physics: const AlwaysScrollableScrollPhysics(), children: [
              for (final k in ['working', 'new', 'seen'])
                if (groups[k]!.isNotEmpty) ...[
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
                    child: Text('${titles[k]} (${groups[k]!.length})',
                        style: Theme.of(context).textTheme.labelLarge),
                  ),
                  for (final c in groups[k]!) _ConversationRow(c: c, section: k, onTap: () => _tap(c)),
                ],
              if (_paging)
                const Padding(
                  padding: EdgeInsets.all(16),
                  child: Center(child: CircularProgressIndicator(strokeWidth: 2)),
                ),
            ]),
    );
  }
}

class _ConversationRow extends StatelessWidget {
  const _ConversationRow({required this.c, required this.section, required this.onTap});
  final Map<String, dynamic> c;
  final String section;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final who = (c['who'] ?? '').toString();
    final channel = (c['channel_name'] ?? '').toString();
    final preview = (c['preview'] ?? '').toString();
    return ListTile(
      onTap: onTap,
      leading: CircleAvatar(
        backgroundColor: cs.primaryContainer,
        child: Text(((c['agent_name'] ?? '?').toString()).characters.first.toUpperCase(),
            style: TextStyle(color: cs.onPrimaryContainer)),
      ),
      title: Text((c['title'] ?? '').toString(), maxLines: 1, overflow: TextOverflow.ellipsis,
          style: TextStyle(fontWeight: section == 'new' ? FontWeight.w700 : FontWeight.w500)),
      subtitle: Text(
        [
          '${c['agent_name']} · $channel${who.isNotEmpty ? ' · $who' : ''}',
          if (section == 'working') tr('Trabajando…') else if (preview.isNotEmpty) preview,
        ].join('\n'),
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
      ),
      isThreeLine: true,
      trailing: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Text(ago((c['last_at'] as num?)?.toDouble() ?? 0), style: Theme.of(context).textTheme.bodySmall),
          const SizedBox(height: 6),
          if (section == 'working')
            const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
          else if (section == 'new')
            Container(width: 10, height: 10,
                decoration: BoxDecoration(color: cs.primary, shape: BoxShape.circle)),
        ],
      ),
    );
  }
}

// ── routines ─────────────────────────────────────────────────────────────────────

class RoutinesPanel extends StatefulWidget {
  const RoutinesPanel({super.key, required this.link});
  final Link link;

  @override
  State<RoutinesPanel> createState() => _RoutinesPanelState();
}

class _RoutinesPanelState extends State<RoutinesPanel> {
  List<Map<String, dynamic>> _rows = [];
  bool _loading = true;
  String _error = '';
  String _filter = '';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final res = await widget.link.reach('POST', '/api/activity/routines');
      if (!mounted) return;
      setState(() {
        _rows = ((res['routines'] as List?) ?? [])
            .map((e) => (e as Map).cast<String, dynamic>())
            .toList();
        _loading = false;
        _error = res['ok'] == true ? '' : tr((res['detail'] ?? 'No se pudo').toString());
      });
    } catch (e) {
      if (mounted) {
        setState(() {
          _loading = false;
          _error = humanError(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const Center(child: CircularProgressIndicator());
    if (_error.isNotEmpty) {
      return Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(_error)));
    }
    final agents = <String>{for (final r in _rows) (r['agent_name'] ?? '').toString()}.toList();
    final shown = _filter.isEmpty
        ? _rows
        : _rows.where((r) => r['agent_name'] == _filter).toList();
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(children: [
        if (agents.length > 1)
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.fromLTRB(12, 10, 12, 0),
            child: Row(children: [
              ChoiceChip(label: Text(tr('Todos')), selected: _filter.isEmpty,
                  onSelected: (_) => setState(() => _filter = '')),
              for (final a in agents)
                Padding(
                  padding: const EdgeInsets.only(left: 6),
                  child: ChoiceChip(label: Text(a), selected: _filter == a,
                      onSelected: (_) => setState(() => _filter = a)),
                ),
            ]),
          ),
        if (shown.isEmpty)
          Padding(
            padding: const EdgeInsets.all(28),
            child: Text(tr('Tus rutinas todavía no han producido nada.'), textAlign: TextAlign.center),
          ),
        for (final r in shown)
          ListTile(
            leading: Icon(
              r['last_failed'] == true
                  ? Icons.error_outline
                  : (r['last_silent'] == true ? Icons.notifications_off_outlined : Icons.event_note_outlined),
              color: r['last_failed'] == true ? Theme.of(context).colorScheme.error : null,
            ),
            title: Text((r['name'] ?? '').toString(), maxLines: 1, overflow: TextOverflow.ellipsis),
            subtitle: Text(
              [
                '${r['agent_name']} · ${r['runs']} ${tr('resultados')} · ${ago((r['last_at'] as num?)?.toDouble() ?? 0)}',
                if (r['last_failed'] == true)
                  tr('La última vez falló')
                else if (r['last_silent'] == true)
                  tr('La última vez no tuvo nada que decir')
                else if ((r['excerpt'] ?? '').toString().isNotEmpty)
                  r['excerpt'].toString(),
              ].join('\n'),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
            ),
            isThreeLine: true,
            onTap: () => Navigator.push(
              context,
              MaterialPageRoute(builder: (_) => RoutineHistory(link: widget.link, routine: r)),
            ),
          ),
      ]),
    );
  }
}

class RoutineHistory extends StatefulWidget {
  const RoutineHistory({super.key, required this.link, required this.routine});
  final Link link;
  final Map<String, dynamic> routine;

  @override
  State<RoutineHistory> createState() => _RoutineHistoryState();
}

class _RoutineHistoryState extends State<RoutineHistory> {
  final List<Map<String, dynamic>> _runs = [];
  bool _more = false, _loading = true, _hideSilent = true;
  String _error = '';
  final List<String> _picked = [];   // two runs to compare

  Map<String, dynamic> get _who =>
      {'profile': widget.routine['profile'], 'job': widget.routine['job']};

  @override
  void initState() {
    super.initState();
    _page();
  }

  Future<void> _page() async {
    try {
      final res = await widget.link.reach('POST', '/api/activity/runs', body: {
        ..._who,
        'limit': 25,
        if (_runs.isNotEmpty) 'before': _runs.last['file'],
      });
      if (!mounted) return;
      setState(() {
        _runs.addAll(((res['runs'] as List?) ?? []).map((e) => (e as Map).cast<String, dynamic>()));
        _more = res['more'] == true;
        _loading = false;
        _error = res['ok'] == true ? '' : tr((res['detail'] ?? 'No se pudo').toString());
      });
    } catch (e) {
      if (mounted) {
        setState(() {
          _loading = false;
          _error = humanError(e);
        });
      }
    }
  }

  void _open(Map<String, dynamic> run) {
    if (_picked.isNotEmpty) {
      _togglePick(run);
      return;
    }
    Navigator.push(context, MaterialPageRoute(
        builder: (_) => RunScreen(link: widget.link, who: _who, files: [run['file'].toString()],
                                  title: (widget.routine['name'] ?? '').toString())));
  }

  void _togglePick(Map<String, dynamic> run) {
    final f = run['file'].toString();
    setState(() {
      if (_picked.contains(f)) {
        _picked.remove(f);
      } else {
        if (_picked.length == 2) _picked.removeAt(0);
        _picked.add(f);
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final shown = _hideSilent ? _runs.where((r) => r['silent'] != true).toList() : _runs;
    return Scaffold(
      appBar: AppBar(
        title: Text((widget.routine['name'] ?? '').toString(), overflow: TextOverflow.ellipsis),
        actions: [
          IconButton(
            tooltip: _hideSilent ? tr('Mostrar las que no dijeron nada') : tr('Ocultar las que no dijeron nada'),
            icon: Icon(_hideSilent ? Icons.visibility_off_outlined : Icons.visibility_outlined),
            onPressed: () => setState(() => _hideSilent = !_hideSilent),
          ),
        ],
      ),
      floatingActionButton: _picked.length == 2
          ? FloatingActionButton.extended(
              icon: const Icon(Icons.compare_arrows),
              label: Text(tr('Comparar')),
              onPressed: () {
                final pair = [..._picked]..sort();
                Navigator.push(context, MaterialPageRoute(
                    builder: (_) => RunScreen(link: widget.link, who: _who, files: pair,
                                              title: (widget.routine['name'] ?? '').toString())));
              },
            )
          : null,
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _error.isNotEmpty
              ? Center(child: Text(_error))
              : ListView(children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 10, 16, 4),
                    child: Text(
                      [
                        if ((widget.routine['schedule'] ?? '').toString().isNotEmpty)
                          '${tr('Horario')}: ${widget.routine['schedule']}',
                        _picked.isEmpty
                            ? tr('Mantén presionados dos resultados para compararlos.')
                            : tr('Elige otro para comparar.'),
                      ].join(' · '),
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                  ),
                  for (final r in shown)
                    ListTile(
                      selected: _picked.contains(r['file']),
                      selectedTileColor: cs.primaryContainer.withValues(alpha: 0.4),
                      leading: Icon(
                        r['failed'] == true
                            ? Icons.error_outline
                            : (r['silent'] == true ? Icons.notifications_off_outlined : Icons.description_outlined),
                        color: r['failed'] == true ? cs.error : null,
                      ),
                      title: Text(stamp((r['at'] as num?)?.toDouble() ?? 0)),
                      subtitle: Text(
                        r['failed'] == true
                            ? tr('Falló')
                            : (r['silent'] == true
                                ? tr('No tuvo nada que decir')
                                : (r['excerpt'] ?? '').toString()),
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                      ),
                      onTap: () => _open(r),
                      onLongPress: () => _togglePick(r),
                    ),
                  if (_more)
                    Padding(
                      padding: const EdgeInsets.all(12),
                      child: OutlinedButton(onPressed: _page, child: Text(tr('Ver anteriores'))),
                    ),
                ]),
    );
  }
}

/// One result - or two, side by side on a wide screen and as two tabs on a narrow one.
class RunScreen extends StatefulWidget {
  const RunScreen({super.key, required this.link, required this.who, required this.files,
                   required this.title});
  final Link link;
  final Map<String, dynamic> who;
  final List<String> files;
  final String title;

  @override
  State<RunScreen> createState() => _RunScreenState();
}

class _RunScreenState extends State<RunScreen> {
  final Map<String, Map<String, dynamic>> _got = {};
  String _error = '';

  @override
  void initState() {
    super.initState();
    for (final f in widget.files) {
      widget.link.reach('POST', '/api/activity/run', body: {...widget.who, 'file': f}).then((res) {
        if (!mounted) return;
        setState(() {
          if (res['ok'] == true) {
            _got[f] = res;
          } else {
            _error = tr((res['detail'] ?? 'No se pudo').toString());
          }
        });
      }).catchError((e) {
        if (mounted) setState(() => _error = humanError(e));
      });
    }
  }

  Widget _one(String f) {
    final r = _got[f];
    if (r == null) return const Center(child: CircularProgressIndicator());
    final md = (r['markdown'] ?? '').toString();
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 40),
      child: r['silent'] == true
          ? Text(tr('Esta vez no tuvo nada que decir.'))
          : Markdown(r['failed'] == true ? '**${tr('Falló')}**\n\n$md' : md,
              onLink: (u) => Native.openUrl(u)),
    );
  }

  String _label(String f) => stamp((_got[f]?['at'] as num?)?.toDouble() ??
      (DateTime.tryParse(f.substring(0, 10))?.millisecondsSinceEpoch ?? 0) / 1000);

  @override
  Widget build(BuildContext context) {
    final download = IconButton(
      tooltip: tr('Descargar'),
      icon: const Icon(Icons.download_outlined),
      onPressed: () async {
        final messenger = ScaffoldMessenger.of(context);
        for (final f in widget.files) {
          final md = (_got[f]?['markdown'] ?? '').toString();
          if (md.isEmpty) continue;
          try {
            final name = '${widget.title} ${f.replaceAll('.md', '')}.md'
                .replaceAll(RegExp(r'[\\/:*?"<>|]'), '-');
            final where = await Native.save(name, utf8.encode(md));
            messenger.showSnackBar(SnackBar(content: Text(trp('Guardado en {0}', [where]))));
          } on NativeError catch (e) {
            messenger.showSnackBar(SnackBar(content: Text(e.message)));
          }
        }
      },
    );
    if (_error.isNotEmpty && _got.isEmpty) {
      return Scaffold(appBar: AppBar(title: Text(widget.title)), body: Center(child: Text(_error)));
    }
    if (widget.files.length == 1) {
      final f = widget.files.first;
      return Scaffold(
        appBar: AppBar(title: Text(_got[f] == null ? widget.title : _label(f)), actions: [download]),
        body: _one(f),
      );
    }
    final wide = MediaQuery.of(context).size.width >= 700;
    if (wide) {
      return Scaffold(
        appBar: AppBar(title: Text('${tr('Comparar')}: ${widget.title}'), actions: [download]),
        body: Row(children: [
          for (final f in widget.files) ...[
            Expanded(
              child: Column(children: [
                Padding(padding: const EdgeInsets.all(8), child: Text(_label(f),
                    style: Theme.of(context).textTheme.titleSmall)),
                Expanded(child: _one(f)),
              ]),
            ),
            if (f != widget.files.last) const VerticalDivider(width: 1),
          ],
        ]),
      );
    }
    return DefaultTabController(
      length: widget.files.length,
      child: Scaffold(
        appBar: AppBar(
          title: Text(tr('Comparar')),
          actions: [download],
          bottom: TabBar(tabs: [for (final f in widget.files) Tab(text: _label(f))]),
        ),
        body: TabBarView(children: [for (final f in widget.files) _one(f)]),
      ),
    );
  }
}
