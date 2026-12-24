import type { IslandAPI } from '@shared/types';

declare global {
  interface Window {
    islandAPI: IslandAPI;
  }
}

export {};
