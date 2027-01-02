import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const background = readFileSync('chrome-island-bridge/background.js', 'utf8');
const media = readFileSync('chrome-island-bridge/media-content.js', 'utf8');

/** A function out of an extension file, which has no exports. */
function take(source: string, name: string, before = ''): (...args: any[]) => any {
  const code = new RegExp(`( *)function ${name}\\([\\s\\S]*?\\r?\\n\\1}\\r?\\n`).exec(source)![0];
  return new Function(`${before}; ${code}; return ${name};`)();
}

test('an email counts as read once it is gone from the unread ones for good', () => {
  const readSince = take(background, 'gmailReadSince', 'const GMAIL_ATOM_FULL = 20');
  const now = 1_000_000_000;
  const mail = (id: string, at = now) => ({ link: `https://mail.google.com/?message_id=${id}`, issuedAt: at });
  let { unread, read } = readSince({}, [mail('a1'), mail('b2')], now);
  for (const gone of [1, 2]) {
    ({ unread, read } = readSince(unread, [mail('b2')], now));
    assert.deepEqual([read, unread.a1.gone], [[], gone]);
  }
  // Back again: the list only lagged behind, so the counting starts over.
  ({ unread, read } = readSince(unread, [mail('a1'), mail('b2')], now));
  for (let i = 0; i < 3; i += 1) ({ unread, read } = readSince(unread, [mail('b2')], now));
  assert.deepEqual([read, Object.keys(unread)], [['a1'], ['b2']]);

  // Twenty newer ones push it out of the list; that does not make it read.
  const newer = Array.from({ length: 20 }, (_, i) => mail(`c${i}`, now + 1 + i));
  for (let i = 0; i < 5; i += 1) ({ unread, read } = readSince(unread, newer, now));
  assert.ok(read.length === 0 && 'b2' in unread);
});

test('a reel is recognised with and without the name in its address', () => {
  const kind = take(media, 'getInstagramRouteKind', 'const isInstagramHost = () => true');
  const blocked = take(background, 'isBlockedInstagramUrl');
  const pages: Record<string, string> = {
    '/reels/': 'reel',
    '/reels/Dh1/': 'reel',
    '/reel/Dh1/': 'reel',
    '/sam.draws/reel/Dh1/': 'reel',
    '/p/Dh1/': 'dedicated',
    '/sam.draws/p/Dh1/': 'dedicated',
    '/stories/sam/1/': 'dedicated',
    '/': 'blocked_feed',
    '/sam.draws/': 'blocked_feed',
    '/sam.draws/reels/': 'blocked_feed',
    '/direct/t/1/': 'blocked_feed',
  };
  for (const [path, expected] of Object.entries(pages)) {
    assert.equal(kind(path), expected, path);
    assert.equal(blocked(`https://www.instagram.com${path}`), expected === 'blocked_feed', path);
  }
});
