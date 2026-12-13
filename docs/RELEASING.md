# Android and iOS builds

Run the **Build Mobile Apps** workflow from the Actions tab. Android defaults to
on; iOS is optional. There are no desktop build targets or desktop credentials.
Both use the existing Outlink production application ID `io.github.hsoc.outlink`.
Development builds use `.dev`. The public app version is `1.1.20`. Android version code and iOS
build number are 35/32; keep increasing these counters even when changing the
public version scheme. The optional Wear OS companion builds from its own
workflow and application ID on its own Play track; it does not gate phone releases.

## Android

The existing four repository secrets are unchanged:

- `ANDROID_KEYSTORE_BASE64`
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

Keep the same long-lived key to allow installed Outlink APKs to update. The
workflow runs mobile checks, generates the Android project, builds a release
APK and (when signing credentials are present) an Android App Bundle (AAB), signs
and verifies both, and uploads `Outlink-android.apk` in **android-apk** and
`Outlink-android.aab` in **android-aab**. Upload the AAB to Google Play Console;
the APK is for direct installation and testing. Google Play App Signing should
be configured before production release. When using Google-generated app signing
keys, the upload key and the Play-distributed signing key differ.
A manual branch build without any signing secrets produces a testing APK with
the generated development signature and does **not** generate a Play Store AAB. Partial credentials fail. Publishing requires signing credentials. Keep independent backups of the keystore/passwords.

Release builds publish a GitHub Release only after checks and the signed Android build
succeed. Tags containing a hyphen are prereleases. No Play Store upload is performed.
An AAB is available only for signed builds; keep signing credentials backed up.
Before each release, increment `expo.android.versionCode` in `app.json`. Version changes on `master` run unsigned Android checks and build a testing APK.
Dispatch the workflow on `master` with **Publish** enabled to sign and publish
the matching stable release. iOS remains a separate optional dispatch input.

## iOS

Use the macOS 26 runner with Xcode 26.4, a registered application ID, an Apple Distribution certificate,
and matching provisioning profile. Configure:

- `APPLE_TEAM_ID`
- `IOS_CERTIFICATE_BASE64`: exported PKCS12 signing identity, including private key
- `IOS_CERTIFICATE_PASSWORD`
- `IOS_PROVISION_PROFILE_BASE64`: profile for `io.github.hsoc.outlink`

The optional workflow job installs credentials in a temporary keychain, validates
profile team/application binding, archives, exports an IPA, and uploads **ios-ipa**.
Its default export method is `release-testing` (ad-hoc distribution); the profile must include the test devices.
For App Store distribution, adjust `IOS_EXPORT_METHOD` to the Xcode-supported
App Store export method and use the corresponding distribution profile. No App
Store or TestFlight upload is automated. No Apple credentials are supplied by
this repository.

Locally, `npm run android:apk` uses an installed Android SDK/JDK. On Linux, the
Expo SDK 57 source build of React Native/Hermes also needs the ICU development
headers (`libicu-dev`) and CMake/NDK from the Android SDK. On macOS,
`APPLE_TEAM_ID=YOURTEAMID npm run ios:prebuild` creates the workspace; open it in
Xcode for device development or configure the signing script for export.

Before release, test two physical devices across both operating systems,
Bluetooth permissions and reconnection, private fingerprints and receipts,
public channel interoperation with another Bitchat client, location denial,
background/foreground transitions, retained public/private history after force-close,
independent conversation drafts, paged history, explicit local-history deletion,
and installation over an existing Outlink
build. Bundle export and protocol unit tests do not establish radio-level or
signed binary interoperability.

## Wear OS companion

The wear build uses the same Android upload key and the same four `ANDROID_*`
secrets. `npm run wear:build` syncs `wear/version.properties` from the phone's
`app.json` version, runs the watch JVM tests, builds the minified
`Outlink-wear.apk` and, when signing credentials are present, `Outlink-wear.aab`.
The dedicated **Build Wear OS companion** workflow uploads them as **wear-apk**
and **wear-aab**; the phone release workflow does not depend on it. Without
credentials the automatic build produces a debug-signed testing APK and skips
the bundle. Pull requests build both form factors without any signing secrets.

Wear version codes live in a separate namespace so both form factors can share
one Play listing:
`360_000_000 + major*10_000 + minor*100 + patch` (each component at most 99).
After bumping the app version, run `npm run wear:version` and commit the updated
`wear/version.properties`; `npm run check:mobile` fails when it drifts, or when
the watch code ever collides with the phone's `versionCode`. Use the **Wear OS**
release track in Play Console for the watch AAB and the phone track for
`Outlink-android.aab`; they roll out independently. Keep the watch's
`standalone=false` metadata and non-standalone description accurate.

The watch adds no new data category: mirror metadata crosses the Data Layer
through Google Play services, and the watch stores no keys, tokens or attachment
bytes. Recheck the shared package's Play Data safety answers and privacy policy
before promoting the Wear track.

