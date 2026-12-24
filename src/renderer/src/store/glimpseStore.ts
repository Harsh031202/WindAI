import { create } from 'zustand';
import type { AlertPayload, GlimpseEvent } from '@shared/types';

export type QueuedPostGreeting =
  | { kind: 'glimpse'; event: GlimpseEvent }
  | { kind: 'alert'; alert: AlertPayload };

interface GlimpseStoreState {
  activeGlimpse: GlimpseEvent | null;
  queuedPostGreetingEvent: QueuedPostGreeting | null;
  showGlimpse: (event: GlimpseEvent) => void;
  clearGlimpse: () => void;
  queuePostGreetingEvent: (item: QueuedPostGreeting) => void;
  consumePostGreetingEvent: () => QueuedPostGreeting | null;
}

export const useGlimpseStore = create<GlimpseStoreState>((set, get) => ({
  activeGlimpse: null,
  queuedPostGreetingEvent: null,
  showGlimpse: (event) => set({ activeGlimpse: event }),
  clearGlimpse: () => set({ activeGlimpse: null }),
  queuePostGreetingEvent: (item) => set({ queuedPostGreetingEvent: item }),
  consumePostGreetingEvent: () => {
    const queued = get().queuedPostGreetingEvent;
    if (queued) {
      set({ queuedPostGreetingEvent: null });
    }
    return queued;
  },
}));
