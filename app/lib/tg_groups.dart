// This agent in Telegram groups, from the phone.
//
// The same page the console has (agent → Canales → Grupos de Telegram), over the same two
// routes: tggroups/get to read it, tggroups/set to change it. Reading needs "ver";
// every switch needs "config", so a phone that may only look sees the state and is told
// why the switches do not move.
//
// What it can do: turn group reading on or off, approve a group someone else added the
// bot to, limit a group or a person to "solo conversación" (the agent answers but every
// tool is refused), block one, or forget a group. The owner is always allowed in full,
// so the owner never appears in the people list.

import 'package:flutter/material.dart';

import 'link.dart';
import 'loading.dart';
import 'strings.dart';
import 'theme.dart';

const _modes = ['full', 'chat', 'block'];

String _modeLabel(String m) => switch (m) {
      'chat' => tr('Solo conversación'),
      'block' => tr('Bloqueado'),
      _ => tr('Permiso completo'),
    };

class TgGroupsScreen extends StatefulWidget {
  const TgGroupsScreen({
    super.key,
    required this.link,
    required this.body,
    required this.agentName,
    this.canEdit = true,
  });

  final Link link;
  final Map<String, dynamic> Function([Map<String, dynamic>?]) body;
  final String agentName;
  final bool canEdit;

  @override
  State<TgGroupsScreen> createState() => _TgGroupsScreenState();
}

