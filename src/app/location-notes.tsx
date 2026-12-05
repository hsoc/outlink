import { requireNativeView } from 'expo';
import { useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, type NativeSyntheticEvent, type ViewProps } from 'react-native';
import { useTranslation } from 'react-i18next';
import { finalizeEvent, getEventHash, validateEvent, verifyEvent, type Event } from 'nostr-tools/pure';
import { AppButton } from '@/components/common/AppButton';
import { AppInput } from '@/components/common/AppInput';
import { AppScreen } from '@/components/common/AppScreen';
import { AppText } from '@/components/common/AppText';
import { ScreenHeader, useScreenHeaderClearance } from '@/components/common/ScreenHeader';
import { platform } from '@/platform';
import { privateNostrKey } from '@/services/bitchat/compatibility/private-mailbox';
import { encodeGeohash } from '@/services/geohash/geohash';
import { GeohashSession } from '@/services/geohash/geohash-session';
import { areaRelays } from '@/services/geohash/relay-directory';
import { blockedUsers } from '@/services/moderation/blocked-users';
import { spacing } from '@/theme';

const PreciseLocationButton = Platform.OS === 'android' && Number(Platform.Version) >= 37
  ? requireNativeView<ViewProps & {
    onLocationPermission(event: NativeSyntheticEvent<{ granted: boolean }>): void;
  }>('ExpoProximity', 'PreciseLocationButtonView')
  : undefined;

const NOTE_LIMIT = 500;
const SUBSCRIPTION = 'outlink-location-notes';
const noteTopic = (hash: string) => `${SUBSCRIPTION}-${hash}`;

export default function LocationNotesScreen() {
  const { t } = useTranslation();
  const top = useScreenHeaderClearance();
  const [hash, setHash] = useState('');
  const [notes, setNotes] = useState<Event[]>([]);
  const [draft, setDraft] = useState('');
  const [connected, setConnected] = useState(0);
  const [locating, setLocating] = useState(false);
  const [locationFailed, setLocationFailed] = useState(false);
  const [posting, setPosting] = useState(false);
  const [postFailed, setPostFailed] = useState(false);
  const request = useRef(0);
  const sending = useRef(false);
  const transport = useRef<{ session: GeohashSession; key: Uint8Array }>(undefined);

  async function locate(fromButton = false) {
    const current = ++request.current;
    setLocating(true);
    setLocationFailed(false);
    try {
      const { latitude, longitude } = await platform.location.currentCoordinates(fromButton ? 'location-button' : 'precise');
      if (current === request.current) setHash(encodeGeohash(latitude, longitude, 8));
    } catch {
      if (current === request.current) setLocationFailed(true);
    } finally {
      if (current === request.current) setLocating(false);
    }
  }

  useEffect(() => {
    if (!PreciseLocationButton) void locate();
    return () => { ++request.current; };
  }, []);

  function addNote(event: Event) {
    setNotes(previous => previous.some(note => note.id === event.id) ? previous :
      [event, ...previous].sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id)).slice(0, 100));
  }

  useEffect(() => {
    if (!hash) return;
    let closed = false;
    const topic = noteTopic(hash);
    void (async () => {
      await blockedUsers.restore();
      const key = await privateNostrKey(`location-notes/${hash}`);
      if (closed) { key.fill(0); return; }
      const session = new GeohashSession(hash, key, 'Outlink', areaRelays(hash), {
        message() {}, delivery() {}, presence() {}, error() {}, connection: setConnected,
      }, undefined, {
        subscription: SUBSCRIPTION,
        filters: () => [{ kinds: [1], '#t': [topic], limit: 100 }],
        event(value) {
          if (closed || !value || typeof value !== 'object' || !validateEvent(value)) return;
          const event = value as Event;
          if (event.kind !== 1 || !event.content.trim() || event.content.length > NOTE_LIMIT ||
              event.created_at > Math.floor(Date.now() / 1000) + 60 ||
              !event.tags.some(tag => tag[0] === 't' && tag[1] === topic) ||
              blockedUsers.has(`nostr:${event.pubkey}`) || getEventHash(event) !== event.id || !verifyEvent(event)) return;
          addNote(event);
        },
      });
      transport.current = { session, key };
      session.start();
    })().catch(() => { if (!closed) setConnected(0); });
    return () => {
      closed = true;
      const current = transport.current;
      transport.current = undefined;
      current?.session.stop();
    };
  }, [hash]);

  async function post() {
    const current = transport.current;
    const content = draft.trim();
    if (!current || sending.current || !connected || !content || content.length > NOTE_LIMIT) return;
    sending.current = true;
    setPosting(true);
    setPostFailed(false);
    try {
      const event = finalizeEvent({
        kind: 1, content, created_at: Math.floor(Date.now() / 1000),
        tags: [['t', noteTopic(hash)], ['g', hash]],
      }, current.key);
      await current.session.publish(event);
      if (transport.current === current) {
        addNote(event);
        setDraft('');
      }
    } catch {
      if (transport.current === current) setPostFailed(true);
    } finally {
      sending.current = false;
      if (transport.current === current) setPosting(false);
    }
  }

  return <AppScreen edges={['bottom']}>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{
      paddingTop: top, paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, gap: spacing.md,
    }}>
      <AppText tone="muted">{t('mobile.location_notes_public')}</AppText>
      {!hash && <>
        {locating && <AppText accessibilityLiveRegion="polite">{t('mobile.location_notes_locating')}</AppText>}
        {locationFailed && <AppText tone="danger" accessibilityLiveRegion="polite">{t('mobile.location_notes_location_failed')}</AppText>}
        {PreciseLocationButton
          ? <PreciseLocationButton style={{ width: 52, height: 52 }} onLocationPermission={({ nativeEvent }) => {
            if (locating) return;
            if (nativeEvent.granted) void locate(true);
            else setLocationFailed(true);
          }} />
          : locationFailed && <AppButton label={t('mobile.location_notes_retry')} onPress={() => void locate()} />}
      </>}
      {!!hash && <>
        <AppText variant="title" selectable>#{hash}</AppText>
        <AppInput label={t('mobile.location_notes_input')} value={draft} onChangeText={setDraft}
          editable={!posting} multiline maxLength={NOTE_LIMIT} />
        <AppButton label={t('mobile.location_notes_post')} disabled={!connected || !draft.trim()}
          loading={posting} onPress={() => void post()} />
        {postFailed && <AppText tone="danger" accessibilityLiveRegion="polite">{t('mobile.location_notes_publish_failed')}</AppText>}
        {!connected && <AppText tone="muted">{t('mobile.location_notes_connecting')}</AppText>}
        {!!connected && !notes.length && <AppText tone="muted">{t('mobile.location_notes_empty')}</AppText>}
        {notes.map(note => <AppText key={note.id} selectable>{note.content}</AppText>)}
      </>}
    </ScrollView>
    <ScreenHeader title={t('mobile.location_notes')} />
  </AppScreen>;
}
