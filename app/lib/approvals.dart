// What the agent asked permission for, answered from the phone.
//
// The agent proposes before it builds (the computer's proposals.py): a note, a script, a
// recurring report. Until now the answer came from the computer's console or from the
// chat. This is the third door: a badge on the main screen, a list of what is waiting,
// and one tap to say yes or no - with a reason, which the agent reads and learns from.
//
// Notifications without Firebase. Push would mean a third party holding a token for
// every phone and seeing what the agent proposes - the very thing the rest of this app
// avoids. So the phone looks for itself: when the app opens, when it comes back to the
// front, and every few minutes while Android lets it live. A new proposal found while
// the app is in the background becomes an ordinary local notification. When the app has
// been closed for good, the agent still asks in the chat, as it always did.

import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'link.dart';
import 'native.dart';
import 'strings.dart';

const _seenKey = 'olivaw.proposals.seen.v1';
const Duration checkEvery = Duration(minutes: 5);

/// Pending proposals in a /api/proposals/list answer.
List<Map<String, dynamic>> pendingIn(Map<String, dynamic>? res) {
  final out = <Map<String, dynamic>>[];
  final list = res?['pending'] ?? res?['proposals'];
  if (list is List) {
    for (final p in list) {
      if (p is Map && (p['state'] ?? 'pendiente') == 'pendiente') {
        out.add(p.cast<String, dynamic>());
      }
    }
  }
  return out;
}

/// The ids not seen before - each is notified once, ever.
List<Map<String, dynamic>> newOnes(List<Map<String, dynamic>> pending, Set<String> seen) =>
    pending.where((p) => !seen.contains((p['id'] ?? '').toString())).toList();

String notice(List<Map<String, dynamic>> fresh) {
  if (fresh.length == 1) {
    return '${tr('Tu agente propone')}: ${(fresh.first['title'] ?? '').toString()}';
  }
  return '${tr('Tu agente tiene propuestas esperando tu respuesta')} (${fresh.length})';
}

/// Keeps the count fresh and says when something new arrives.
class ApprovalWatcher {
  ApprovalWatcher(this.link, {this.onCount});
  final Link link;
  final void Function(int)? onCount;
  Timer? _timer;
  bool inFront = true;
  int count = 0;

  void start() {
    check();
    _timer ??= Timer.periodic(checkEvery, (_) => check());
  }

  void stop() {
    _timer?.cancel();
    _timer = null;
  }

  Future<void> check() async {
    Map<String, dynamic> res;
    try {
      res = await link.reach('POST', '/api/proposals/list', body: {'limit': 40});
    } catch (_) {
      return; // out of reach: try again later, say nothing
    }
    final pending = pendingIn(res);
    count = pending.length;
    onCount?.call(count);
    final prefs = await SharedPreferences.getInstance();
    Set<String> seen;
    try {
      seen = (jsonDecode(prefs.getString(_seenKey) ?? '[]') as List)
          .map((e) => '$e')
          .toSet();
    } catch (_) {
      seen = {};
    }
    final fresh = newOnes(pending, seen);
    if (fresh.isEmpty) return;
    // In front, the badge is the notice; a notification on top would be noise.
    if (!inFront) await Native.notify('Olivaw', notice(fresh));
    seen.addAll(fresh.map((p) => (p['id'] ?? '').toString()));
    // Keep the list from growing forever: what is no longer pending can be forgotten.
    final still = pending.map((p) => (p['id'] ?? '').toString()).toSet();
    await prefs.setString(_seenKey, jsonEncode(seen.where(still.contains).toList()));
  }
}

class ApprovalsButton extends StatelessWidget {
  const ApprovalsButton({super.key, required this.link, required this.count, this.after});
  final Link link;
  final int count;
  final VoidCallback? after;

  @override
  Widget build(BuildContext context) => IconButton(
        tooltip: tr('Por aprobar'),
        icon: Badge(
          isLabelVisible: count > 0,
          label: Text('$count'),
          child: const Icon(Icons.how_to_vote_outlined),
        ),
        onPressed: () => Navigator.push(
          context,
          MaterialPageRoute(builder: (_) => ApprovalsScreen(link: link)),
        ).then((_) => after?.call()),
      );
}

class ApprovalsScreen extends StatefulWidget {
  const ApprovalsScreen({super.key, required this.link});
  final Link link;

