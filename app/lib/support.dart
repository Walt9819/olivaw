// Help from a person at Olivaw HQ, on Telegram, one tap from anywhere in the app.
//
// Same as the desktop console's "Soporte por Telegram": when the computer is connected to
// Olivaw HQ it hands out a one-time link that also connects the chat with that Olivaw, so
// support can look at it. Otherwise - not linked yet, not connected to HQ, computer out of
// reach - the plain bot, which passes the message on to a person all the same.

import 'package:flutter/material.dart';

import 'link.dart';
import 'native.dart';
import 'strings.dart';

const String supportBot = 'https://t.me/olivaw_support_bot';

final RegExp _oneTime = RegExp(r'^https://t\.me/[A-Za-z0-9_]+\?start=[A-Za-z0-9_-]+$');

/// The link to open: the computer's one-time link when it gave a good one, else the bot.
String supportLinkFrom(Map<String, dynamic>? answer) {
  final l = (answer?['link'] ?? '').toString();
  return answer?['ok'] == true && _oneTime.hasMatch(l) ? l : supportBot;
}

Future<void> openSupport(BuildContext context, Link? link) async {
  final say = ScaffoldMessenger.maybeOf(context);
  say?.showSnackBar(SnackBar(
      content: Text(tr('Abriendo el chat de soporte…')),
      duration: const Duration(seconds: 2)));
  Map<String, dynamic>? answer;
  if (link != null) {
    try {
      answer = await link.call('POST', '/api/support/telegram',
          wait: const Duration(seconds: 8));
    } catch (_) {
      answer = null; // out of reach: the plain bot still gets them to a person
    }
  }
  try {
    await Native.openUrl(supportLinkFrom(answer));
  } on NativeError catch (e) {
    say?.showSnackBar(SnackBar(content: Text(e.message)));
  }
}

/// The app-bar button.
class SupportButton extends StatelessWidget {
  const SupportButton({super.key, this.link});
  final Link? link;

  @override
  Widget build(BuildContext context) => IconButton(
        icon: const Icon(Icons.support_agent),
        tooltip: tr('Soporte por Telegram'),
        onPressed: () => openSupport(context, link),
      );
}
