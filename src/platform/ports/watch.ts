export type WatchCommandEvent = { requestId: string; nodeId: string; path: string; data: string };

/**
 * The watch is a UI mirror. This port carries no keys and never opens a
 * transport; it only publishes metadata/events and returns validated commands.
 */
export interface WatchPort {
  supported(): boolean;
  /** Whether a reachable watch is currently connected. */
  available(): Promise<boolean>;
  publish(snapshot: string): Promise<void>;
  send(event: string): Promise<void>;
  wipe(payload: string): Promise<void>;
  /** Delete every /outlink DataItem so an offline watch clears on reconnect. */
  clear(): Promise<void>;
  respond(requestId: string, body: string): Promise<void>;
  onCommand(listener: (event: WatchCommandEvent) => void): () => void;
  onAvailability(listener: (available: boolean) => void): () => void;
}
