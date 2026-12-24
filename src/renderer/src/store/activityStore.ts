import { create } from 'zustand';
import type { BuildSession, MediaSessionItem } from '@shared/types';

export interface ActivityRecord {
  tab: 'inbox' | 'media' | 'build' | 'tasks';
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
  tab: 'todos' | 'inbox' | 'media' | 'build';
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
  resolveExpandTarget: (ctx: ResolveExpandContext) => ResolvedExpandTarget;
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

  resolveExpandTarget: (ctx) => {
    const { recentActivities } = get();
    if (recentActivities.length === 0) {
      return { tab: 'inbox' };
    }

    const sorted = [...recentActivities].sort((a, b) => b.timestamp - a.timestamp);

    for (const record of sorted) {
      if (record.tab === 'build') {
        if (ctx.build && ctx.build.active && ctx.build.state === 'running') {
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
    }

    return { tab: 'inbox' };
  },

  markStartupGreetingPlayed: () => {
    if (get().hasPlayedStartupGreeting) return;
    set({ hasPlayedStartupGreeting: true });
  },
}));
