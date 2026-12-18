// Telegram support: the computer's one-time link when it is a good one, the bot otherwise.

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:olivaw/strings.dart';
import 'package:olivaw/support.dart';

void main() {
  test('a good one-time link from the computer is used', () {
    const l = 'https://t.me/olivaw_support_bot?start=AbC_123-xyz';
    expect(supportLinkFrom({'ok': true, 'link': l}), l);
  });

  test('anything else falls back to the bot', () {
    expect(supportLinkFrom(null), supportBot);
    expect(supportLinkFrom({'ok': false, 'detail': 'Primero conecta…'}), supportBot);
    expect(supportLinkFrom({'ok': true, 'link': 'intent://evil'}), supportBot);
    expect(supportLinkFrom({'ok': true, 'link': 'https://evil.example/?start=x'}), supportBot);
    expect(supportLinkFrom({'ok': true, 'link': 'https://t.me/x?start=a b'}), supportBot);
  });

  test('the bot link is the support bot', () {
    expect(supportBot, 'https://t.me/olivaw_support_bot');
  });

  test('the button reads in every language', () {
    for (final l in Lang.values) {
      setLanguage(l);
      expect(tr('Soporte por Telegram'), isNotEmpty);
    }
    setLanguage(Lang.en);
    expect(tr('Soporte por Telegram'), 'Support on Telegram');
    setLanguage(Lang.es);
  });

  testWidgets('the button is there, with its name', (t) async {
    await t.pumpWidget(const MaterialApp(
        home: Scaffold(body: Center(child: SupportButton()))));
    expect(find.byIcon(Icons.support_agent), findsOneWidget);
    expect(find.byTooltip('Soporte por Telegram'), findsOneWidget);
  });
}
