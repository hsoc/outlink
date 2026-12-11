/** Wire limits shared by the phone and watch protocol fixtures. */
export const WATCH_MAX_CONVERSATIONS = 64;
export const WATCH_MAX_THREAD_MESSAGES = 50;
export const WATCH_MAX_THREAD_BYTES = 64 * 1024;
export const WATCH_MAX_SNAPSHOT_BYTES = 32 * 1024;
export const WATCH_MAX_REPLY_BYTES = 255;
export const WATCH_MAX_COMMAND_BYTES = 8 * 1024;
export const WATCH_MAX_COMMANDS_PER_MINUTE = 20;
export const WATCH_MAX_COMMANDS_IN_FLIGHT = 8;
export const WATCH_DEDUPE_MS = 10 * 60 * 1000;

export function buildThreadLimit(): number {
  return WATCH_MAX_THREAD_BYTES;
}
