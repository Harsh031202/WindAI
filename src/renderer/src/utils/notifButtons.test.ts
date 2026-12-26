import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notifButtons, siteOf } from './notifButtons.ts';

const chat = (platform: 'whatsapp' | 'telegram') => ({
  canReply: true,
  replyMeta: { platform, senderName: 'Asha', origin: 'https://example.com' },
});

test('chats get Reply and Mark as read, Telegram only Reply', () => {
  const whatsapp = notifButtons(chat('whatsapp'), true);
  assert.ok(whatsapp.reply && whatsapp.markRead);
  const noReplies = notifButtons(chat('whatsapp'), false);
  assert.ok(!noReplies.reply && noReplies.markRead);
  const telegram = notifButtons(chat('telegram'), true);
  assert.ok(telegram.reply && !telegram.markRead);
  assert.equal(notifButtons(chat('telegram'), false).any, false);
});

test('emails get what was found in them', () => {
  const mail = notifButtons({ mailCode: 'HT34Y2', mailLink: 'https://www.github.com/verify?x=1' }, true);
  assert.deepEqual([mail.code, mail.site, mail.any], ['HT34Y2', 'github.com', true]);
  assert.equal(notifButtons({}, true).any, false);
});

test('a long address never hides the site it belongs to', () => {
  const site = siteOf('https://github.com.account.security.check.evil.example/login', 16);
  assert.equal(site?.length, 16);
  assert.ok(site?.startsWith('…') && site.endsWith('evil.example'));
  assert.equal(siteOf('nonsense', 16), null);
});
