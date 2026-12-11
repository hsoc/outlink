import { clearRenameNotices } from '@/services/history/rename-notices';
import { liveVoice } from './live-voice';
import { meshAttachments } from './mesh-attachments';
import { nearbyAlerts } from '@/services/mentions/nearby-alerts';
import { conversationActivity } from '@/services/mentions/conversation-activity';
import { cashuTransfers } from '@/services/cashu/transfers';
import { blockedUsers } from '@/services/moderation/blocked-users';
import { resetNickname } from '@/services/preferences/nickname';
import { privateMessageAlerts } from '@/services/mentions/private-messages';
import { mentionService } from '@/services/mentions/mentions';
import { watchBridge } from '@/services/watch/bridge';
import { invalidateSessionIntent } from '@/services/history/lifecycle';
import { bitchatService, bitchatSessionStore } from './bitchat.service';
import { platform } from '@/platform';
import { historyOperation, resetSenderLabels } from '@/services/history/history';
import { workspaceStore } from '@/services/history/workspace';
import { geohashService, geohashStore } from '@/services/geohash/geohash.service';
import { contactsStore } from './compatibility/contacts';
import { resetMobileIdentity } from './mobile-identity';
const WIPE_MARKER = 'outlink.wipe.pending';
let wiping: Promise<void> | undefined;
export async function resumePendingWipe(): Promise<void> {
  if (await platform.secureStorage.getItem(WIPE_MARKER) !== null) await panicWipe();
}
export function panicWipe(): Promise<void> {
  return wiping ??= (async () => {
    invalidateSessionIntent(); clearRenameNotices(); resetSenderLabels(); conversationActivity.reset(); resetNickname(); cashuTransfers.reset();
    await platform.secureStorage.setItem(WIPE_MARKER, '1');
    meshAttachments.clear();
    await liveVoice.clear();
    await cashuTransfers.idle();
    workspaceStore.setState({ keepBackground: false, backgroundError: false });
    // Native notification/service cleanup must not prevent transport shutdown and key deletion.
    await platform.backgroundConnectivity?.stop().catch(() => {});
    await bitchatService.stop(); geohashService.stop(); await geohashService.idle();
    meshAttachments.clear();
    bitchatSessionStore.setState({ busy: true });
    workspaceStore.setState({ ready: false, keepBackground: false, backgroundError: false, drafts: {}, recipient: undefined, internet: false, autoAreaRelays: true, gateway: false, bridge: false, bridgeCell: '', nearbyOnly: false, mode: 'mesh', hash: '' });
    await privateMessageAlerts.clear().catch(() => {});
    await mentionService.clear().catch(() => {});
    await nearbyAlerts.clear().catch(() => {});
    // Retire the watch mirror before local erasure deletes the bridge id.
    await watchBridge.wipe().catch(() => {});
    await historyOperation(async () => {
      await platform.wipeLocalData();
      await resetMobileIdentity();
    });
    resetNickname(); blockedUsers.reset(); cashuTransfers.reset();
    bitchatService.resetLocalState(); geohashService.clearMessages();
    geohashStore.setState({ hash: '' }); contactsStore.setState({ contacts: [], ready: false });
    await platform.secureStorage.deleteItem(WIPE_MARKER);
    workspaceStore.setState({ ready: true });
  })().catch(error => { bitchatSessionStore.setState({ busy: false, error: true }); throw error; }).finally(() => { wiping = undefined; });
}
