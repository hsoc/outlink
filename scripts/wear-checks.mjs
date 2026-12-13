import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { appVersion, assertWearVersion, wearVersionCode } from './wear-version.mjs';

const read = path => readFile(path, 'utf8');

function numeric(expression, label) {
  const cleaned = String(expression).trim().replace(/_/g, '').replace(/L\b/g, '');
  assert.match(cleaned, /^[\d\s*+()]+$/, `Unexpected numeric expression for ${label}: ${expression}`);
  return Function(`"use strict"; return (${cleaned});`)();
}

function tsConstant(source, name, label = name) {
  const match = new RegExp(`export const ${name}\\s*=\\s*([^;]+);`).exec(source);
  assert.ok(match, `Missing ${name} in TypeScript source`);
  return match[1].trim();
}

function tsNumber(source, name) { return numeric(tsConstant(source, name), name); }

function tsString(source, name) {
  const value = tsConstant(source, name);
  const match = /^'([^']*)'$/.exec(value) ?? /^"([^"]*)"$/.exec(value);
  assert.ok(match, `Expected a string literal for ${name}: ${value}`);
  return match[1];
}

function kotlinConstant(source, name) {
  const match = new RegExp(`const val ${name}\\s*=\\s*([^\\n]+)`).exec(source);
  assert.ok(match, `Missing Kotlin constant ${name}`);
  return match[1].trim();
}

function kotlinNumber(source, name) { return numeric(kotlinConstant(source, name), name); }

function kotlinString(source, name) {
  const value = kotlinConstant(source, name);
  const match = /^"([^"]*)"$/.exec(value);
  assert.ok(match, `Expected a string literal for Kotlin ${name}: ${value}`);
  return match[1];
}

test('the Wear version mirrors app.json in a disjoint versionCode namespace', async () => {
  assert.equal(wearVersionCode('1.0.0'), 360_010_000);
  assert.equal(wearVersionCode('1.1.20'), 360_010_120);
  assert.throws(() => wearVersionCode('1.100.0'), /0-99/);
  const app = JSON.parse(await read('app.json'));
  const expected = await assertWearVersion();
  assert.deepEqual(expected, await appVersion());
  assert.equal(expected.versionName, app.expo.version);
  assert.notEqual(Number(app.expo.android.versionCode), expected.versionCode, 'watch and phone versionCodes must never collide');
});

