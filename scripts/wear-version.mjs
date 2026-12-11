import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The Wear form factor keeps its own versionCode namespace so one Play listing
 * can carry both the phone and the watch app. The formula and limits live in
 * `docs/plans/wear-os-companion.md`; CI asserts the stored values match
 * `app.json`.
 */
export const WEAR_VERSION_BASE = 360_000_000;
export const WEAR_VERSION_PROPERTIES = 'wear/version.properties';
const HEADER = [
  '# The Wear form factor has its own versionCode namespace so a single Play',
  '# listing can carry both APKs. Formula: 360_000_000 + major*10_000 + minor*100 + patch.',
];
const VERSION_NAME = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;

export function wearVersionCode(versionName) {
  const match = VERSION_NAME.exec(String(versionName).trim());
  if (!match) throw new Error(`Unsupported version name for Wear versionCode: ${versionName}`);
  const parts = match.slice(1).map(Number);
  if (parts.some(part => part > 99)) {
    throw new Error(`Wear version components must be 0-99: ${versionName}`);
  }
  const [major, minor, patch] = parts;
  return WEAR_VERSION_BASE + major * 10_000 + minor * 100 + patch;
}

export async function appVersion() {
  const app = JSON.parse(await readFile('app.json', 'utf8')).expo;
  return { versionName: app.version, versionCode: wearVersionCode(app.version) };
}

export function parseWearProperties(text) {
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const separator = trimmed.search(/[=:]/);
    if (separator < 0) continue;
    values[trimmed.slice(0, separator).trim()] = trimmed.slice(separator + 1).trim();
  }
  return values;
}

/** Fail when the committed Wear version drifts from the phone's public version. */
export async function assertWearVersion() {
  const expected = await appVersion();
  const properties = parseWearProperties(await readFile(WEAR_VERSION_PROPERTIES, 'utf8'));
  if (properties.versionName !== expected.versionName) {
    throw new Error(`wear ${WEAR_VERSION_PROPERTIES} versionName is ${properties.versionName}, expected ${expected.versionName}. Run: node scripts/wear-version.mjs --sync`);
  }
  if (Number(properties.versionCode) !== expected.versionCode) {
    throw new Error(`wear ${WEAR_VERSION_PROPERTIES} versionCode is ${properties.versionCode}, expected ${expected.versionCode}. Run: node scripts/wear-version.mjs --sync`);
  }
  return expected;
}

/** Rewrite the Wear version file from `app.json`; no other file is touched. */
export async function syncWearVersion() {
  const expected = await appVersion();
  const next = [...HEADER, `versionName=${expected.versionName}`, `versionCode=${expected.versionCode}`, ''].join('\n');
  let current = '';
  try { current = await readFile(WEAR_VERSION_PROPERTIES, 'utf8'); } catch { /* Create the file. */ }
  if (current !== next) await writeFile(WEAR_VERSION_PROPERTIES, next);
  return expected;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const command = process.argv[2];
    if (command === '--check') {
      const version = await assertWearVersion();
      console.log(`Wear version ${version.versionName} (${version.versionCode}) matches app.json.`);
    } else if (command === '--sync') {
      const version = await syncWearVersion();
      console.log(`Wear version ${version.versionName} (${version.versionCode}) synced from app.json.`);
    } else {
      throw new Error('Usage: wear-version.mjs --check | --sync');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
