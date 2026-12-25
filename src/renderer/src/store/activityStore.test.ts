import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useActivityStore } from './activityStore.ts';

const nothing = { build: null, sessions: [], notificationCount: 0, downloadCount: 0 };

test('a click opens what just happened, and the control center once that is old news', () => {
  const { recordActivity, resolveExpandTarget } = useActivityStore.getState();
  assert.deepEqual(resolveExpandTarget(nothing, 0), { tab: 'control' });

  recordActivity({ tab: 'inbox', timestamp: 1_000 });
  const mail = { ...nothing, notificationCount: 1 };
  assert.deepEqual(resolveExpandTarget(mail, 16_000), { tab: 'inbox' });
  assert.deepEqual(resolveExpandTarget(mail, 16_001), { tab: 'control' });
  // Already dismissed: there is nothing left to show in the inbox.
  assert.deepEqual(resolveExpandTarget(nothing, 2_000), { tab: 'control' });

  recordActivity({ tab: 'tasks', timestamp: 5_000 });
  assert.deepEqual(resolveExpandTarget(mail, 6_000), { tab: 'todos' });
});
