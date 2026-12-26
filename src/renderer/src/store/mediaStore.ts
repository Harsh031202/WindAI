import { create } from 'zustand';
import type { MediaSessionItem } from '@shared/types';

const MISSING_GRACE_MS = 1500;
const PLAYBACK_LOCK_TTL_MS = 900;
const SEEK_LOCK_TTL_MS = 1800;

interface PlaybackLock {
  status: MediaSessionItem['status'];
  expiresAt: number;
}

interface SeekLock {
  targetSec: number;
  setAt: number;
  expiresAt: number;
}

interface MediaStoreState {
  sessions: MediaSessionItem[];
  selectedSessionId: string | null;
  pendingFallbackSession: MediaSessionItem | null;
  activePlayingCount: number;
  slideDirection: number;
  optimisticPlaybackLocks: Record<string, PlaybackLock>;
  optimisticSeekLocks: Record<string, SeekLock>;
  /** What really plays, while the settings show an example in its place. */
  behindExample: Pick<MediaStoreState, 'sessions' | 'selectedSessionId'> | null;
  /** Null brings back what really plays. */
  playExample: (example: MediaSessionItem | null) => void;
  setSessions: (sessions: MediaSessionItem[]) => void;
  selectSession: (sessionId: string) => void;
  stepSession: (delta: -1 | 1) => void;
  cycleNext: () => void;
  applyOptimisticSeek: (sessionId: string, seekSec: number) => void;
  applyOptimisticStatus: (sessionId: string, action: 'toggle' | 'pause' | 'play') => void;
  applyOptimisticJumpToLive: (sessionId: string) => void;
  applyOptimisticToggleLike: (sessionId: string) => void;
}

let missingTimer: ReturnType<typeof setTimeout> | null = null;
let missingSessionId: string | null = null;

function clearMissingTimer(): void {
  if (missingTimer !== null) {
    clearTimeout(missingTimer);
    missingTimer = null;
  }
  missingSessionId = null;
}

function pickInitialSessionId(sessions: MediaSessionItem[]): string | null {
  if (sessions.length === 0) return null;
  const playing = sessions.find((s) => s.status === 'playing');
  return (playing ?? sessions[0]).id;
}

