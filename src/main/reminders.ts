import { powerMonitor } from 'electron';
import type { AlertPayload, TodoItem } from '@shared/types';
import type { TodoStore } from './store';

const MAX_TIMEOUT_MS = 2_147_483_647;

export class ReminderScheduler {
  private timer: NodeJS.Timeout | null = null;
  private readonly store: TodoStore;
  private readonly onTriggered: (alert: AlertPayload, todos: TodoItem[]) => void;

  constructor(store: TodoStore, onTriggered: (alert: AlertPayload, todos: TodoItem[]) => void) {
    this.store = store;
    this.onTriggered = onTriggered;
    powerMonitor.on('resume', this.handlePowerResume);
  }

  private handlePowerResume = (): void => {
    this.evaluateAndSchedule();
  };

  evaluateAndSchedule(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    const now = Date.now();
    const { triggered, all } = this.store.markDueRemindersTriggered(now);

    for (const todo of triggered) {
      this.onTriggered(
        {
          kind: 'reminder',
          id: `rem:${todo.id}:${now}`,
          todoId: todo.id,
          title: todo.title,
          subtitle: 'Reminder due now',
          timestamp: now,
        },
        all,
      );
    }

    const nextDue = all
      .filter((t) => !t.completed && t.remindAt !== null && !t.reminded)
      .sort((a, b) => (a.remindAt ?? 0) - (b.remindAt ?? 0))[0];

    if (!nextDue || nextDue.remindAt === null) return;

    const delay = Math.min(Math.max(100, nextDue.remindAt - Date.now()), MAX_TIMEOUT_MS);
    this.timer = setTimeout(() => {
      this.evaluateAndSchedule();
    }, delay);
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    powerMonitor.off('resume', this.handlePowerResume);
  }
}
