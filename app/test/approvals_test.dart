// What the agent asked permission for: which ones are waiting, which are new, and the
// words of the notification.

import 'package:flutter_test/flutter_test.dart';
import 'package:olivaw/approvals.dart';
import 'package:olivaw/strings.dart';

void main() {
  final res = {
    'ok': true,
    'pending': [
      {'id': '2026-12-17-informe', 'title': 'Un informe de ventas cada lunes', 'state': 'pendiente'},
      {'id': '2026-12-16-nota', 'title': 'Una nota de clientes', 'state': 'pendiente'},
      {'id': 'x', 'title': 'Ya contestada', 'state': 'aceptada'},
    ],
  };

  test('only what is still waiting counts', () {
    final p = pendingIn(res);
    expect(p.length, 2);
    expect(pendingIn(null), isEmpty);
    expect(pendingIn({'ok': false}), isEmpty);
  });

  test('a proposal is new once', () {
    final p = pendingIn(res);
    expect(newOnes(p, {}).length, 2);
    expect(newOnes(p, {'2026-12-17-informe'}).single['id'], '2026-12-16-nota');
    expect(newOnes(p, {'2026-12-17-informe', '2026-12-16-nota'}), isEmpty);
  });

  test('the notification says what it is', () {
    setLanguage(Lang.es);
    final p = pendingIn(res);
    expect(notice([p.first]), 'Tu agente propone: Un informe de ventas cada lunes');
    expect(notice(p), contains('(2)'));
    setLanguage(Lang.en);
    expect(notice([p.first]), startsWith('Your agent proposes'));
    setLanguage(Lang.es);
  });
}
