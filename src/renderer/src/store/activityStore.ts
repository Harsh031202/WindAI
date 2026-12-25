import { create } from 'zustand';
import type { BuildSession, MediaSessionItem } from '@shared/types';

/** Only something this new opens its own tab. After that, a click means the control center. */
const FRESH_MS = 15_000;

export interface ActivityRecord {
  tab: 'inbox' | 'media' | 'build' | 'tasks' | 'clipboard';
  mediaSessionId?: string;
  timestamp: number;
}

export interface ResolveExpandContext {
  build: BuildSession | null;
  sessions: MediaSessionItem[];
  notificationCount: number;
  downloadCount: number;
}

export interface ResolvedExpandTarget {
  tab: 'control' | 'todos' | 'inbox' | 'media' | 'build' | 'clipboard';
  mediaSessionId?: string;
}

interface ActivityStoreState {
  recentActivities: ActivityRecord[];
  lastActivity: ActivityRecord | null;
  hasPlayedStartupGreeting: boolean;
  recordActivity: (input: {
    tab: ActivityRecord['tab'];
    mediaSessionId?: string;
    timestamp?: number;
  }) => void;
  resolveExpandTarget: (ctx: ResolveExpandContext, now?: number) => ResolvedExpandTarget;
  markStartupGreetingPlayed: () => void;
}

export const useActivityStore = create<ActivityStoreState>((set, get) => ({
  recentActivities: [],
  lastActivity: null,
  hasPlayedStartupGreeting: false,

  recordActivity: (input) => {
    set((state) => {
      const prevMax = state.recentActivities.reduce(
        (max, record) => (record.timestamp > max ? record.timestamp : max),
        0,
      );
      const timestamp =
        typeof input.timestamp === 'number' && Number.isFinite(input.timestamp)
          ? input.timestamp
          : Math.max(Date.now(), prevMax + 1);

      const nextRecord: ActivityRecord = {
        tab: input.tab,
        ...(input.tab === 'media' && input.mediaSessionId
          ? { mediaSessionId: input.mediaSessionId }
          : {}),
        timestamp,
      };

      const nextList = [
        nextRecord,
        ...state.recentActivities.filter((record) => record.tab !== input.tab),
      ].sort((a, b) => b.timestamp - a.timestamp);

      return {
        recentActivities: nextList,
        lastActivity: nextList[0] ?? null,
      };
    });
  },

  resolveExpandTarget: (ctx, now = Date.now()) => {
    const fresh = get()
      .recentActivities.filter((record) => now - record.timestamp <= FRESH_MS)
      .sort((a, b) => b.timestamp - a.timestamp);

    for (const record of fresh) {
      if (record.tab === 'build') {
        if (ctx.build && ctx.build.active && ctx.build.state !== 'idle') {
          return { tab: 'build' };
        }
        continue;
      }

      if (record.tab === 'media') {
        if (
          record.mediaSessionId &&
          ctx.sessions.some((session) => session.id === record.mediaSessionId)
        ) {
          return { tab: 'media', mediaSessionId: record.mediaSessionId };
        }
        const fallbackPlaying = ctx.sessions.find((session) => session.status === 'playing');
        if (fallbackPlaying) {
          return { tab: 'media', mediaSessionId: fallbackPlaying.id };
        }
        continue;
      }

      if (record.tab === 'inbox') {
        if (ctx.notificationCount > 0 || ctx.downloadCount > 0) {
          return { tab: 'inbox' };
        }
        continue;
      }

      if (record.tab === 'tasks') {
        return { tab: 'todos' };
      }

      if (record.tab === 'clipboard') {
        return { tab: 'clipboard' };
      }
    }

    return { tab: 'control' };
  },

  markStartupGreetingPlayed: () => {
    if (get().hasPlayedStartupGreeting) return;
    set({ hasPlayedStartupGreeting: true });
  },
}));
