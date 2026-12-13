import { requireNativeView } from 'expo';
import { RenameNotices } from '@/components/RenameNotices';
import { useMessageSenderLabel } from '@/hooks/use-message-sender-label';
import { ConversationTabs } from '@/components/common/ConversationTabs';
import { dmShortcuts, locationDmNames } from '@/lib/dm-shortcuts';
import { meshAttachments, meshAttachmentStore } from '@/services/bitchat/mesh-attachments';
import { MeshAttachments } from '@/components/MeshAttachments';
import { ConversationErrorNotice } from '@/components/ConversationErrorNotice';
import { messageTime } from '@/lib/message-time';
import { conversationActivity, conversationActivityStore, conversationScope } from '@/services/mentions/conversation-activity';
import { LocationInfo } from '@/components/common/LocationInfo';
import { configurePrivateInternet } from '@/services/preferences/internet-private';
import { MessageActions, type MessageAction } from '@/components/common/MessageActions';
import { actionDisplay, messageUserKey, socialMessage, privateMessageTarget } from '@/lib/message-actions';
import { blockedUsers, blockedUsersStore } from '@/services/moderation/blocked-users';
import { displayNickname, nicknameCollisions, nicknameKey, nicknameMentionLabels, nicknameBase } from '@/lib/nicknames';
import { unreadPrivateMessages, unreadLocationMessages } from '@/lib/unread-messages';
import { platform } from '@/platform';
import { groupCommand } from '@/services/bitchat/compatibility/group-commands';
import { sendToConversation } from '@/services/chat/send';
import type { WatchConversation } from '@/services/watch/types';
import { sessionIntent } from '@/services/history/lifecycle';
import { isChatAtLatest } from '@/lib/chat-scroll';
import { areaRelays } from '@/services/geohash/relay-directory';
import { contactsStore, contactsService, contactAvailable } from '@/services/bitchat/compatibility/contacts';
import { workspaceStore, restoreWorkspace } from '@/services/history/workspace';
import { useEffect, useState, useMemo, useRef, useCallback } from 'react';
import { FlatList, ScrollView, View, Keyboard, Platform, type NativeSyntheticEvent, type ViewProps, type NativeScrollEvent, type TextInput } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { Radar } from '@solar-icons/react-native/category/map/Linear/Radar';
import { router, useFocusEffect } from 'expo-router';
import { AppScreen } from '@/components/common/AppScreen';
import { AppText } from '@/components/common/AppText';
import { AppInput } from '@/components/common/AppInput';
import { AppButton } from '@/components/common/AppButton';
import { ScreenHeader, useScreenHeaderClearance } from '@/components/common/ScreenHeader';
import { bitchatService, bitchatSessionStore } from '@/services/bitchat/bitchat.service';
import { mobileIdentity } from '@/services/bitchat/mobile-identity';
import type { BitchatMessage } from '@/services/bitchat/bitchat-session';
import type { GeoMessage } from '@/services/geohash/geohash-session';
import { bytes } from '@/services/bitchat/bitchat-wire';
import { geohashService, geohashStore } from '@/services/geohash/geohash.service';
import { MAX_GEO_CONTENT_BYTES } from '@/services/geohash/geohash-protocol';
import { appendMention, mentionMatcher } from '@/lib/mentions';
import { panicWipe } from '@/services/bitchat/panic';
import { QuickEraseButton } from '@/components/bitchat/QuickEraseButton';
import { normalizeGeohash } from '@/services/geohash/geohash';
import { ensureNickname, nicknameStore } from '@/services/preferences/nickname';
import { radius, spacing, uiDensity, useThemeColors } from '@/theme';

const PreciseLocationButton = Platform.OS === 'android' && Number(Platform.Version) >= 37
  ? requireNativeView<ViewProps & {
    onLocationPermission: (event: NativeSyntheticEvent<{ granted: boolean }>) => void;
  }>('ExpoProximity', 'PreciseLocationButtonView')
  : undefined;


function chatSender(message: BitchatMessage | GeoMessage) {
  return 'pubkey' in message
    ? { id: message.id, identity: message.pubkey }
    : { id: message.id + message.peer, identity: message.bridge?.pubkey ?? message.peer };
}