export const useMediaStore = create<MediaStoreState>((set, get) => ({
  sessions: [],
  selectedSessionId: null,
  pendingFallbackSession: null,
  activePlayingCount: 0,
  slideDirection: 1,
  optimisticPlaybackLocks: {},
  optimisticSeekLocks: {},

  behindExample: null,

  playExample: (example) => {
    const { behindExample, sessions, selectedSessionId } = get();
    if (!example && !behindExample) return;
    clearMissingTimer();
    const real = behindExample ?? { sessions, selectedSessionId };
    const shown = example ? [example] : real.sessions;
    set({
      behindExample: example ? real : null,
      sessions: shown,
      selectedSessionId: shown.some((s) => s.id === real.selectedSessionId)
        ? real.selectedSessionId
        : pickInitialSessionId(shown),
      pendingFallbackSession: null,
      activePlayingCount: shown.filter((s) => s.status === 'playing').length,
    });
  },

  setSessions: (incomingSessions) => {
    const { behindExample } = get();
    if (behindExample) {
      set({ behindExample: { ...behindExample, sessions: incomingSessions } });
      return;
    }
    const now = Date.now();
    const {
      selectedSessionId: currentId,
      sessions: prevSessions,
      pendingFallbackSession: prevPending,
      optimisticPlaybackLocks: prevLocks,
      optimisticSeekLocks: prevSeekLocks,
    } = get();

    // Honor short optimistic playback & seek locks so stale Chrome/GSMTC echoes cannot snap back UI.
    const nextLocks: Record<string, PlaybackLock> = {};
    const nextSeekLocks: Record<string, SeekLock> = {};
    const sessions = incomingSessions.map((session) => {
      let next = session;
      const lock = prevLocks[session.id];
      if (lock && now < lock.expiresAt) {
        if (session.status !== lock.status) {
          nextLocks[session.id] = lock;
          next = { ...next, status: lock.status };
        }
      }
      const seekLock = prevSeekLocks[session.id];
      if (seekLock && now < seekLock.expiresAt) {
        if (Math.abs(session.positionSec - seekLock.targetSec) <= 2.5) {
          // Backend confirmed post-seek position — release lock immediately.
        } else {
          nextSeekLocks[session.id] = seekLock;
          next = {
            ...next,
            positionSec: seekLock.targetSec,
            lastUpdatedMs: seekLock.setAt,
          };
        }
      }
      return next;
    });

    const activePlayingCount = sessions.filter((s) => s.status === 'playing').length;

    // Case 1: Initial startup (no session selected yet)
    if (currentId === null) {
      clearMissingTimer();
      set({
        sessions,
        activePlayingCount,
        optimisticPlaybackLocks: nextLocks,
        optimisticSeekLocks: nextSeekLocks,
        selectedSessionId: pickInitialSessionId(sessions),
        pendingFallbackSession: null,
      });
      return;
    }

    // Case 2: Currently selected session still exists (playing OR paused) — stay locked!
    if (sessions.some((s) => s.id === currentId)) {
      clearMissingTimer();
      set({
        sessions,
        activePlayingCount,
        optimisticPlaybackLocks: nextLocks,
        optimisticSeekLocks: nextSeekLocks,
        pendingFallbackSession: null,
      });
      return;
    }

    // Case 3: Selected session disappeared — wait 1500ms before falling back in case of refresh/blip
    const cachedSnapshot = prevSessions.find((s) => s.id === currentId) ?? prevPending ?? null;
    if (missingSessionId !== currentId) {
      clearMissingTimer();
      missingSessionId = currentId;
      missingTimer = setTimeout(() => {
        const latest = get();
        const timedOutId = missingSessionId;
        missingTimer = null;
        missingSessionId = null;
        if (latest.selectedSessionId !== timedOutId) return;
        if (latest.sessions.some((s) => s.id === timedOutId)) return;
        set({
          selectedSessionId: pickInitialSessionId(latest.sessions),
          pendingFallbackSession: null,
        });
      }, MISSING_GRACE_MS);
    }

    set({
      sessions,
      activePlayingCount,
      optimisticPlaybackLocks: nextLocks,
      optimisticSeekLocks: nextSeekLocks,
      pendingFallbackSession: cachedSnapshot,
    });
  },

  selectSession: (sessionId) => {
    const { sessions, selectedSessionId } = get();
    clearMissingTimer();
    if (sessionId === selectedSessionId) {
      set({ pendingFallbackSession: null });
      return;
    }
    const currentIndex = sessions.findIndex((s) => s.id === selectedSessionId);
    const nextIndex = sessions.findIndex((s) => s.id === sessionId);
    if (nextIndex === -1) return;
    const direction = currentIndex === -1 || nextIndex >= currentIndex ? 1 : -1;
    set({
      selectedSessionId: sessionId,
      pendingFallbackSession: null,
      slideDirection: direction,
    });
  },

  stepSession: (delta) => {
    const { sessions, selectedSessionId } = get();
    if (sessions.length <= 1) return;
    clearMissingTimer();
    const currentIndex = Math.max(
      0,
      sessions.findIndex((s) => s.id === selectedSessionId),
    );
    const nextIndex = Math.min(sessions.length - 1, Math.max(0, currentIndex + delta));
    if (nextIndex === currentIndex) return;
    set({
      selectedSessionId: sessions[nextIndex].id,
      pendingFallbackSession: null,
      slideDirection: delta,
    });
  },

  cycleNext: () => {
    const { sessions, selectedSessionId } = get();
    if (sessions.length <= 1) return;
    clearMissingTimer();
    const currentIndex = Math.max(
      0,
      sessions.findIndex((s) => s.id === selectedSessionId),
    );
    const nextIndex = (currentIndex + 1) % sessions.length;
    set({
      selectedSessionId: sessions[nextIndex].id,
      pendingFallbackSession: null,
      slideDirection: 1,
    });
  },

  applyOptimisticSeek: (sessionId, seekSec) => {
    const now = Date.now();
    const clamped = Math.max(0, seekSec);
    set((state) => ({
      optimisticSeekLocks: {
        ...state.optimisticSeekLocks,
        [sessionId]: {
          targetSec: clamped,
          setAt: now,
          expiresAt: now + SEEK_LOCK_TTL_MS,
        },
      },
      sessions: state.sessions.map((s) =>
        s.id === sessionId
          ? {
              ...s,
              positionSec: clamped,
              isAtLiveEdge: s.isLive
                ? Math.max(s.liveEdgeSec ?? s.durationSec, 0) - clamped <= 15
                : s.isAtLiveEdge,
              lastUpdatedMs: now,
            }
          : s,
      ),
    }));
  },

  applyOptimisticJumpToLive: (sessionId) => {
    const now = Date.now();
    set((state) => ({
      sessions: state.sessions.map((s) => {
        if (s.id !== sessionId) return s;
        const edge = Math.max(s.liveEdgeSec ?? 0, s.durationSec, s.positionSec);
        return {
          ...s,
          status: 'playing',
          positionSec: edge,
          durationSec: edge,
          liveEdgeSec: edge,
          isAtLiveEdge: true,
          lastUpdatedMs: now,
        };
      }),
    }));
  },

  applyOptimisticToggleLike: (sessionId) => {
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === sessionId ? { ...s, isLiked: !s.isLiked } : s,
      ),
    }));
  },

  applyOptimisticStatus: (sessionId, action) => {
    const now = Date.now();
    set((state) => {
      const nextLocks = { ...state.optimisticPlaybackLocks };
      const nextSessions = state.sessions.map((s) => {
        if (s.id !== sessionId) return s;
        const wasPlaying = s.status === 'playing';
        const nextStatus: MediaSessionItem['status'] =
          action === 'pause'
            ? 'paused'
            : action === 'play'
              ? 'playing'
              : wasPlaying
                ? 'paused'
                : 'playing';

        nextLocks[sessionId] = {
          status: nextStatus,
          expiresAt: now + PLAYBACK_LOCK_TTL_MS,
        };

        let nextPos = s.positionSec;
        if (wasPlaying && nextStatus === 'paused' && s.lastUpdatedMs > 0) {
          const elapsed = Math.max(0, (now - s.lastUpdatedMs) / 1000);
          nextPos = s.durationSec > 0 ? Math.min(s.durationSec, s.positionSec + elapsed) : s.positionSec + elapsed;
        }

        return {
          ...s,
          status: nextStatus,
          positionSec: nextPos,
          lastUpdatedMs: now,
        };
      });
      return {
        sessions: nextSessions,
        optimisticPlaybackLocks: nextLocks,
        activePlayingCount: nextSessions.filter((s) => s.status === 'playing').length,
      };
    });
  },
}));