test('the watch is a non-standalone Wear application that shares the phone listing', async () => {
  const app = JSON.parse(await read('app.json')).expo;
  const gradle = await read('wear/app/build.gradle.kts');
  assert.match(gradle, /applicationId = "io\.github\.hsoc\.outlink"/);
  assert.equal(app.android.package, 'io.github.hsoc.outlink');
  assert.match(gradle, /minSdk = 30\b/);
  assert.match(gradle, /targetSdk = 37\b/);
  assert.match(gradle, /compileSdk = 37\b/);

  const manifest = await read('wear/app/src/main/AndroidManifest.xml');
  assert.match(manifest, /android:name="android\.hardware\.type\.watch"/);
  assert.match(manifest, /android:required="true"/);
  assert.match(manifest, /com\.google\.android\.wearable\.standalone"\s*\n?\s*android:value="false"/);
  const permissions = [...manifest.matchAll(/<uses-permission android:name="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(permissions, ['android.permission.POST_NOTIFICATIONS']);
  assert.ok(!manifest.includes('android.permission.INTERNET'), 'the watch never opens a network transport');
});

test('the phone app does not require watch hardware and owns its own version counters', async () => {
  const appConfig = await read('app.json');
  assert.ok(!appConfig.includes('android.hardware.type.watch'));
  const moduleManifest = await read('modules/expo-wear/android/src/main/AndroidManifest.xml');
  assert.ok(!moduleManifest.includes('uses-feature'));
  const app = JSON.parse(appConfig).expo;
  assert.equal(typeof app.android.versionCode, 'number');
  assert.ok(app.android.versionCode > 0);
});

test('the phone and watch protocol constants stay in lockstep', async () => {
  const limits = await read('src/services/watch/limits.ts');
  const types = await read('src/services/watch/types.ts');
  const redact = await read('src/services/watch/redact.ts');
  const retention = await read('src/lib/message-retention.ts');
  const protocol = await read('wear/app/src/main/java/io/github/hsoc/outlink/wear/Protocol.kt');

  for (const name of [
    'WATCH_MAX_CONVERSATIONS', 'WATCH_MAX_THREAD_MESSAGES', 'WATCH_MAX_THREAD_BYTES',
    'WATCH_MAX_SNAPSHOT_BYTES', 'WATCH_MAX_REPLY_BYTES', 'WATCH_MAX_COMMAND_BYTES',
    'WATCH_MAX_COMMANDS_PER_MINUTE', 'WATCH_MAX_COMMANDS_IN_FLIGHT', 'WATCH_DEDUPE_MS',
  ]) {
    const kotlinName = name.replace(/^WATCH_/, '');
    assert.equal(kotlinNumber(protocol, kotlinName), tsNumber(limits, name), name);
  }

  assert.equal(kotlinNumber(protocol, 'SCHEMA'), tsNumber(types, 'WATCH_SCHEMA'));
  for (const [kotlinName, tsName] of [
    ['SNAPSHOT_PATH', 'WATCH_SNAPSHOT_PATH'], ['EVENT_PATH', 'WATCH_EVENT_PATH'],
    ['RPC_PATH', 'WATCH_RPC_PATH'], ['WIPE_PATH', 'WATCH_WIPE_PATH'],
    ['PHONE_CAPABILITY', 'WATCH_PHONE_CAPABILITY'], ['WATCH_CAPABILITY', 'WATCH_WATCH_CAPABILITY'],
  ]) {
    assert.equal(kotlinString(protocol, kotlinName), tsString(types, tsName), tsName);
  }

  assert.equal(kotlinNumber(protocol, 'PREVIEW_LIMIT'), tsNumber(redact, 'WATCH_PREVIEW_LIMIT'));
  assert.equal(kotlinNumber(protocol, 'TEXT_LIMIT'), tsNumber(redact, 'WATCH_TEXT_LIMIT'));
  assert.equal(kotlinString(protocol, 'CASHU_PLACEHOLDER'), tsString(redact, 'WATCH_CASHU_PLACEHOLDER'));
  assert.equal(kotlinString(protocol, 'ATTACHMENT_PLACEHOLDER'), tsString(redact, 'WATCH_ATTACHMENT_PLACEHOLDER'));
  assert.equal(kotlinNumber(protocol, 'MESSAGE_LIFETIME_MS'), tsNumber(retention, 'MESSAGE_LIFETIME_MS'));
});

test('the phone advertises watch capability and answers RPC while the watch is discoverable', async () => {
  const phoneCapabilities = await read('modules/expo-wear/android/src/main/res/values/wear.xml');
  assert.match(phoneCapabilities, /<item>outlink_phone<\/item>/);
  const watchCapabilities = await read('wear/app/src/main/res/values/wear.xml');
  assert.match(watchCapabilities, /<item>outlink_watch<\/item>/);

  const phoneManifest = await read('modules/expo-wear/android/src/main/AndroidManifest.xml');
  assert.match(phoneManifest, /com\.google\.android\.gms\.wearable\.REQUEST_RECEIVED/);
  assert.match(phoneManifest, /android:pathPrefix="\/outlink"/);
  assert.match(phoneManifest, /WearListenerService/);

  const watchManifest = await read('wear/app/src/main/AndroidManifest.xml');
  assert.match(watchManifest, /com\.google\.android\.gms\.wearable\.MESSAGE_RECEIVED/);
  assert.match(watchManifest, /com\.google\.android\.gms\.wearable\.DATA_CHANGED/);
  assert.match(watchManifest, /android:pathPrefix="\/outlink"/);
});

test('the watch stays a mirror: no transports, keys, Firebase or serialization frameworks', async () => {
  const sources = [];
  for (const file of await readdir('wear/app/src/main/java/io/github/hsoc/outlink/wear', { recursive: true })) {
    if (file.endsWith('.kt')) sources.push(await read(`wear/app/src/main/java/io/github/hsoc/outlink/wear/${file}`));
  }
  assert.ok(sources.length > 10);
  for (const source of sources) {
    for (const line of source.split('\n').filter(line => line.startsWith('import '))) {
      assert.ok(!/firebase|expo|kotlinx\.serialization|nostr|cashu/i.test(line), `watch import must stay self-contained: ${line}`);
    }
  }
  const gradle = await read('wear/app/build.gradle.kts');
  assert.ok(!/firebase|expo|nostr|cashu/i.test(gradle));
  const store = await read('wear/app/src/main/java/io/github/hsoc/outlink/wear/data/WatchStore.kt');
  for (const key of ['messages', 'thread', 'snapshot', 'content']) {
    assert.ok(!new RegExp(`${key}PreferencesKey`, 'i').test(store), `watch storage must not persist ${key}`);
  }
  const bridge = await read('src/services/watch/bridge.ts');
  assert.match(bridge, /sendToConversation/);
  const commands = await read('src/services/watch/commands.ts');
  assert.match(commands, /CASHU/);
  assert.match(commands, /GROUP_COMMAND/);
});

test('the watch Gradle project is tracked separately and aligned with the React Native toolchain', async () => {
  const catalog = await read('node_modules/@react-native/gradle-plugin/gradle/libs.versions.toml');
  const version = name => catalog.match(new RegExp(`^${name} = "([^"\\n]+)"`, 'm'))?.[1];
  const agp = version('agp'), kotlin = version('kotlin');
  assert.match(agp, /^9\./);
  assert.ok(kotlin.startsWith('2.2.'));

  const wearRoot = await read('wear/build.gradle.kts');
  const wearAgp = /id\("com\.android\.application"\) version "([^"]+)"/.exec(wearRoot)?.[1];
  assert.match(wearAgp ?? '', /^9\./, 'the watch uses AGP 9');
  assert.ok(wearRoot.includes(`id("org.jetbrains.kotlin.plugin.compose") version "${kotlin}"`));
  assert.ok(!wearRoot.includes('org.jetbrains.kotlin.android'));

  assert.match(await read('wear/settings.gradle.kts'), /rootProject\.name = "OutlinkWear"/);
  assert.match(await read('wear/gradle/wrapper/gradle-wrapper.properties'), /gradle-9\.3\.1-bin\.zip/);
  assert.match(await read('wear/gradle.properties'), /android\.useAndroidX=true/);
  assert.ok(!(await read('wear/gradle.properties')).includes('android.builtInKotlin=false'));
  assert.ok(!/kotlinx\.serialization/.test(await read('wear/app/build.gradle.kts')));
});

test('the committed wrapper jar matches the official Gradle distribution', async () => {
  // Published checksums for Gradle 9.3.1:
  // https://services.gradle.org/distributions/gradle-9.3.1-bin.zip.sha256
  // https://raw.githubusercontent.com/gradle/gradle/v9.3.1/gradle/wrapper/gradle-wrapper.jar
  const wrapper = await readFile('wear/gradle/wrapper/gradle-wrapper.jar');
  assert.equal(
    createHash('sha256').update(wrapper).digest('hex'),
    'b3a875ddc1f044746e1b1a55f645584505f4a10438c1afea9f15e92a7c42ec13',
    'the committed wrapper jar must match the official Gradle 9.3.1 wrapper',
  );
  const properties = await read('wear/gradle/wrapper/gradle-wrapper.properties');
  assert.match(properties, /distributionSha256Sum=b266d5ff6b90eada6dc3b20cb090e3731302e553a27c5d3e4df1f0d76beaff06/);
});

test('pull requests build both form factors without secrets', async () => {
  const pr = await read('.github/workflows/pr-build.yml');
  assert.match(pr, /pull_request:/);
  assert.doesNotMatch(
    pr,
    /\$\{\{[^}]*\bsecrets\./,
    'PR build expressions must never reference repository secrets',
  );
  assert.match(pr, /npm run android:apk/);
  assert.match(pr, /npm run wear:build/);
  const script = await read('scripts/wear-android-build.mjs');
  assert.match(script, /:app:testDebugUnitTest/);
  assert.match(script, /:app:assembleRelease/);
});

test('the Wear companion does not gate phone releases', async () => {
  const build = await read('.github/workflows/build.yml');
  assert.doesNotMatch(build, /needs: \[android, android-smoke, wear\]/);
  assert.doesNotMatch(build, /Outlink-wear\.aab/);
  const wear = await read('.github/workflows/wear.yml');
  assert.match(wear, /npm run wear:build/);
});

test('mirrored phone alerts are kept local so the watch never buzzes twice', async () => {
  const adapter = await read('src/platform/expo/mention-notifications.ts');
  assert.match(adapter, /outlinkLocalOnly/);
  const patch = await read('patches/expo-notifications+57.0.23.patch');
  assert.match(patch, /setLocalOnly\(true\)/);
  assert.match(patch, /outlinkLocalOnly/);
  const notifications = await read('wear/app/src/main/java/io/github/hsoc/outlink/wear/notifications/WatchNotifications.kt');
  assert.match(notifications, /setLocalOnly\(true\)/);
  // A locked watch must hide previews on the lock screen.
  assert.match(notifications, /VISIBILITY_PRIVATE/);
  assert.match(notifications, /lockscreenVisibility = Notification\.VISIBILITY_PRIVATE/);
});

test('the watch ships its own third-party notices', async () => {
  const notice = await read('wear/app/src/main/assets/NOTICE');
  assert.match(notice, /AndroidX/);
  assert.match(notice, /Apache License/);
  assert.match(notice, /play-services-wearable/);
  const screen = await read('wear/app/src/main/java/io/github/hsoc/outlink/wear/ui/LicensesScreen.kt');
  assert.match(screen, /assets\.open\("NOTICE"\)/);
});
