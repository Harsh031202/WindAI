import assert from 'node:assert/strict';
import test from 'node:test';
import { hasChanges, rebase } from './draft.ts';

const saved = { name: 'Sam', only: true, look: { glass: true, fps: '30' } };

test('changing something back leaves nothing to save', () => {
  assert.equal(hasChanges({ ...saved, only: false }, saved), true);
  assert.equal(hasChanges({ ...saved, look: { ...saved.look, fps: '15' } }, saved), true);
  assert.equal(hasChanges({ ...saved, look: { fps: '30', glass: true } }, saved), false);
});

test('a change made elsewhere, like the tray menu, joins the unsaved edits', () => {
  const draft = { ...saved, name: 'Alex' };
  const next = { ...saved, only: false };
  assert.deepEqual(rebase(draft, saved, next), { ...next, name: 'Alex' });
});
