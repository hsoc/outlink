import type { WatchEvent } from './types';

type Sink = (event: WatchEvent) => void;
let sink: Sink | undefined;

/** Arrival hooks publish here without importing the bridge (avoids service cycles). */
export const watchEvents = {
  setSink(next: Sink | undefined) { sink = next; },
  emit(event: WatchEvent) { sink?.(event); },
  /** Whether a watch bridge is currently mirroring phone alerts. */
  active() { return sink !== undefined; },
};
