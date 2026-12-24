import { app } from 'electron';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { TodoItem } from '@shared/types';

export class TodoStore {
  private readonly filePath: string;
  private todos: TodoItem[] = [];

  constructor() {
    const userDataDir = app.getPath('userData');
    mkdirSync(userDataDir, { recursive: true });
    this.filePath = path.join(userDataDir, 'todos.json');
    this.todos = this.load();
  }

  private load(): TodoItem[] {
    try {
      const raw = readFileSync(this.filePath, 'utf-8');
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(isValidTodo);
    } catch {
      return [];
    }
  }

  private save(): void {
    const dir = path.dirname(this.filePath);
    mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(this.todos, null, 2), 'utf-8');
    renameSync(tmpPath, this.filePath);
  }

  getAll(): TodoItem[] {
    return [...this.todos];
  }

  add(title: string, remindAt: number | null): TodoItem[] {
    const trimmed = title.trim();
    if (!trimmed) return this.getAll();

    const item: TodoItem = {
      id: crypto.randomUUID(),
      title: trimmed.slice(0, 240),
      completed: false,
      createdAt: Date.now(),
      completedAt: null,
      remindAt: typeof remindAt === 'number' && Number.isFinite(remindAt) ? remindAt : null,
      reminded: false,
    };

    this.todos = [...this.todos, item];
    this.save();
    return this.getAll();
  }

  update(id: string, patch: { title?: string; remindAt?: number | null }): TodoItem[] {
    const now = Date.now();
    let changed = false;

    this.todos = this.todos.map((item) => {
      if (item.id !== id) return item;

      let nextTitle = item.title;
      if (typeof patch.title === 'string') {
        const trimmed = patch.title.trim();
        if (trimmed.length > 0) {
          nextTitle = trimmed.slice(0, 240);
        }
      }

      let nextRemindAt = item.remindAt;
      let nextReminded = item.reminded;
      if (patch.remindAt !== undefined) {
        nextRemindAt =
          typeof patch.remindAt === 'number' && Number.isFinite(patch.remindAt)
            ? patch.remindAt
            : null;
        if (nextRemindAt === null) {
          nextReminded = false;
        } else {
          nextReminded = item.completed ? true : nextRemindAt <= now;
        }
      }

      if (
        nextTitle !== item.title ||
        nextRemindAt !== item.remindAt ||
        nextReminded !== item.reminded
      ) {
        changed = true;
        return {
          ...item,
          title: nextTitle,
          remindAt: nextRemindAt,
          reminded: nextReminded,
        };
      }
      return item;
    });

    if (changed) this.save();
    return this.getAll();
  }

  toggle(id: string): TodoItem[] {
    const now = Date.now();
    this.todos = this.todos.map((item) => {
      if (item.id !== id) return item;
      const completed = !item.completed;
      return {
        ...item,
        completed,
        completedAt: completed ? now : null,
        reminded: completed ? true : item.remindAt !== null && item.remindAt <= now ? true : false,
      };
    });
    this.save();
    return this.getAll();
  }

  complete(id: string): TodoItem[] {
    const now = Date.now();
    let changed = false;
    this.todos = this.todos.map((item) => {
      if (item.id !== id || item.completed) return item;
      changed = true;
      return {
        ...item,
        completed: true,
        completedAt: now,
        reminded: true,
      };
    });
    if (changed) this.save();
    return this.getAll();
  }

  snooze(id: string, minutes = 5): TodoItem[] {
    const safeMinutes = Number.isFinite(minutes) && minutes > 0 ? Math.min(minutes, 1440) : 5;
    const nextRemindAt = Date.now() + safeMinutes * 60_000;
    let changed = false;
    this.todos = this.todos.map((item) => {
      if (item.id !== id) return item;
      changed = true;
      return {
        ...item,
        completed: false,
        completedAt: null,
        remindAt: nextRemindAt,
        reminded: false,
      };
    });
    if (changed) this.save();
    return this.getAll();
  }

  delete(id: string): TodoItem[] {
    const next = this.todos.filter((item) => item.id !== id);
    if (next.length !== this.todos.length) {
      this.todos = next;
      this.save();
    }
    return this.getAll();
  }

  clearCompleted(): TodoItem[] {
    const next = this.todos.filter((item) => !item.completed);
    if (next.length !== this.todos.length) {
      this.todos = next;
      this.save();
    }
    return this.getAll();
  }

  sortByTime(): TodoItem[] {
    this.todos = [...this.todos].sort(sortTodosByTime);
    this.save();
    return this.getAll();
  }

  markDueRemindersTriggered(now: number): { triggered: TodoItem[]; all: TodoItem[] } {
    const triggered: TodoItem[] = [];
    this.todos = this.todos.map((item) => {
      if (!item.completed && item.remindAt !== null && !item.reminded && item.remindAt <= now) {
        const updated = { ...item, reminded: true };
        triggered.push(updated);
        return updated;
      }
      return item;
    });
    if (triggered.length > 0) {
      this.save();
    }
    return { triggered, all: this.getAll() };
  }
}

function isValidTodo(value: unknown): value is TodoItem {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    typeof v.title === 'string' &&
    typeof v.completed === 'boolean' &&
    typeof v.createdAt === 'number' &&
    (v.completedAt === null || typeof v.completedAt === 'number') &&
    (v.remindAt === null || typeof v.remindAt === 'number') &&
    typeof v.reminded === 'boolean'
  );
}

function sortTodosByTime(a: TodoItem, b: TodoItem): number {
  if (a.remindAt !== null && b.remindAt !== null) {
    return a.remindAt - b.remindAt;
  }
  if (a.remindAt !== null) return -1;
  if (b.remindAt !== null) return 1;
  return a.createdAt - b.createdAt;
}