Wear builds require JDK 17 and Android SDK 37/build-tools 36, like the phone
build. The watch Gradle project is independent of `expo prebuild`, so it has its
own wrapper and version catalog; update it deliberately when the React Native
toolchain moves. Automated Wear checks run the Kotlin unit tests and compile the
R8/minified release APK, but cannot prove watch/phone connectivity, notification
duplication, or Play review acceptance; validate those on a physical watch
before promoting the track.

The runner/Xcode pairing follows the [runner image inventory](https://github.com/actions/runner-images/blob/main/images/macos/macos-26-Readme.md) and [Expo SDK requirements](https://docs.expo.dev/versions/v57.0.0/).


Private Bluetooth groups require the updated application bundle. Automated
validation includes independent group crypto checks and simulated multi-hop group
invitation/message/backfill tests. The maintainer reports physical-device testing and authorizes stable distribution
starting with 1.1.1. A detailed cross-platform test matrix has not been recorded;
automated checks alone must not be presented as physical validation. See [private groups](protocols/private-groups.md).

## Release notes and versioning

Update app.json, package.json and the root package-lock.json version together;
increment both native build counters. Write concise user-facing notes in
`docs/releases/<app-version>.md` and the Android changelog matching the version code.
Do not claim physical interoperability or real-fund testing from automated checks.
Push the complete version commit to `master`, including `app.json`, then
run **Build Mobile Apps** on `master` with **Android** and **Publish** enabled.
For a prerelease, dispatch the workflow on an existing matching
`v<app-version>-beta.<number>` tag with the same inputs. The release job validates tag/version agreement, uses only that
run's APK/AAB artifacts, and refuses to overwrite an existing release or tag.
It adds SHA-256 checksums and the source/build-run links to the published notes.
iOS remains an optional manually requested build; tag releases do not attach an IPA.
The historical first-beta workflow is retained only for its original release.

## Android native-build stalls

The 1.1.1 run stopped producing output during native CMake configuration for
react-native-screens and timed out after 90 minutes. Both Gradle worker slots were
running native configuration; the logs do not establish an exact deadlock cause.
The build runner now disables project parallelism and uses one Gradle worker,
while limiting CMake subprocess parallelism to two. CI preinstalls CMake 3.22.1 and
both NDK versions used by the locked modules (27.1.12297006 and 27.0.12077973),
avoiding SDK installation during concurrent native configuration. All existing
Android ABIs, source-built modules and signing verification remain enabled.

The native Gradle runner uses plain detailed logs and a 15-minute no-output
watchdog. Progress heartbeats do not reset that timer. A stall captures process
names and selected Gradle/Prefab Java thread stacks, terminates the process group,
and fails visibly. Failure/cancellation uploads `android-build-diagnostics` for
seven days, including Gradle and relevant CMake logs. Signing secrets are removed
from the native process environment; environment dumps and signing files are not
collected. The Android outer job limit is 180 minutes to accommodate the patched React Native
and Hermes source build. The 15-minute no-output watchdog remains active. A diagnostic pass
can distinguish a native configuration stall from a slow but progressing build.

The failed 1.1.1 tag is retained as provenance; the corrected stable release is
1.1.2/build 17. Existing published release assets are never replaced.

App configuration or artwork updates that retain an already-published version
still build Android artifacts on master. Publication is skipped when that version's
release exists; existing tags and release assets are preserved. Bump the app version
and native counters to distribute those changes as a new release.

## Android R8 and release smoke check

Android release APKs/AABs use R8 shrinking, optimization and obfuscation plus
resource shrinking. The build requires actual R8 output and records DEX metrics.
The signed APK must pass an API 36 emulator startup check before automatic release
publication. Archive **android-r8-reports** mappings for crash debugging; Actions
retains these artifacts for 90 days. See [Android optimization](security/android-optimization.md)
for scope, measurements and device-testing limitations. Local Android build
reporting also requires Python 3 (standard library only).


## Android system-bar dependency patches

Android builds compile React Native and Hermes from source through Expo
BuildProperties so the versioned React Native system-bar patch takes effect.
Keyboard Controller and Expo Image Picker have corresponding native compatibility
patches, and the React Native Screens patch selects Material 1.14.0. Review patch
application when upgrading any of these dependencies. Expect longer Android
builds, and verify both Android 15+ and an older supported Android version before
claiming complete window/inset compatibility. See
[Android system-bar warnings](security/android-optimization.md#android-15-system-bar-warnings).


## AGP 9 validation

The Android app and React Native source build use AGP 9.0.1 and Kotlin 2.2.10,
with the existing Gradle 9.3.1 wrapper and CI JDK 17. Expo/native plugins currently
require the official AGP 9 legacy-DSL and external-Kotlin compatibility settings.
Review the versioned Gradle-plugin patches as part of dependency upgrades.
Before publishing a build using this migration, require native compilation, R8
report/signature validation and the optimized startup smoke check. Bundle export
and JavaScript tests alone cannot validate the toolchain or runtime performance.

The AGP 9 source-build configuration reserves up to 2 GiB Java heap and 1 GiB
metaspace for Gradle. `OutOfMemoryError: Metaspace` in R8 is a build-memory failure,
not an application crash; preserve diagnostics and check generated JVM arguments
before retrying. The prebuild plugin persists this budget across clean builds.