export default function Chats() {
  const { t } = useTranslation(), c = useThemeColors(), top = useScreenHeaderClearance();
  const mediaEpoch = useStore(meshAttachmentStore, state => state.epoch);
  const savedContacts = useStore(contactsStore, state => state.contacts);
  const mesh = useStore(bitchatSessionStore), geo = useStore(geohashStore);
  const blocked = useStore(blockedUsersStore, s => s.users);
  const blockedKeys = useMemo(() => {
    const keys = new Set(blocked.map(user => user.key));
    for (const contact of savedContacts) if (contact.blocked) keys.add('mesh:' + contact.id);
    for (const thread of geo.privateThreads) {
      const aliases = [thread.peer, thread.head, ...thread.keys];
      if (aliases.some(key => keys.has('nostr:' + key))) for (const key of aliases) keys.add('nostr:' + key);
    }
    return keys;
  }, [blocked, savedContacts, geo.privateThreads]);
  const unread = useMemo(() => {
    const blocked = new Set([...blockedKeys].filter(key => key.startsWith('mesh:')).map(key => key.slice(5)));
    return mesh.unread ? new Map([...mesh.unread].filter(([peer]) => !blocked.has(peer))) : unreadPrivateMessages(mesh.messages, blocked);
  }, [mesh.messages, mesh.unread, blockedKeys]);
  const geoUnread = useMemo(() => unreadLocationMessages(geo.privateMessages.filter(message => !blockedKeys.has(messageUserKey(message, 'geo'))), geo.privateThreads), [geo.privateMessages, geo.privateThreads, blockedKeys]);
  const activity = useStore(conversationActivityStore, s => s.unread);
  const workspace = useStore(workspaceStore);
  const { mode, hash, precision, relays, recipient } = workspace;
  const setMode = (mode: 'mesh' | 'geo') => workspaceStore.setState({ mode });
  const setHash = (hash: string) => workspaceStore.setState({ hash, precision: 0 });
  const setRelays = (relays: string) => workspaceStore.setState({ relays });
  const setRecipient = (recipient?: string) => workspaceStore.setState({ recipient });
  const [privateTarget, setPrivateTarget] = useState<{ hash: string; pubkey: string }>();
  const geoRecipient = privateTarget?.hash === geo.hash ? geohashService.privatePeer(privateTarget.pubkey) : undefined;
  const geoThread = geo.privateThreads.find(thread => thread.peer === geoRecipient);
  const visibleConversation = conversationScope(mode, geo.hash, mode === 'mesh' ? recipient : geoRecipient);
  const meshDot = unread.size > 0 || Object.keys(activity).some(key => JSON.parse(key)[0] === 'mesh');
  const geoDot = geoUnread.size > 0 || Object.keys(activity).some(key => JSON.parse(key)[0] === 'geo');
  const draftKey = mode === 'mesh' ? `mesh:${recipient ?? 'public'}` : `geo:${hash.trim().toLowerCase().replace(/^#/, '')}${geoRecipient ? ':private:' + geoRecipient : ''}`;
  const draft = workspace.drafts[draftKey] ?? '';
  const setDraft = (value: string) => workspaceStore.setState(state => ({ drafts: { ...state.drafts, [draftKey]: value } }));
  const name = useStore(nicknameStore, state => state.name);
  const nearbyDuplicates = useMemo(() => nicknameCollisions(mesh.active ? [{ name, identity: mesh.id }, ...mesh.peers.filter(p => p.lastSeen > 0).map(p => ({ name: p.name, identity: p.id }))] : []), [mesh.active, mesh.id, mesh.peers, name]);
  const geoDuplicates = useMemo(() => nicknameCollisions(geo.connected ? [{ name, identity: geo.publicIdentity }, ...geo.participants] : []), [name, geo.connected, geo.publicIdentity, geo.participants]);
  const duplicates = mode === 'mesh' ? nearbyDuplicates : geoDuplicates;
  const meshPeers = mesh.peers, meshMessages = mesh.messages, meshThreadMessages = mesh.threadMessages;
  const meshDmNames = useMemo(() => {
    const names = new Map(meshMessages.filter(message => !message.outgoing).map(message => [message.peer, message.name]));
    for (const message of meshThreadMessages) if (!message.outgoing) names.set(message.peer, message.name);
    for (const contact of savedContacts) names.set(contact.id, contact.name);
    for (const entry of meshPeers) names.set(entry.id, entry.name);
    for (const [id, value] of names) names.set(id, displayNickname(value, id, nearbyDuplicates.has(nicknameKey(value))));
    return names;
  }, [savedContacts, meshPeers, meshMessages, meshThreadMessages, nearbyDuplicates]);
  const geoDmNames = useMemo(() => {
    const names = locationDmNames([
      ...geo.messages.map(message => ({ identity: message.pubkey, name: message.name })), ...geo.participants,
    ], geo.privateMessages, geo.privateThreads);
    const heads = new Map(geo.privateThreads.map(thread => [thread.peer, thread.head]));
    for (const [id, value] of names) names.set(id, displayNickname(value, heads.get(id) ?? id, geoDuplicates.has(nicknameKey(value))));
    return names;
  }, [geo.messages, geo.participants, geo.privateMessages, geo.privateThreads, geoDuplicates]);
  const geoBlockedPeers = useMemo(() => {
    const peers = new Set([...blockedKeys].filter(key => key.startsWith('nostr:')).map(key => key.slice(6)));
    for (const thread of geo.privateThreads) if ([thread.peer, thread.head, ...thread.keys].some(key => peers.has(key))) peers.add(thread.peer);
    return peers;
  }, [blockedKeys, geo.privateThreads]);
  const meshTabs = useMemo(() => dmShortcuts(unread, recipient, meshDmNames), [unread, recipient, meshDmNames]);
  const geoTabs = useMemo(() => dmShortcuts(geoUnread, geoRecipient, geoDmNames, geo.privatePeers, geoBlockedPeers), [geoUnread, geoRecipient, geoDmNames, geo.privatePeers, geoBlockedPeers]);
  const [messageMenu, setMessageMenu] = useState<{ message: BitchatMessage | GeoMessage; name: string; scope: string; epoch: number }>();
  const [locationInfo, setLocationInfo] = useState(false);
  const longPressed = useRef(false), menuConsumed = useRef(false);
  useFocusEffect(useCallback(() => {
    const remove = platform.appState.addChangeListener(state => { if (state !== 'active') { setMessageMenu(undefined); setLocationInfo(false); } });
    return () => { remove(); setMessageMenu(undefined); setLocationInfo(false); };
  }, []));
  const composerRef = useRef<TextInput>(null);
  const [ready, setReady] = useState(false);
  const ownIdentities = mode === 'mesh' ? [mesh.id, ...bitchatService.nicknameIdentities()].join(',') : geo.publicIdentity;
  const mentioned = useMemo(() => { const matches = [mentionMatcher(name), ...ownIdentities.split(',').filter(Boolean).flatMap(id => nicknameMentionLabels(name, id).map(mentionMatcher))]; return (content: string) => matches.some(match => match(content)); }, [name, ownIdentities]);
  const [working, setWorking] = useState(false), [editingArea, setEditingArea] = useState(false);
  const [wiping, setWiping] = useState(false), [wipeStatus, setWipeStatus] = useState<'done' | 'failed' | null>(null);
  const wipingRef = useRef(false);
  const areaRequest = useRef(0);
  const [areaFeedback, setAreaFeedback] = useState<{ hash: string; message: string }>();
  useEffect(() => () => { ++areaRequest.current; }, []);
  let validArea = false;
  try { normalizeGeohash(hash); validArea = true; } catch { /* Keep custom input editable until valid. */ }
  const [actionError, setActionError] = useState<'join' | 'send' | 'other' | null>(null);
  const active = mode === 'mesh' ? mesh.active : geo.active;
  const busy = working || mesh.busy || geo.busy;
  const peer = mesh.peers.find(p => p.id === recipient);
  const savedContact = savedContacts.find(contact => contact.id === recipient && contactAvailable(contact));
  const selectedOnline = mesh.active && !!peer?.lastSeen && !savedContact?.blocked;
  const fingerprint = peer?.fingerprint || savedContact?.fingerprint;
  const listRef = useRef<FlatList<BitchatMessage | GeoMessage>>(null);
  const atLatest = useRef(true);
  const userScrolling = useRef(false);
  const layout = useRef({ viewport: 0, content: 0, lastTarget: -1 });
  const pendingFollow = useRef<number | undefined>(undefined);
  const setConversationList = useCallback((list: FlatList<BitchatMessage | GeoMessage> | null) => {
    if (pendingFollow.current !== undefined) cancelAnimationFrame(pendingFollow.current);
    pendingFollow.current = undefined;
    listRef.current = list;
    atLatest.current = true;
    userScrolling.current = false;
    layout.current = { viewport: 0, content: 0, lastTarget: -1 };
  }, []);
  const followLatest = (force = false) => {
    if (force) {
      atLatest.current = true;
      userScrolling.current = false;
      layout.current.lastTarget = -1;
    }
    if (!atLatest.current || userScrolling.current || pendingFollow.current !== undefined) return;
    pendingFollow.current = requestAnimationFrame(() => {
      pendingFollow.current = undefined;
      if (!atLatest.current || userScrolling.current || !listRef.current) return;
      const measured = layout.current;
      if (!measured.viewport || !measured.content) return;
      const offset = Math.max(0, measured.content - measured.viewport);
      // Layout and virtualized row measurements can report the same bottom repeatedly.
      if (Math.abs(measured.lastTarget - offset) < 1) return;
      measured.lastTarget = offset;
      listRef.current.scrollToOffset({ offset, animated: false });
    });
  };
  const recordScrollPosition = (event: NativeScrollEvent) => {
    const { layoutMeasurement, contentOffset, contentSize } = event;
    atLatest.current = isChatAtLatest(layoutMeasurement.height, contentOffset.y, contentSize.height, spacing.xl);
  };
  const privateMeshMessages = useMemo(() => mesh.threadPeer === recipient ? mesh.threadMessages : [], [mesh.threadPeer, mesh.threadMessages, recipient]);
  useEffect(() => {
    let current = true;
    void bitchatService.showThread(mode === 'mesh' ? recipient : undefined).catch(() => { if (current) setActionError('other'); });
    return () => { current = false; };
  }, [mode, recipient]);
  const messages = useMemo(() => (mode === 'geo' ? geoRecipient ? geo.privateMessages.filter(m => m.channelThread === geoRecipient || m.peer === geoRecipient || m.recipient === geoRecipient) : geo.messages : recipient ? privateMeshMessages : mesh.messages.filter(m => !m.recipient)).filter(m => !blockedKeys.has(messageUserKey(m, mode))), [blockedKeys, mode, recipient, mesh.messages, privateMeshMessages, geo.messages, geo.privateMessages, geoRecipient]);
  useEffect(() => {
    let alive = true;
    void Promise.all([blockedUsers.restore(), ensureNickname(), restoreWorkspace(), bitchatService.restore(), contactsService.restore()]).then(async () => {
      const savedHash = workspaceStore.getState().hash;
      if (savedHash) await geohashService.restore(savedHash).catch(() => {});
      if (alive) setReady(true);
    }).catch(() => { if (alive) { setReady(true); setActionError('other'); } });
    return () => { alive = false; };
  }, [t]);
  useFocusEffect(useCallback(() => {
    if (mode !== 'mesh' || !recipient) return;
    const markRead = () => {
      if (platform.appState.currentState() !== 'active') return;
      for (const message of privateMeshMessages) if (!message.outgoing && message.recipient && message.peer === recipient && message.delivery === 'delivered')
        void bitchatService.read(recipient, message.id).catch(() => {});
    };
    markRead();
    return platform.appState.addChangeListener(markRead);
  }, [mode, recipient, privateMeshMessages]));
  useFocusEffect(useCallback(() => {
    if (mode !== 'geo' || !geoRecipient || !geo.privateActive) return;
    const markRead = () => {
      if (platform.appState.currentState() !== 'active') return;
      for (const message of geo.privateMessages) if (!message.outgoing && (message.channelThread === geoRecipient || geohashService.privatePeer(message.peer) === geoRecipient) && message.delivery === 'delivered') void geohashService.readPrivate(geoRecipient, message.id, message.peer).catch(() => {});
    };
    markRead();
    return platform.appState.addChangeListener(markRead);
  }, [mode, geoRecipient, geo.privateActive, geo.privateMessages]));
  async function operate(task: () => Promise<void>, action: 'join' | 'send' | 'other' = 'other') {
    if (working) return;
    setWorking(true); setActionError(null);
    if (mode === 'mesh') bitchatSessionStore.setState({ error: false });
    else geohashStore.setState({ error: false });
    try { await task(); } catch { setActionError(action); } finally { setWorking(false); }
  }
  useFocusEffect(useCallback(() => {
    let alive = true;
    void ensureNickname().catch(() => { if (alive) setActionError('other'); });
    return () => { alive = false; };
  }, []));
  const quickErase = useCallback(() => {
    if (wipingRef.current) return;
    wipingRef.current = true; ++areaRequest.current;
    setMessageMenu(undefined); setLocationInfo(false); longPressed.current = false;
    setWiping(true); setWipeStatus(null); setActionError(null);
    void (async () => {
      try {
        await panicWipe();
        setPrivateTarget(undefined); setEditingArea(false); setWorking(false); setActionError(null);
        setWipeStatus('done');
        try { await ensureNickname(); } catch { setActionError('other'); }
      } catch { setWipeStatus('failed'); }
      finally { wipingRef.current = false; setWiping(false); }
    })();
  }, []);
  async function selectArea(precision: number, fromLocationButton = false) {
    const request = ++areaRequest.current, intent = sessionIntent();
    const previousHash = workspaceStore.getState().hash;
    setAreaFeedback(undefined);
    try {
      const { hash, neighborhood } = await geohashService.nearby(precision, fromLocationButton);
      if (request !== areaRequest.current || intent !== sessionIntent()) return;
      workspaceStore.setState(state => ({ hash, precision: hash.length, bridgeCell: state.bridgeCell.trim() ? state.bridgeCell : neighborhood ?? state.bridgeCell }));
      const message = hash.length < precision
        ? t('mobile.area_location_broader', { area: t(`mobile.precision_${hash.length}`) })
        : t('mobile.area_location_updated', { hash });
      setAreaFeedback({ hash, message });
    } catch {
      if (request === areaRequest.current && intent === sessionIntent()) {
        setAreaFeedback({ hash: previousHash, message: t('mobile.area_location_failed') });
      }
    }
  }
  async function join() {
    const intent = sessionIntent();
    const value = await ensureNickname();
    const identity = mode === 'mesh' ? await mobileIdentity() : undefined;
    if (intent !== sessionIntent()) throw new Error('Join canceled');
    if (identity) await bitchatService.start(identity, value);
    else { await geohashService.join(hash, value, workspace.autoAreaRelays ? areaRelays(hash) : relays.split(/\s+/).filter(Boolean)); await bitchatService.refreshNetwork(); setEditingArea(false); }
  }
  async function messageAction(action: MessageAction) {
    if (menuConsumed.current) return;
    menuConsumed.current = true;
    const target = messageMenu; setMessageMenu(undefined);
    if (!target || target.epoch !== sessionIntent() || target.scope !== draftKey) return;
    const item = target.message, key = messageUserKey(item, mode);
    await operate(async () => {
      if (action === 'copy') { await platform.clipboard.writeText(item.content); return; }
      if (item.outgoing) return;
      if (action === 'block') {
        const identity = key.slice(key.indexOf(':') + 1);
        const thread = key.startsWith('nostr:') ? geo.privateThreads.find(t => t.peer === identity || t.head === identity || t.keys.includes(identity) || 'channelThread' in item && t.peer === item.channelThread) : undefined;
        await blockedUsers.set([key, ...(thread ? [thread.peer, thread.head, ...thread.keys] : []).map(id => 'nostr:' + id)], nicknameBase(target.name), true); return;
      }
      if (action === 'message') {
        const destination = privateMessageTarget(item, mode);
        if (destination.kind === 'geo') setPrivateTarget({ hash: geo.hash, pubkey: destination.peer });
        else if (destination.kind === 'mesh') {
          await bitchatService.preparePrivateConversation(destination.peer);
          if (target.epoch === sessionIntent()) setRecipient(destination.peer);
        } else if (await platform.confirmationDialog.confirm(t('mobile.message_action_message'), t('mobile.bridge_dm_unavailable'), t('common.cancel'), t('mobile.contacts'))) {
          if (target.epoch === sessionIntent()) router.push('/contacts');
        }
        return;
      }
      const content = socialMessage(action, target.name);
      if (mode === 'mesh') await bitchatService.send(content, recipient, workspace.nearbyOnly);
      else if (geoRecipient) await geohashService.sendPrivate(geoRecipient, content);
      else await geohashService.send(content);
    });
  }
  async function send() {
    followLatest(true);
    const command = mode === 'mesh' ? groupCommand(draft) : null;
    if (command) {
      if (command.action === 'create') { const id = await bitchatService.createGroup(command.argument); router.push({ pathname: '/groups', params: { id } }); }
      else if (command.action === 'list') router.push('/groups');
      else throw new Error('Select a private group for this command');
    } else {
      const conversation: WatchConversation = mode === 'mesh'
        ? recipient ? { kind: 'dm', transport: 'mesh', peer: recipient } : { kind: 'public', transport: 'mesh' }
        : geoRecipient ? { kind: 'dm', transport: 'geo', area: geo.hash, peer: geoRecipient } : { kind: 'public', transport: 'geo', area: geo.hash };
      await sendToConversation(conversation, draft);
    }
    workspaceStore.setState(state => state.drafts[draftKey] === draft ? { drafts: { ...state.drafts, [draftKey]: '' }, ...(mode === 'mesh' && !recipient ? { nearbyOnly: false } : {}) } : state);
  }
  // Disconnected peers are marked lastSeen=0 by BitchatSession; avoid a clock read during render.
  const onlinePeerCount = mesh.peers.filter(p => p.lastSeen > 0).length;
  const nearbyRadarCount = mesh.active
    ? mesh.peers.filter(peer => peer.direct && peer.lastSeen > 0 && !contactsService.get(peer.id)?.blocked).length
    : 0;
  const hasMeshPeers = onlinePeerCount > 0;
  const groupAction = mode === 'mesh' && /^\/group(?:\s|$)/i.test(draft.trim());
  const canSendPublicMesh = groupAction && mesh.active || hasMeshPeers || (workspace.bridge && !workspace.nearbyOnly);
  const isComposing = active || (mode === 'mesh' ? mesh.messages.length > 0 || savedContacts.length > 0 || !!recipient : geo.messages.length > 0 || geo.privateMessages.length > 0 || geo.privatePeers.length > 0);
  const showingConversation = ready && isComposing && !wiping && !(mode === 'geo' && editingArea);
  useFocusEffect(useCallback(() => showingConversation ? conversationActivity.focus(visibleConversation) : undefined, [showingConversation, visibleConversation]));
  const transportHint = mode === 'mesh'
    ? `Bluetooth · ${recipient ? t(selectedOnline ? 'mobile.mesh_online' : 'mobile.mesh_offline') : mesh.active ? (hasMeshPeers ? t('mobile.mesh_connected', { count: onlinePeerCount }) : t('mobile.mesh_searching')) : t('mobile.disconnected')}`
    : `Internet · ${geo.connected > 0 ? t('mobile.relays_connected', { count: geo.connected }) : t('mobile.relays_disconnected')}`;
  const historyRoom = mode === 'mesh' ? 'mesh' : `${geoRecipient ? 'geo-private' : 'geo'}:${geo.hash}`;
  const { labelFor, onViewableItemsChanged, viewabilityConfig, keyExtractor } = useMessageSenderLabel(historyRoom, messages, chatSender, duplicates, showingConversation, mode === 'mesh' ? recipient : undefined);
  if (!ready) return <AppScreen><AppText>Outlink</AppText></AppScreen>;
  const composerInput = <AppInput ref={composerRef} label={t('bitchat.message')} value={draft} onChangeText={setDraft} multiline compactMultiline scrollEnabled maxLength={mode === 'mesh' ? 255 : geoRecipient ? 4096 : MAX_GEO_CONTENT_BYTES} />;
  const composerSend = <AppButton labelNumberOfLines={mode === 'mesh' ? 2 : undefined} label={t(mode === 'mesh' && !recipient && !canSendPublicMesh ? 'mobile.nobody_around' : 'bitchat.send')} loading={working} disabled={(mode === 'mesh' && !!recipient && (!contactsService.get(recipient) || !!savedContact?.blocked)) || (!active && !(mode === 'mesh' && recipient && contactsService.get(recipient))) || (mode === 'mesh' && !recipient && !canSendPublicMesh) || busy || !draft.trim() || bytes(draft).length > (mode === 'mesh' ? 255 : geoRecipient ? 4096 : MAX_GEO_CONTENT_BYTES) || (mode === 'geo' && (geoRecipient ? !geo.privateActive || geoThread?.blocked : !geo.connected && !bitchatService.hasGateway()))}
          onPress={() => void operate(send, 'send')} />;
  const connectionAction = (mode === 'mesh' ? !!recipient : !!geoRecipient) ? <AppButton label={t('common.back')} variant="text" fullWidth={false} size="sm" disabled={busy} onPress={() => { if (mode === 'mesh') setRecipient(undefined); else setPrivateTarget(undefined); }} /> : active ? <AppButton label={t('bitchat.leave')} variant="text" fullWidth={false} size="sm" disabled={busy} onPress={() => void operate(async () => {
    if (mode === 'mesh') { await bitchatService.stop(); meshAttachments.clear(); } else geohashService.stop();
    setRecipient(undefined);
  })} /> : <AppButton label={t('mobile.join')} variant="secondary" fullWidth={false} size="sm" loading={busy} disabled={!name.trim() || busy} onPress={() => void operate(join, 'join')} />;
  const conversationTabs = !(mode === 'geo' && editingArea) && (isComposing || (mode === 'mesh' ? unread.size : geoUnread.size) > 0) ? <ConversationTabs
    threads={mode === 'mesh' ? meshTabs : geoTabs} selected={mode === 'mesh' ? recipient : geoRecipient}
    header={mode === 'mesh'
      ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <AppButton unread={!!activity[conversationScope('mesh')]} label={t('bitchat.public')} variant="secondary" fullWidth={false} selected={!recipient} onPress={() => setRecipient(undefined)} />
        {isComposing && <>
          <AppButton unread={Object.keys(activity).some(key => JSON.parse(key)[1] === 'group')} label={t('groups.title')} variant="text" fullWidth={false} onPress={() => router.push('/groups')} />
          <AppButton unread={unread.size > 0} accessibilityHint={unread.size ? t('mobile.unread_activity') : undefined} label={t('mobile.contacts')} variant="text" fullWidth={false} onPress={() => router.push('/contacts')} />
        </>}
      </View>
      : <AppButton unread={!!activity[conversationScope('geo', geo.hash)]} label={`#${geo.hash}`} accessibilityLabel={`${t('mobile.public_channel')} · #${geo.hash}`} labelNumberOfLines={1} accessibilityHint={t(geoRecipient ? 'common.back' : 'mobile.change_area')} variant="secondary" fullWidth={false} selected={!geoRecipient} disabled={busy} onPress={() => { setPrivateTarget(undefined); setEditingArea(!geoRecipient); }} />}
    onSelect={id => {
      if (mode === 'mesh') setRecipient(id);
      else { workspaceStore.setState(state => ({ hash: geo.hash, precision: state.hash === geo.hash ? state.precision : 0 })); setPrivateTarget({ hash: geo.hash, pubkey: id }); }
    }} /> : null;
  return <AppScreen edges={['bottom']}>
    {locationInfo && !wiping && <LocationInfo onClose={() => setLocationInfo(false)} />}
    {messageMenu && messageMenu.scope === draftKey && !wiping && <MessageActions name={messageMenu.name} own={messageMenu.message.outgoing}
      canMessage={!busy}
      canPost={!busy && active && (mode === 'mesh' ? !!recipient || hasMeshPeers || workspace.bridge && !workspace.nearbyOnly : !!geoRecipient ? geo.privateActive && !geoThread?.blocked : !!geo.connected)}
      onAction={action => void messageAction(action)} onClose={() => setMessageMenu(undefined)} />}
    {wiping || wipeStatus === 'failed' ? <View style={{ paddingTop: top, paddingHorizontal: spacing.lg }}>
      <AppText tone={wiping ? 'muted' : 'danger'} accessibilityLiveRegion="assertive">{t(wiping ? 'mobile.quick_erasing' : 'mobile.quick_erase_failed')}</AppText>
    </View> : <KeyboardAvoidingView behavior="padding" style={{ flex: 1, paddingTop: top, paddingHorizontal: spacing.lg, gap: spacing.sm, minHeight: 0 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm }}>
        {(['mesh', 'geo'] as const).map(value => <View key={value} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
          {value === 'mesh' && <View
            accessible
            accessibilityLabel={`Bluetooth · ${mesh.active ? nearbyRadarCount ? t('mobile.mesh_connected', { count: nearbyRadarCount }) : t('mobile.mesh_searching') : t('mobile.disconnected')}`}
            style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
            <Radar size={32} color={c.textMuted} />
            {Array.from({ length: Math.min(nearbyRadarCount, 12) }, (_, index) => {
              const angle = index * Math.PI * (3 - Math.sqrt(5));
              const radius = 9 * Math.sqrt((index + 1) / 12);
              return <View key={index} style={{
                position: 'absolute', left: 14 + radius * Math.cos(angle),
                top: 14 + radius * Math.sin(angle), width: 4, height: 4,
                borderRadius: 2, backgroundColor: c.text,
              }} />;
            })}
          </View>}
          <AppButton unread={value === 'mesh' ? meshDot : geoDot} accessibilityHint={value === 'mesh' ? meshDot ? t('mobile.unread_activity') : undefined : geoDot ? t('mobile.unread_activity') : undefined} label={t(`mobile.${value}`)} variant="secondary"
            fullWidth={false} selected={mode === value} disabled={busy} onPress={() => { setMode(value); setLocationInfo(false); setActionError(null); }} />
        </View>)}
        <AppButton label={t('mobile.location_notes')} variant="text" fullWidth={false}
          disabled={busy} onPress={() => router.push('/location-notes')} />
      </View>
      {mode === 'geo' && showingConversation ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <View style={{ flex: 1 }}>{conversationTabs}</View>
        {connectionAction}
      </View> : conversationTabs}
      {(mode === 'geo' && editingArea) || (!active && !isComposing) ? <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: spacing.lg, paddingBottom: spacing.lg }}>
        <AppText variant="title">{t(mode === 'mesh' ? 'bitchat.title' : 'mobile.geo')}</AppText>
        <AppText tone="muted">{t(mode === 'mesh' ? 'mobile.mesh_privacy' : 'mobile.geo_privacy')}</AppText>
        {mode === 'geo' && <>
          <AppText variant="caption" tone="muted">{t('mobile.area_picker_title')}</AppText>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {[2, 3, 4, 5, 6, 7].map(value => {
              const label = t('mobile.area_preset', { area: t(`mobile.precision_${value}`), size: t(`mobile.area_size_${value}`) });
              const selected = !!hash && precision === value;
              if (PreciseLocationButton && value >= 5) {
                return <View key={value} pointerEvents={busy ? 'none' : 'auto'} style={{
                  flexDirection: 'row', alignItems: 'center', maxWidth: '100%',
                  gap: spacing.xs, paddingLeft: spacing.sm, borderRadius: 12, borderWidth: 1,
                  backgroundColor: c.surfaceElevated, borderColor: selected ? c.accent : c.border,
                  opacity: busy ? 0.5 : 1,
                }}>
                  <AppText variant="caption" style={{ flexShrink: 1 }} accessibilityState={{ selected }}>{label}</AppText>
                  <PreciseLocationButton accessibilityLabel={label} style={{ width: 52, height: 52 }} onLocationPermission={({ nativeEvent }) => {
                    if (busy) return;
                    if (nativeEvent.granted) void operate(() => selectArea(value, true));
                    else setAreaFeedback({ hash, message: t('mobile.area_location_failed') });
                  }} />
                </View>;
              }
              return <AppButton key={value} label={label} fullWidth={false} variant="secondary"
                selected={selected} onPress={() => void operate(() => selectArea(value))} disabled={busy} />;
            })}
          </View>
          <AppText variant="caption" tone="muted">{t('mobile.area_picker_hint')}</AppText>
          {areaFeedback?.hash === hash && <AppText variant="caption" accessibilityLiveRegion="polite">{areaFeedback.message}</AppText>}
          <AppInput label={t('mobile.geohash')} value={hash} onChangeText={value => { setAreaFeedback(undefined); setHash(value); }} autoCapitalize="none" autoCorrect={false} maxLength={13}
            editable={!busy} error={hash.trim() && !validArea ? t('mobile.invalid_area') : undefined} returnKeyType="go"
            onSubmitEditing={() => { if (!busy && validArea && name.trim() && bytes(name.trim()).length <= 64) void operate(join, 'join'); }} />
          {workspace.autoAreaRelays ? <AppText variant="caption" tone="muted" selectable>{t('mobile.automatic_area_hint')}{'\n'}{(() => { try { return areaRelays(hash).join('\n'); } catch { return ''; } })()}</AppText> : <AppInput label={t('mobile.relays')} value={relays} onChangeText={setRelays} multiline autoCapitalize="none" autoCorrect={false} maxLength={1536} />}
        </>}
        <AppButton label={t('mobile.join')} loading={busy} disabled={busy || !ready || !name.trim() || bytes(name.trim()).length > 64 || (mode === 'geo' && !validArea)}
          onPress={() => void operate(join, 'join')} />
        {mode === 'geo' && editingArea && isComposing && <AppButton label={t('common.cancel')} variant="text" disabled={busy} onPress={() => { workspaceStore.setState(state => ({ hash: geo.hash, precision: state.hash === geo.hash ? state.precision : 0 })); setEditingArea(false); }} />}
      </ScrollView> : null}
      {isComposing && !(mode === 'geo' && editingArea) && <>
        {mode === 'geo' && <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
          <AppText variant="caption" weight="semibold" style={{ flexShrink: 1 }} tone={geo.connected > 0 ? 'accent' : 'muted'}>
            {t(geo.connected > 0 ? 'mobile.geo_active_count' : 'mobile.geo_active_unavailable', { count: geo.present })}
          </AppText>
          <AppText variant="caption" tone="muted" align="end" style={{ flexShrink: 1 }}>{transportHint}</AppText>
        </View>}
        {mode === 'mesh' && recipient && (!selectedOnline || !savedContact) && <AppText variant="caption" tone="muted">{t(savedContact?.blocked ? 'mobile.contact_blocked' : savedContact ? 'mobile.mesh_offline_hint' : 'mobile.contact_reconnect_hint')}</AppText>}
        {mode === 'mesh' && <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
          <AppText variant="caption" tone="muted">{transportHint}</AppText>
          {connectionAction}
        </View>}
        {mode === 'geo' && !geo.privateActive && geoRecipient && <View style={{ gap: spacing.sm }}>
          <AppText variant="caption" tone="muted">{t('mobile.geo_private_disabled')}</AppText>
          <AppText variant="caption" tone="muted">{t('mobile.internet_private_hint')}</AppText>
          <AppButton label={t(workspace.internet ? 'mobile.retry_private_messaging' : 'mobile.enable_private_messaging')} variant="secondary" disabled={busy || !geo.active} onPress={() => void operate(() => configurePrivateInternet(true))} />
        </View>}
        {mode === 'geo' && geoRecipient && <AppText variant="caption" selectable tone="muted">{geoThread?.head ?? geoRecipient}</AppText>}
        {mode === 'geo' && geoRecipient && geoThread?.blocked && <>
          <AppText variant="caption" tone="danger">{t('mobile.channel_identity_expired')}</AppText>
          <AppButton label={t('mobile.channel_identity_recover')} variant="secondary" disabled={busy || !geo.privateActive} onPress={() => void operate(() => geohashService.useCurrentIdentity(geoRecipient))} />
        </>}
        {mode === 'geo' && geoRecipient && geoThread?.migrating && !geoThread.blocked && <AppText variant="caption" tone="muted">{t('mobile.channel_identity_pending')}</AppText>}
        <AppText variant="caption" tone="muted">{t(mode === 'geo' ? geoRecipient ? 'mobile.geo_private_active_notice' : 'mobile.public_channel' : recipient ? 'bitchat.private_notice' : workspace.bridge && !workspace.nearbyOnly ? 'mobile.bridge_notice' : 'bitchat.public_notice')}</AppText>
        {mode === 'mesh' && (workspace.gateway || workspace.bridge) && <AppText variant="caption" tone="muted">
          {t('mobile.bridge_relay_status', { count: mesh.bridgeRelays })}
        </AppText>}
        {mode === 'mesh' && workspace.internet && <AppText variant="caption" tone="muted">
          {t('mobile.private_relay_status', { count: mesh.privateRelays })}
        </AppText>}
        {mode === 'mesh' && recipient && savedContact?.verified && <AppText variant="caption" tone="muted">{t('mobile.verified')}</AppText>}
        {mode === 'mesh' && recipient && fingerprint ? <AppText variant="caption" selectable tone="muted">{t('bitchat.fingerprint', { value: fingerprint })}</AppText> : null}
        {!(mode === 'mesh' ? recipient : geoRecipient) && <RenameNotices scope={visibleConversation} blocked={blockedKeys} prefix={mode === 'mesh' ? 'mesh:' : 'nostr:'} />}
        <FlatList<BitchatMessage | GeoMessage> ref={setConversationList} key={mode === 'mesh' ? draftKey : `geo:${geo.hash}:${geoRecipient ?? 'public'}`} data={messages} onViewableItemsChanged={onViewableItemsChanged} viewabilityConfig={viewabilityConfig} keyExtractor={keyExtractor} keyboardShouldPersistTaps="handled"
          style={{ flex: 1, minHeight: 0 }}
          scrollEventThrottle={100}
          onScrollBeginDrag={() => { userScrolling.current = true; layout.current.lastTarget = -1; }}
          onScrollEndDrag={({ nativeEvent }) => { recordScrollPosition(nativeEvent); userScrolling.current = false; }}
          onMomentumScrollBegin={() => { userScrolling.current = true; }}
          onMomentumScrollEnd={({ nativeEvent }) => { recordScrollPosition(nativeEvent); userScrolling.current = false; }}
          onScroll={({ nativeEvent }) => {
            // Layout/content changes also emit scroll events; only a gesture changes follow intent.
            if (!userScrolling.current) return;
            recordScrollPosition(nativeEvent);
          }}
          onContentSizeChange={(_width, height) => { layout.current.content = height; followLatest(); }}
          onLayout={({ nativeEvent }) => { layout.current.viewport = nativeEvent.layout.height; followLatest(); }}
          contentContainerStyle={{ gap: spacing.sm, paddingBottom: spacing.md, flexGrow: 1 }}
          ListHeaderComponent={messages.length > 0 ? <View style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <AppButton label={t('mobile.older')} variant="text" size="sm" disabled={busy} onPress={() => void operate(async () => { atLatest.current = false; await (mode === 'mesh' ? recipient ? bitchatService.showThread(recipient, true) : bitchatService.older() : geoRecipient ? geohashService.olderPrivate() : geohashService.older()); })} />
            <AppButton label={t('mobile.latest')} variant="text" size="sm" disabled={busy} onPress={() => void operate(async () => { atLatest.current = true; await (mode === 'mesh' ? recipient ? bitchatService.showThread(recipient) : bitchatService.latest() : geohashService.restore(geo.hash)); followLatest(true); })} />
          </View> : null}
          renderItem={({ item }) => {
            const publicChat = mode === 'mesh' ? !recipient : !geoRecipient;
            const canMention = !item.outgoing;
            const displayName = labelFor(item);
            const mentionName = displayName;
            const time = messageTime(item.timestamp);
            const isMentioned = publicChat && canMention && mentioned(item.content);
            const openMenu = () => { if (busy) return; menuConsumed.current = false; longPressed.current = true; Keyboard.dismiss(); setMessageMenu({ message: item, name: displayName, scope: draftKey, epoch: sessionIntent() }); };
            const insertMention = () => { if (longPressed.current) return; setDraft(appendMention(workspaceStore.getState().drafts[draftKey] ?? '', mentionName)); composerRef.current?.focus(); };
            return <View style={{
            alignSelf: item.outgoing ? 'flex-end' : 'flex-start', maxWidth: uiDensity.messageBubbleMaxWidth,
            paddingHorizontal: spacing.lg, paddingVertical: spacing.md, gap: spacing.xs,
            borderWidth: isMentioned ? uiDensity.selectedControlRingWidth : 0, borderColor: c.accent,
            borderRadius: radius.xl,
            borderEndStartRadius: item.outgoing ? radius.xl : radius.xs,
            borderEndEndRadius: item.outgoing ? radius.xs : radius.xl,
            backgroundColor: item.outgoing ? c.accentSoft : c.surfaceElevated,
          }}>
            <AppText variant="caption" tone={canMention ? 'accent' : 'muted'} selectable={!canMention}
              accessibilityRole={canMention ? 'button' : undefined}
              accessibilityLabel={(canMention ? t('mobile.mention_name', { name: mentionName }) : displayName) + ' ' + time + ('pubkey' in item ? ' · ' + item.pubkey : '')}
              onPressIn={() => { longPressed.current = false; }} onPress={canMention ? insertMention : undefined}>{displayName}{' '}{time}</AppText>
            {isMentioned && <AppText variant="caption" tone="accent">{t('mobile.mentioned_you')}</AppText>}
            <AppText selectable={false} onPressIn={() => { longPressed.current = false; }}
              onLongPress={openMenu}
              accessibilityRole="button" accessibilityActions={[{ name: 'longpress', label: t('mobile.message_actions') }]}
              onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'longpress') openMenu(); }}
              onPress={canMention ? insertMention : undefined}
              accessibilityHint={t(item.outgoing ? 'mobile.own_message_menu_hint' : 'mobile.message_menu_hint')}>{actionDisplay(item.content, displayName)}</AppText>
            {'bridge' in item && item.bridge && <AppText variant="caption" tone="muted">{t('mobile.via_bridge')}</AppText>}
            {item.outgoing && <AppText variant="caption" tone="muted" align="end">{t(mode === 'geo' && item.delivery === 'sent' ? 'mobile.relay_accepted' : `bitchat.${item.delivery}`)}</AppText>}
          </View>; }}
          ListEmptyComponent={<View style={{ gap: spacing.md, paddingVertical: spacing.lg }}>
            <AppText variant="subtitle">{t('bitchat.empty')}</AppText>
            <AppText tone="muted">{t(mode === 'geo' ? 'mobile.geo_empty_hint' : 'bitchat.empty_hint')}</AppText>
          </View>} />
        {mode === 'mesh' && !recipient && workspace.bridge && <AppButton label={t('mobile.nearby_only')} variant="secondary" selected={workspace.nearbyOnly} disabled={busy} onPress={() => workspaceStore.setState({ nearbyOnly: !workspace.nearbyOnly })} />}
        {mode === 'mesh' && recipient && <AppButton label={t('cashu.title')} variant="secondary" disabled={busy} onPress={() => router.push({ pathname: '/payments', params: { peer: recipient } })} />}
        {mode === 'mesh' ? <MeshAttachments key={`${mediaEpoch}:${recipient ?? 'public'}`} peer={recipient} joined={active}
          onOpenPeer={setRecipient} canSend={active && !busy && (recipient ? selectedOnline : canSendPublicMesh)} input={composerInput} send={composerSend} />
          : <>{composerInput}{composerSend}</>}
      </>}
      {!actionError && workspace.error
        ? <AppText variant="caption" tone="danger" accessibilityLiveRegion="polite">{t('mobile.storage_failed')}</AppText>
        : <ConversationErrorNotice mode={mode} actionError={actionError} onDismissAction={() => setActionError(null)} />}
      {wipeStatus === 'done' && <AppText variant="caption" tone="muted" accessibilityLiveRegion="polite">{t('mobile.wipe_done')}</AppText>}
    </KeyboardAvoidingView>}
    <ScreenHeader back={false} left={<View><QuickEraseButton onErase={quickErase} busy={wiping} /></View>} right={<View style={{ flexDirection: 'row', alignItems: 'center' }}>
      <AppButton label={t('mobile.info')} variant="text" fullWidth={false} disabled={wiping} onPress={() => {
        Keyboard.dismiss();
        setLocationInfo(true);
      }} />
      <AppButton label={t('mobile.settings')} variant="text" fullWidth={false} disabled={wiping} onPress={() => router.push('/settings')} />
    </View>} />
  </AppScreen>;
}
