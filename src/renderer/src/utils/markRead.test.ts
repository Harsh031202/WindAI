import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = readFileSync('chrome-island-bridge/background.js', 'utf8');
const code = /async function markWhatsAppReadInPage[\s\S]*?\r?\n}\r?\n/.exec(source)![0];

type Chat = { formattedTitle: string; unreadCount: number };

/** Like WhatsApp in a tab nobody looks at: a read that waits for the user never happens. */
async function markRead(senderName: string, chats: Chat[], modules = true) {
  const page = {
    require: (name: string) => {
      if (!modules) throw new Error('unknown module');
      if (name === 'WAWebCollections') return { Chat: { getModelsArray: () => chats } };
      return {
        sendSeen: async ({ chat, afterAvailable = true }: { chat: Chat; afterAvailable?: boolean }) => {
          if (!afterAvailable) chat.unreadCount = 0;
        },
      };
    },
  };
  const run = new Function('window', `${code}; return markWhatsAppReadInPage;`)(page);
  const result = await run(senderName);
  return { ...result, unread: chats.filter((c) => c.unreadCount !== 0).map((c) => c.formattedTitle) };
}

const unread = (...titles: string[]) => titles.map((formattedTitle) => ({ formattedTitle, unreadCount: 2 }));

test('only the chat of the message is marked as read', async () => {
  assert.deepEqual((await markRead('Asha (2 messages)', unread('\u200EAsha', 'Ben'))).unread, ['Ben']);
  assert.deepEqual((await markRead('Asha @ Family', unread('Asha', 'Family'))).unread, ['Asha']);
  assert.deepEqual((await markRead('Family: Ben', unread('Ben', 'Family'))).unread, ['Ben']);
  assert.equal((await markRead('Asha', [{ formattedTitle: 'Asha', unreadCount: 0 }])).reason, 'already-read');
});

test('nothing is marked when the chat is unclear, and the reason is told', async () => {
  const twins = await markRead('Asha', unread('Asha', 'Asha'));
  assert.deepEqual([twins.ok, twins.reason, twins.unread.length], [false, 'two-chats-with-this-name', 2]);
  assert.equal((await markRead('Asha @ Family', unread('Asha'))).reason, 'chat-not-found');
  assert.equal((await markRead('Asha', unread('Asha'), false)).reason, 'page-error unknown module');
});
