import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';
import type { WatchCommandEvent, WatchPort } from '../ports/watch';

type NativeCommand = { requestId: string; nodeId: string; path: string; data: string };
type NativeAvailability = { available: boolean };
type NativeSubscription = { remove(): void };
type ExpoWearModule = {
  publishSnapshotAsync(json: string): Promise<void>;
  sendEventAsync(json: string): Promise<void>;
  wipeAsync(json: string): Promise<void>;
  clearAsync(): Promise<void>;
  nodesAsync(): Promise<number>;
  respondAsync(requestId: string, json: string): Promise<void>;
  addListener(event: 'onCommand', listener: (event: NativeCommand) => void): NativeSubscription;
  addListener(event: 'onAvailability', listener: (event: NativeAvailability) => void): NativeSubscription;
};

/** Absent in Expo Go, iOS and dev clients built before the module was added. */
const native = Platform.OS === 'android' ? requireOptionalNativeModule<ExpoWearModule>('ExpoWear') : null;

const noop = async () => {};

export const watchAdapter: WatchPort = native ? {
  supported: () => true,
  async available() { return (await native.nodesAsync().catch(() => 0)) > 0; },
  publish: json => native.publishSnapshotAsync(json),
  send: json => native.sendEventAsync(json),
  wipe: json => native.wipeAsync(json),
  clear: () => native.clearAsync(),
  respond: (requestId, body) => native.respondAsync(requestId, body),
  onCommand(listener: (event: WatchCommandEvent) => void) {
    const subscription = native.addListener('onCommand', listener);
    return () => subscription.remove();
  },
  onAvailability(listener) {
    const subscription = native.addListener('onAvailability', event => listener(event.available));
    return () => subscription.remove();
  },
} : {
  supported: () => false,
  available: async () => false,
  publish: noop, send: noop, wipe: noop, clear: noop, respond: noop,
  onCommand: () => () => {},
  onAvailability: () => () => {},
};
