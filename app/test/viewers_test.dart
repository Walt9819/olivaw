// Files read in the app, and the conversation panel's sections.

import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:olivaw/activity.dart';
import 'package:olivaw/link.dart';
import 'package:olivaw/viewers.dart';

void main() {
  test('each kind an agent produces has a viewer in the app', () {
    expect(viewKindOf('Informe semanal.md'), ViewKind.markdown);
    expect(viewKindOf('NOTAS.MARKDOWN'), ViewKind.markdown);
    expect(viewKindOf('nota de voz.mp3'), ViewKind.audio);
    expect(viewKindOf('a.m4a'), ViewKind.audio);
    expect(viewKindOf('ventas.csv'), ViewKind.csv);
    expect(viewKindOf('page.html'), ViewKind.html);
    expect(viewKindOf('contrato.pdf'), ViewKind.pdf);
    expect(viewKindOf('datos.json'), ViewKind.text);
    expect(viewKindOf('deck.pptx'), ViewKind.none);   // still goes to another app
    expect(viewKindOf('sin_extension'), ViewKind.none);
  });

  test('CSV: quotes, embedded commas, semicolons and tabs', () {
    final rows = parseCsv('Nombre,Monto\n"Pérez, Ana","1,200"\nLuis,300\n');
    expect(rows, [['Nombre', 'Monto'], ['Pérez, Ana', '1,200'], ['Luis', '300']]);
    expect(parseCsv('a;b\n1;2')[1], ['1', '2']);
    expect(parseCsv('a\tb\n1\t2')[1], ['1', '2']);
    expect(parseCsv('a,b\n"dice ""hola""",x')[1][0], 'dice "hola"');
  });

  test('HTML reads as text, without scripts', () {
    final t = htmlToText('<html><head><title>x</title><script>alert(1)</script></head>'
        '<body><h1>Hola</h1><p>Uno &amp; dos</p><ul><li>a</li></ul></body></html>');
    expect(t.contains('alert'), isFalse);
    expect(t.contains('Hola'), isTrue);
    expect(t.contains('Uno & dos'), isTrue);
    expect(t.contains('• a'), isTrue);
  });

  test('text that is not UTF-8 (a CSV from Excel) still reads', () {
    final latin = Uint8List.fromList(latin1.encode('Año,Peña\n1,2'));
    expect(decodeText(latin), 'Año,Peña\n1,2');
    expect(decodeText(Uint8List.fromList(utf8.encode('\uFEFFhola'))), 'hola');
  });

  test('a conversation is working, new for you, or seen', () {
    final now = DateTime.now().millisecondsSinceEpoch / 1000;
    expect(sectionOf({'working': true, 'session_id': 'a'}, {}), 'working');
    final answered = {'session_id': 'b', 'last_role': 'assistant', 'last_at': now};
    expect(sectionOf(answered, {}), 'new');
    expect(sectionOf(answered, {'b': now}), 'seen');
    expect(sectionOf({'session_id': 'c', 'last_role': 'user', 'last_at': now}, {}), 'seen');
  });

  test('the badge counts working ones and answers not opened yet', () {
    final now = DateTime.now().millisecondsSinceEpoch / 1000;
    final w = InboxWatcher(_NoLink());
    w.rows = [
      {'session_id': 'a', 'working': true},
      {'session_id': 'b', 'last_role': 'assistant', 'last_at': now},
      {'session_id': 'c', 'last_role': 'assistant', 'last_at': now},
      {'session_id': 'd', 'last_role': 'user', 'last_at': now},
    ];
    w.seen = {'c': now};
    expect(w.pending, 2);
    expect(w.pendingRows.map((r) => r['session_id']), ['a', 'b']);
  });

  test('a computer that has not updated is said in words', () {
    expect(inboxError('ruta desconocida'), contains('actualiza'));
  });

  test('clock reads like a player', () {
    expect(clock(0), '0:00');
    expect(clock(65000), '1:05');
    expect(clock(3725000), '1:02:05');
  });

  testWidgets('a Markdown file opens rendered, with a download button', (t) async {
    final bytes = Uint8List.fromList(utf8.encode('# Informe\n\n- uno\n- dos'));
    await t.pumpWidget(MaterialApp(
        home: TextualViewer(name: 'informe.md', bytes: bytes, kind: ViewKind.markdown)));
    expect(find.byIcon(Icons.download_outlined), findsOneWidget);
    expect(find.textContaining('Informe'), findsWidgets);
    expect(find.textContaining('# Informe'), findsNothing);   // rendered, not source
  });
}

class _NoLink implements Link {
  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}
