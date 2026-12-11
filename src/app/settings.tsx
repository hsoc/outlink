import { conversationActivity } from '@/services/mentions/conversation-activity';
import { nearbyAlerts } from '@/services/mentions/nearby-alerts';
import { configurePrivateInternet } from '@/services/preferences/internet-private';
import { blockedUsers, blockedUsersStore } from '@/services/moderation/blocked-users';
import { privateMessageAlerts } from '@/services/mentions/private-messages';
import { mentionService } from '@/services/mentions/mentions';
import { watchBridge } from '@/services/watch/bridge';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { NetworkSettings } from '@/components/bitchat/NetworkSettings';
import { panicWipe } from '@/services/bitchat/panic';
import { restoreWorkspace, workspaceStore } from '@/services/history/workspace';
import { clearHistory } from '@/services/history/history';
import { bitchatService } from '@/services/bitchat/bitchat.service';
import { geohashService } from '@/services/geohash/geohash.service';
import { router, useFocusEffect } from 'expo-router';
import { Keyboard, ScrollView, Switch, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { platform } from '@/platform';
import { AppScreen } from '@/components/common/AppScreen';
import { AppText } from '@/components/common/AppText';
import { AppInput } from '@/components/common/AppInput';
import { ensureNickname, saveNickname, validateNickname } from '@/services/preferences/nickname';
import { AppButton } from '@/components/common/AppButton';
import { ScreenHeader, useScreenHeaderClearance } from '@/components/common/ScreenHeader';
import { useThemeStore } from '@/stores/theme.store';
import { spacing, useThemeColors, ACCENT_KEYS } from '@/theme';
export default function Settings() {
  const colors = useThemeColors();
  const [name, setName] = useState(''), [savedName, setSavedName] = useState(''), [nameReady, setNameReady] = useState(false), [nameSaved, setNameSaved] = useState(false);
  const edits = useRef(0), saving = useRef(false), nameRef = useRef('');
  const [savingName, setSavingName] = useState(false);
  const [mentions, setMentions] = useState(false), [mentionBusy, setMentionBusy] = useState(false), [mentionError, setMentionError] = useState(false);
  const [privateAlertsReady, setPrivateAlertsReady] = useState(false);
  const [privateAlerts, setPrivateAlerts] = useState(false), [privateAlertBusy, setPrivateAlertBusy] = useState(false), [privateAlertError, setPrivateAlertError] = useState(false);
  const [allNearby, setAllNearby] = useState(false), [nearbyReady, setNearbyReady] = useState(false), [nearbyBusy, setNearbyBusy] = useState(false), [nearbyError, setNearbyError] = useState(false);
  const [watchEnabled, setWatchEnabled] = useState(false), [watchReady, setWatchReady] = useState(false), [watchBusy, setWatchBusy] = useState(false), [watchError, setWatchError] = useState(false);
  const [backgroundBusy, setBackgroundBusy] = useState(false);
  const blocks = useStore(blockedUsersStore, s => s.users);
  const blockRows = useMemo(() => [...new Map(blocks.map(entry => [entry.group ?? entry.key, entry])).values()], [blocks]);
  const workspace = useStore(workspaceStore);
  const [erased, setErased] = useState(false), [networkBusy, setNetworkBusy] = useState(false);
  const [clearing, setClearing] = useState(false), [failed, setFailed] = useState(false);
  const [donationError, setDonationError] = useState(false), [donationCopied, setDonationCopied] = useState(false);
  useFocusEffect(useCallback(() => {
    let alive = true; const revision = edits.current;
    void ensureNickname().then(value => {
      if (alive) {
        if (revision === edits.current) { nameRef.current = value; setName(value); setSavedName(value); }
        setNameReady(true);
      }
    }).catch(() => { if (alive) setFailed(true); });
    setPrivateAlertsReady(false); setNearbyReady(false);
    void nearbyAlerts.enabled().then(value => { if (alive) { setAllNearby(value); setNearbyReady(true); } }).catch(() => { if (alive) setNearbyError(true); });
    void blockedUsers.restore().catch(() => { if (alive) setFailed(true); });
    void privateMessageAlerts.enabled().then(enabled => { if (alive) { setPrivateAlerts(enabled); setPrivateAlertsReady(true); } }).catch(() => { if (alive) setPrivateAlertError(true); });
    void mentionService.enabled().then(enabled => { if (alive) setMentions(enabled); }).catch(() => { if (alive) setMentionError(true); });
    void watchBridge.enabled().then(enabled => { if (alive) { setWatchEnabled(enabled && platform.watch.supported()); setWatchReady(true); } }).catch(() => { if (alive) setWatchError(true); });
    return () => { alive = false; };
  }, [setFailed]));
  useEffect(() => { void restoreWorkspace().catch(() => setFailed(true)); }, []);
  const { t } = useTranslation(), top = useScreenHeaderClearance();
  const preference = useThemeStore(s => s.preference), accent = useThemeStore(s => s.accent);
  const nameSaveDisabled = !nameReady || clearing || !name.trim() || new TextEncoder().encode(name.trim()).length > 64 || name.trim() === savedName;
  async function saveName() {
    if (!nameReady || clearing || saving.current) return;
    let input: string;
    try { input = validateNickname(nameRef.current); } catch { setFailed(true); return; }
    if (input === savedName) { nameRef.current = input; setName(input); setNameSaved(true); Keyboard.dismiss(); return; }
    saving.current = true; ++edits.current; setSavingName(true); Keyboard.dismiss();
    setClearing(true); setFailed(false); setNameSaved(false);
    try {
      const value = await saveNickname(input);
      bitchatService.rename(value); geohashService.rename(value);
      nameRef.current = value; setName(value); setSavedName(value); setNameSaved(true);
      Keyboard.dismiss();
    } catch { setFailed(true); } finally { saving.current = false; setSavingName(false); setClearing(false); }
  }
  return <AppScreen edges={['bottom']}><ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: spacing.lg, paddingTop: top, gap: spacing.lg }}>
    <AppInput label={t('mobile.nickname_label')} value={name} maxLength={32} editable={nameReady && !clearing}
      returnKeyType="done" onSubmitEditing={event => { nameRef.current = event.nativeEvent.text; void saveName(); }}
      onChangeText={value => { ++edits.current; nameRef.current = value; setName(value); setNameSaved(false); }} />
    <AppText variant="caption" tone="muted">{t('mobile.nickname_hint')}</AppText>
    <AppButton label={t('common.save')} variant="secondary" loading={savingName} disabled={nameSaveDisabled}
      onPress={() => void saveName()} />
    {nameSaved && <AppText variant="caption" tone="muted" accessibilityLiveRegion="polite">{t('mobile.name_saved')}</AppText>}
    <View style={{ gap: spacing.sm }}>
      <AppText variant="subtitle">{t('mobile.mention_notifications')}</AppText>
      <Switch accessibilityLabel={t('mobile.mention_notifications')} value={mentions}
        disabled={!nameReady || mentionBusy || clearing || networkBusy} trackColor={{ false: colors.surfaceMuted, true: colors.accent }}
        onValueChange={enabled => void (async () => {
          setMentionBusy(true); setMentionError(false);
          try { if (await mentionService.configure(enabled)) setMentions(enabled); else setMentionError(true); }
          catch { setMentionError(true); } finally { setMentionBusy(false); }
        })()} />
      <AppText variant="caption" tone="muted">{t('mobile.mention_hint')}</AppText>
      {mentionError && <AppText variant="caption" tone="danger">{t('mobile.mention_permission_error')}</AppText>}
    </View>
    <View style={{ gap: spacing.sm }}>
      <AppText variant="subtitle">{t('mobile.private_message_notifications')}</AppText>
      <Switch accessibilityLabel={t('mobile.private_message_notifications')} value={privateAlerts}
        disabled={!privateAlertsReady || privateAlertBusy || clearing} trackColor={{ false: colors.surfaceMuted, true: colors.accent }}
        onValueChange={enabled => void (async () => {
          setPrivateAlertBusy(true); setPrivateAlertError(false);
          try { if (await privateMessageAlerts.configure(enabled)) setPrivateAlerts(enabled); else setPrivateAlertError(true); }
          catch { setPrivateAlertError(true); } finally { setPrivateAlertBusy(false); }
        })()} />
      <AppText variant="caption" tone="muted">{t('mobile.private_message_notification_hint')}</AppText>
      {privateAlertError && <AppText tone="danger">{t('mobile.mention_permission_error')}</AppText>}
    </View>
    {blockRows.length > 0 && <View style={{ gap: spacing.sm }}>
      <AppText variant="subtitle">{t('mobile.blocked_users')}</AppText>
      {blockRows.map(entry => <AppButton key={entry.key} variant="text" disabled={clearing}
        label={t('mobile.unblock_user', { name: entry.name })}
        onPress={() => { setClearing(true); void blockedUsers.set(blocks.filter(user => (user.group ?? user.key) === (entry.group ?? entry.key)).map(user => user.key), entry.name, false).catch(() => setFailed(true)).finally(() => setClearing(false)); }} />)}
    </View>}
    <View style={{ gap: spacing.sm }}>
      <AppText variant="subtitle">{t('mobile.background_connectivity')}</AppText>
      <Switch accessibilityLabel={t('mobile.background_connectivity')}
        accessibilityHint={t(platform.backgroundConnectivity.supported() ? 'mobile.background_hint' : 'mobile.background_unavailable')}
        value={workspace.keepBackground && platform.backgroundConnectivity.supported()}
        disabled={!workspace.ready || !platform.backgroundConnectivity.supported() || backgroundBusy || clearing || networkBusy}
        trackColor={{ false: colors.surfaceMuted, true: colors.accent }}
        onValueChange={enabled => void (async () => {
          setBackgroundBusy(true); workspaceStore.setState({ backgroundError: false });
          try {
            if (enabled && !await platform.backgroundConnectivity.requestPermission()) {
              workspaceStore.setState({ keepBackground: false, backgroundError: true }); return;
            }
            workspaceStore.setState({ keepBackground: enabled });
          } catch { workspaceStore.setState({ keepBackground: false, backgroundError: true }); }
          finally { setBackgroundBusy(false); }
        })()} />
      <AppText variant="caption" tone="muted">{t(platform.backgroundConnectivity.supported() ? 'mobile.background_hint' : 'mobile.background_unavailable')}</AppText>
      {workspace.backgroundError && <AppText variant="caption" tone="danger">{t('mobile.background_failed')}</AppText>}
    </View>
    <View style={{ gap: spacing.sm }}>
      <AppText variant="subtitle">{t('mobile.watch_companion')}</AppText>
      <Switch accessibilityLabel={t('mobile.watch_companion')}
        accessibilityHint={t(platform.watch.supported() ? 'mobile.watch_companion_hint' : 'mobile.watch_unavailable')}
        value={watchEnabled} disabled={!watchReady || !platform.watch.supported() || watchBusy || clearing || networkBusy}
        trackColor={{ false: colors.surfaceMuted, true: colors.accent }} onValueChange={enabled => void (async () => {
          setWatchBusy(true); setWatchError(false);
          try { if (await watchBridge.configure(enabled)) setWatchEnabled(enabled); else setWatchError(true); }
          catch { setWatchError(true); } finally { setWatchBusy(false); }
        })()} />
      <AppText variant="caption" tone="muted">{t(platform.watch.supported() ? 'mobile.watch_companion_hint' : 'mobile.watch_unavailable')}</AppText>
      {watchError && <AppText variant="caption" tone="danger">{t('mobile.failed')}</AppText>}
    </View>
    <View style={{ gap: spacing.sm }}>
      <AppText variant="subtitle">{t('mobile.nearby_notifications')}</AppText>
      <Switch accessibilityLabel={t('mobile.nearby_notifications')} value={allNearby}
        disabled={!nearbyReady || !workspace.keepBackground || !platform.backgroundConnectivity.supported() || nearbyBusy || clearing || backgroundBusy}
        trackColor={{ false: colors.surfaceMuted, true: colors.accent }} onValueChange={enabled => void (async () => {
          setNearbyBusy(true); setNearbyError(false);
          try { if (await nearbyAlerts.configure(enabled)) setAllNearby(enabled); else setNearbyError(true); }
          catch { setNearbyError(true); } finally { setNearbyBusy(false); }
        })()} />
      <AppText variant="caption" tone="muted">{t('mobile.nearby_notifications_hint')}</AppText>
      {nearbyError && <AppText variant="caption" tone="danger">{t('mobile.mention_permission_error')}</AppText>}
    </View>
    <AppText variant="subtitle">{t('mobile.appearance')}</AppText>
    <View style={{ flexDirection: 'row', gap: spacing.sm }}>{(['system','light','dark'] as const).map(value => <AppButton key={value}
      label={t(`mobile.${value}`)} variant="secondary" fullWidth={false} selected={preference === value} onPress={() => useThemeStore.getState().setPreference(value)} />)}</View>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>{ACCENT_KEYS.map(value => <AppButton key={value} label={t(`appearance.colors.${value}`)} variant="secondary"
      fullWidth={false} selected={accent === value} onPress={() => useThemeStore.getState().setAccent(value)} />)}</View>
    <AppButton label={t('mobile.contacts')} variant="secondary" disabled={clearing || networkBusy || backgroundBusy} onPress={() => router.push('/contacts')} />
    <AppButton label={t('cashu.title')} variant="secondary" disabled={clearing} onPress={() => router.push('/payments')} />
    <NetworkSettings disabled={clearing} onBusyChange={setNetworkBusy} />
    <AppText variant="subtitle">{t('mobile.internet_private')}</AppText>
    <AppText tone="muted">{t('mobile.internet_private_hint')}</AppText>
    <AppButton label={t(workspace.internet ? 'mobile.disable' : 'mobile.enable')} variant="secondary" disabled={clearing || networkBusy || !workspace.ready} onPress={() => void (async () => {
      setClearing(true); setFailed(false);
      try { await configurePrivateInternet(!workspace.internet); }
      catch { setFailed(true); } finally { setClearing(false); }
    })()} />
    <AppText tone="muted">{t('mobile.storage_note')}</AppText>
    <AppButton label={t('mobile.clear_history')} variant="secondary" disabled={clearing || networkBusy} onPress={() => void (async () => {
      if (!await platform.confirmationDialog.confirm(t('mobile.clear_history'), t('mobile.clear_confirm'), t('mobile.cancel'), t('mobile.clear_history'))) return;
      setClearing(true); setFailed(false);
      bitchatService.clearMessages(); geohashService.clearMessages(); conversationActivity.clearUnread();
      workspaceStore.setState({ drafts: {} });
      try { await clearHistory(); } catch { setFailed(true); } finally { setClearing(false); }
    })()} />
    <AppText variant="caption" tone="muted">{t('mobile.queue_retention_note')}</AppText>
    <AppButton label={t('mobile.wipe_identity')} variant="secondary" disabled={clearing || networkBusy} onPress={() => void (async () => {
      if (!await platform.confirmationDialog.confirm(t('mobile.wipe_identity'), t('mobile.wipe_confirm'), t('mobile.cancel'), t('mobile.wipe_identity'))) return;
      setClearing(true); setFailed(false);
      try { await panicWipe(); const fresh = await ensureNickname(); nameRef.current = fresh; ++edits.current; setName(fresh); setSavedName(fresh); setNameSaved(false); setMentions(false); setPrivateAlerts(false); setAllNearby(false); setErased(true); } catch { setFailed(true); } finally { setClearing(false); }
    })()} />
    <AppText variant="caption" tone="muted">{t('mobile.quick_erase_settings')}</AppText>
    {erased && <AppText tone="muted">{t('mobile.wipe_done')}</AppText>}
    {failed && <AppText tone="danger">{t('mobile.failed')}</AppText>}
    <View style={{ gap: spacing.sm }}>
      <AppText variant="subtitle">{t('mobile.support_outlink')}</AppText>
      <AppText variant="caption" tone="muted">{t('mobile.donation_hint')}</AppText>
      <AppButton label={t('mobile.donate_lightning')} variant="secondary" onPress={() => void (async () => {
        setDonationError(false);
        if (!await platform.urlOpener.openExternalUrl('https://coinos.io/hsoc')) setDonationError(true);
      })()} />
      <AppText variant="caption" tone="muted">hsoc@coinos.io</AppText>
      <AppButton label={t('mobile.copy_lightning_address')} variant="text" onPress={() => void (async () => {
        try { await platform.clipboard.writeText('hsoc@coinos.io'); setDonationCopied(true); setDonationError(false); }
        catch { setDonationError(true); }
      })()} />
      {donationCopied && <AppText variant="caption" tone="muted" accessibilityLiveRegion="polite">{t('mobile.donation_copied')}</AppText>}
      {donationError && <AppText variant="caption" tone="danger">{t('mobile.donation_error')}</AppText>}
    </View>
    <AppButton label={t('mobile.source')} variant="text" onPress={() => void platform.urlOpener.openExternalUrl('https://github.com/hsoc/outlink')} />
    <AppButton label={t('mobile.licenses')} variant="text" onPress={() => router.push('/licenses')} />
  </ScrollView><ScreenHeader title={t('mobile.settings')} /></AppScreen>;
}
