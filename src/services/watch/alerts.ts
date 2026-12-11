import { watchEvents } from './events';
import { previewForWatch, sanitizeWatchText, truncateGrapheme } from './redact';
import type { WatchConversation } from './types';

const SENDER_LIMIT = 64;

/**
 * Mirror the phone's alert decision after its existing gating. This module is
 * intentionally sink-based so alert services do not import the bridge.
 */
export const watchAlerts = {
  /** True while the bridge will post its own watch notification for this alert. */
  mirroring() { return watchEvents.active(); },
  received(conversation: WatchConversation, messageId: string, sender: string, content: string, timestamp: number, kind: 'public' | 'private') {
    const text = previewForWatch(content);
    if (!text) return;
    const label = truncateGrapheme(sanitizeWatchText(sender).trim(), SENDER_LIMIT);
    watchEvents.emit({ type: 'alert', conversation, messageId, sender: label, text, timestamp, kind });
  },
};
