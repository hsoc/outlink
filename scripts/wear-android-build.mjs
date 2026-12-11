import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { androidGradleArguments, runAndroidGradle } from './android-gradle.mjs';
import { signingMode, verifyAndroidApk, writeAndroidKeystore } from './release-signing.mjs';
import { syncWearVersion } from './wear-version.mjs';

/** Java properties escaping for the temporary signing file. */
const property = value => String(value).replace(/\\/g, '\\\\').replace(/([=:])/g, '\\$1');

const signing = signingMode('android');
const version = await syncWearVersion();
console.log(`Wear build ${version.versionName} (${version.versionCode}), signing: ${signing}.`);

mkdirSync('release', { recursive: true });
const temporary = signing === 'signed' ? mkdtempSync(join(tmpdir(), 'outlink-wear-signing-')) : undefined;

try {
  const tasks = [':app:testReleaseUnitTest', ':app:assembleRelease', ...(signing === 'signed' ? [':app:bundleRelease'] : [])];
  const arguments_ = [`-PwearTesting=${signing === 'testing'}`];
  if (temporary) {
    const keyPath = writeAndroidKeystore(temporary);
    const properties = join(temporary, 'signing.properties');
    writeFileSync(properties, [
      `storeFile=${property(keyPath)}`,
      `storePassword=${property(process.env.ANDROID_KEYSTORE_PASSWORD)}`,
      `keyAlias=${property(process.env.ANDROID_KEY_ALIAS)}`,
      `keyPassword=${property(process.env.ANDROID_KEY_PASSWORD)}`,
      '',
    ].join('\n'), { mode: 0o600 });
    arguments_.push(`-PwearSigningProperties=${properties}`);
  }
  await runAndroidGradle('./gradlew', androidGradleArguments([...arguments_, ...tasks]), {
    cwd: 'wear',
    diagnosticsDirectory: 'release/wear-diagnostics',
    stallMs: 10 * 60 * 1000,
  });

  const apk = 'wear/app/build/outputs/apk/release/app-release.apk';
  if (!existsSync(apk)) throw new Error('Wear APK output missing.');
  copyFileSync(apk, 'release/Outlink-wear.apk');
  verifyAndroidApk('release/Outlink-wear.apk');

  if (signing === 'signed') {
    const bundle = 'wear/app/build/outputs/bundle/release/app-release.aab';
    if (!existsSync(bundle)) throw new Error('Wear AAB output missing.');
    copyFileSync(bundle, 'release/Outlink-wear.aab');
  } else {
    console.log('Android signing secrets not configured; skipping the Wear Play bundle.');
  }
} finally {
  if (temporary) rmSync(temporary, { recursive: true, force: true });
}