class _TgGroupsScreenState extends State<TgGroupsScreen> {
  bool _loading = true;
  bool _busy = false;
  String _error = '';
  bool _enabled = false;
  bool _hasBot = true;
  bool? _readsAll;
  String _bot = '';
  List<Map<String, dynamic>> _groups = const [];
  List<Map<String, dynamic>> _users = const [];

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final res = await widget.link.reach('POST', '/api/tggroups/get',
          body: widget.body(), wait: Link.thinkingWait);
      if (!mounted) return;
      if (res['ok'] != true) {
        setState(() {
          _loading = false;
          _error = tr((res['detail'] ??
                  tr('Esta computadora todavía no tiene grupos de Telegram. Actualiza Olivaw.'))
              .toString());
        });
        return;
      }
      List<Map<String, dynamic>> rows(Object? v) => [
            for (final r in (v as List? ?? const []))
              if (r is Map) r.cast<String, dynamic>(),
          ];
      setState(() {
        _loading = false;
        _error = '';
        _enabled = res['enabled'] == true;
        _hasBot = res['has_bot'] != false;
        _readsAll = res['reads_all'] is bool ? res['reads_all'] as bool : null;
        _bot = (res['bot'] ?? '').toString();
        _groups = rows(res['groups']);
        _users = rows(res['users']);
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

  Future<void> _set(Map<String, dynamic> change) async {
    if (_busy || !widget.canEdit) return;
    setState(() => _busy = true);
    try {
      final res = await widget.link
          .reach('POST', '/api/tggroups/set', body: widget.body(change));
      if (!mounted) return;
      if (res['ok'] != true) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(
            content: Text(tr((res['detail'] ?? tr('No se pudo')).toString()))));
      }
      await _load();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(humanError(e))));
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _forget(Map<String, dynamic> g) async {
    final yes = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: Text(tr('¿Quitar este grupo?')),
        content: Text(tr('Deja de leerlo. Si vuelve a escribir ahí, tendrás que '
            'aprobarlo otra vez.')),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: Text(tr('No'))),
          TextButton(onPressed: () => Navigator.pop(c, true), child: Text(tr('Quitar'))),
        ],
      ),
    );
    if (yes == true) await _set({'chat': g['id'], 'forget': true});
  }

  Widget _modeMenu(String current, void Function(String) pick) {
    return PopupMenuButton<String>(
      enabled: widget.canEdit && !_busy,
      initialValue: current,
      onSelected: pick,
      itemBuilder: (_) => [
        for (final m in _modes)
          PopupMenuItem(value: m, child: Text(_modeLabel(m))),
      ],
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Text(_modeLabel(current),
              style: TextStyle(fontSize: 12, color: context.c.accentInk)),
          const Icon(Icons.arrow_drop_down, size: 18),
        ]),
      ),
    );
  }

  Widget _note(String text, {bool warn = false}) => Container(
        width: double.infinity,
        margin: const EdgeInsets.only(bottom: 12),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: warn ? context.c.warnBg : context.c.panel2,
          borderRadius: BorderRadius.circular(12),
        ),
        child: Text(text, style: TextStyle(fontSize: 12, color: context.c.ink)),
      );

  Widget _head(String text) => Padding(
        padding: const EdgeInsets.only(top: 18, bottom: 4),
        child: Text(text,
            style: TextStyle(
                fontWeight: FontWeight.w700, color: context.c.muted, fontSize: 12)),
      );

  @override
  Widget build(BuildContext context) {
    final approved = _groups.where((g) => g['approved'] == true).toList();
    final waiting = _groups.where((g) => g['approved'] != true).toList();
    return Scaffold(
      appBar: AppBar(title: Text(tr('Grupos de Telegram'))),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            if (_loading)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 30),
                child: Waiting(lines: ['Preguntándole a la computadora…']),
              ),
            if (_error.isNotEmpty) _note(_error, warn: true),
            if (!_loading && _error.isEmpty) ...[
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                value: _enabled,
                onChanged: (!widget.canEdit || _busy || !_hasBot)
                    ? null
                    : (v) => _set({'enabled': v}),
                title: Text(tr('Leer sus grupos de Telegram')),
                subtitle: Text(
                  tr('Lee todo lo que se dice en los grupos aprobados y solo contesta '
                      'cuando lo etiquetan (@) o le responden.'),
                  style: TextStyle(fontSize: 11, color: context.c.muted),
                ),
              ),
              if (!widget.canEdit)
                _note(tr('Para cambiar esto, este teléfono necesita el permiso de '
                    'configuración.')),
              if (!_hasBot)
                _note(tr('Este agente todavía no tiene bot de Telegram.'), warn: true),
              if (_enabled && _readsAll == false)
                _note(
                    trp(
                        'Telegram todavía no le deja leer todo: en @BotFather → /mybots → '
                        '{0} → Bot Settings → Group Privacy → Turn off. Luego sácalo del '
                        'grupo y vuelve a agregarlo (o hazlo administrador).',
                        [_bot.isEmpty ? tr('su bot') : '@$_bot']),
                    warn: true),
              if (_enabled)
                _note(tr('Para aprobar un grupo, agrégalo y etiquétalo tú una vez. Cualquiera '
                    'del grupo puede pedirle cosas; la primera vez que alguien lo hace te '
                    'aviso por Telegram para que decidas si lo limitas.')),
              if (waiting.isNotEmpty) ...[
                _head(tr('Esperando tu aprobación')),
                for (final g in waiting)
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    leading: const Icon(Icons.group_add_outlined),
                    title: Text((g['title'] ?? g['id']).toString()),
                    subtitle: Text(tr('Alguien lo agregó; no lee nada hasta que lo apruebes.'),
                        style: TextStyle(fontSize: 11, color: context.c.muted)),
                    trailing: TextButton(
                      onPressed: (!widget.canEdit || _busy)
                          ? null
                          : () => _set({
                                'chat': g['id'],
                                'approved': true,
                                'title': g['title'],
                              }),
                      child: Text(tr('Aprobar')),
                    ),
                  ),
              ],
              _head(tr('Grupos que lee')),
              if (approved.isEmpty)
                Text(tr('Ninguno todavía.'),
                    style: TextStyle(fontSize: 12, color: context.c.muted)),
              for (final g in approved)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: const Icon(Icons.groups_outlined),
                  title: Text((g['title'] ?? g['id']).toString()),
                  subtitle: Text(
                      (g['people'] as List? ?? const []).isEmpty
                          ? tr('Nadie más le ha pedido nada.')
                          : trp('{0} persona(s) le han pedido cosas',
                              [(g['people'] as List).length]),
                      style: TextStyle(fontSize: 11, color: context.c.muted)),
                  trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                    _modeMenu((g['mode'] ?? 'full').toString(),
                        (m) => _set({'chat': g['id'], 'mode': m})),
                    if (widget.canEdit)
                      IconButton(
                        icon: const Icon(Icons.close, size: 18),
                        tooltip: tr('Quitar'),
                        onPressed: _busy ? null : () => _forget(g),
                      ),
                  ]),
                ),
              if (_users.isNotEmpty) ...[
                _head(tr('Personas')),
                for (final u in _users)
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    leading: const Icon(Icons.person_outline),
                    title: Text((u['name'] ?? u['id']).toString()),
                    trailing: _modeMenu((u['mode'] ?? 'full').toString(),
                        (m) => _set({'user': u['id'], 'mode': m})),
                  ),
              ],
              const SizedBox(height: 12),
              Text(
                tr('«Solo conversación»: contesta, pero no usa ninguna herramienta. Tú '
                    'siempre tienes permiso completo.'),
                style: TextStyle(fontSize: 11, color: context.c.muted),
              ),
            ],
            if (_busy)
              const Padding(
                padding: EdgeInsets.only(top: 20),
                child: Center(child: CircularProgressIndicator()),
              ),
          ],
        ),
      ),
    );
  }
}