  @override
  State<ApprovalsScreen> createState() => _ApprovalsScreenState();
}

class _ApprovalsScreenState extends State<ApprovalsScreen> {
  List<Map<String, dynamic>> _items = [];
  bool _loading = true;
  String _error = '';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final res = await widget.link.reach('POST', '/api/proposals/list', body: {'limit': 40});
      setState(() {
        _items = pendingIn(res);
        _loading = false;
        _error = res['ok'] == false ? tr((res['detail'] ?? '').toString()) : '';
      });
    } catch (e) {
      setState(() {
        _loading = false;
        _error = humanError(e);
      });
    }
  }

  Future<void> _decide(Map<String, dynamic> p, bool yes) async {
    final messenger = ScaffoldMessenger.of(context);
    String comment = '';
    if (!yes) {
      // The reason is the part the agent learns from, so it is asked - and optional.
      final c = TextEditingController();
      final go = await showDialog<bool>(
        context: context,
        builder: (d) => AlertDialog(
          title: Text(tr('¿Por qué no?')),
          content: TextField(
            controller: c,
            maxLines: 3,
            decoration: InputDecoration(hintText: tr('Opcional: así no te lo vuelve a proponer igual')),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(d, false), child: Text(tr('Cancelar'))),
            FilledButton(onPressed: () => Navigator.pop(d, true), child: Text(tr('Rechazar'))),
          ],
        ),
      );
      if (go != true) return;
      comment = c.text.trim();
    }
    final res = await widget.link.reach('POST', '/api/proposals/decide', body: {
      'id': p['id'],
      'state': yes ? 'aceptada' : 'rechazada',
      if (comment.isNotEmpty) 'comment': comment,
    });
    if (!mounted) return;
    if (res['ok'] == true) {
      setState(() => _items.removeWhere((x) => x['id'] == p['id']));
      messenger.showSnackBar(SnackBar(
          content: Text(yes ? tr('Aprobada: tu agente se pone a ello') : tr('Rechazada'))));
    } else {
      messenger.showSnackBar(
          SnackBar(content: Text(tr((res['detail'] ?? 'No se pudo').toString()))));
    }
  }

  @override
  Widget build(BuildContext context) {
    Widget body;
    if (_loading) {
      body = const Center(child: CircularProgressIndicator());
    } else if (_error.isNotEmpty) {
      body = Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(_error)));
    } else if (_items.isEmpty) {
      body = Center(
          child: Padding(
              padding: const EdgeInsets.all(28),
              child: Text(tr('Nada esperando tu respuesta.'), textAlign: TextAlign.center)));
    } else {
      body = ListView.separated(
        padding: const EdgeInsets.all(12),
        itemCount: _items.length,
        separatorBuilder: (_, __) => const SizedBox(height: 10),
        itemBuilder: (c, i) {
          final p = _items[i];
          final why = (p['why'] ?? '').toString();
          final effort = (p['effort'] ?? '').toString();
          final detail = (p['body'] ?? '').toString();
          return Card(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 14, 16, 10),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text((p['title'] ?? '').toString(), style: Theme.of(c).textTheme.titleMedium),
                if (why.isNotEmpty) ...[const SizedBox(height: 6), Text(why)],
                if (effort.isNotEmpty)
                  Padding(
                      padding: const EdgeInsets.only(top: 4),
                      child: Text('${tr('Esfuerzo')}: $effort',
                          style: Theme.of(c).textTheme.bodySmall)),
                if (detail.isNotEmpty)
                  ExpansionTile(
                    tilePadding: EdgeInsets.zero,
                    title: Text(tr('Ver el detalle'), style: Theme.of(c).textTheme.bodySmall),
                    children: [Text(detail, style: Theme.of(c).textTheme.bodySmall)],
                  ),
                Row(mainAxisAlignment: MainAxisAlignment.end, children: [
                  TextButton(onPressed: () => _decide(p, false), child: Text(tr('Rechazar'))),
                  const SizedBox(width: 8),
                  FilledButton(onPressed: () => _decide(p, true), child: Text(tr('Aprobar'))),
                ]),
              ]),
            ),
          );
        },
      );
    }
    return Scaffold(
      appBar: AppBar(title: Text(tr('Por aprobar'))),
      body: RefreshIndicator(onRefresh: _load, child: body),
    );
  }
}
