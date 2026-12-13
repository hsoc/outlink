export interface MentionNotificationsPort {
  requestPermission(channelName: string, kind?: 'private' | 'nearby'): Promise<boolean>;
  /**
   * Recheck the optional eligibility guard after native permission/channel awaits.
   * `localOnly` keeps Android from bridging the phone notification when the Wear
   * companion posts its own richer alert.
   */
  show(alert: { id: string; title: string; body: string; channelName: string; kind?: 'private' | 'nearby'; localOnly?: boolean }, shouldShow?: () => boolean): Promise<void>;
  clear(kind?: 'private' | 'nearby'): Promise<void>;
}
