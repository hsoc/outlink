# Mobile architecture

Outlink ships Android and iOS applications, plus an optional Wear OS companion
that mirrors the phone UI. There is no desktop runtime, account bootstrap,
wallet balance/deposit runtime, old Nearby session, or configured remote push
service. Local mention alerts use the Expo notification SDK through a platform
port; remote registration and notification background modes remain disabled.

`src/app/` owns chat, contacts, private groups, settings, bundled license notices, native-link
handling, and the root layout. They reuse the original shared controls and theme.
`src/services/bitchat/` owns the Bluetooth codec, fragmentation, Noise sessions,
receipts, verification, durable contacts/outbox/gossip, and bounded in-memory room state. It talks directly to the retained
BLE port rather than suspending an unrelated messaging service.

`src/services/geohash/` implements geohash encoding/bounds, per-channel signing
keys, signed public events, and bounded WebSocket relay sessions. Public
location channels and encrypted mesh private conversations are separate data
paths. A user must explicitly join each transport. Each relay pool uses at most six secure WebSocket URLs. Gateway/bridge runtime
shares matching area pools and bounds the area pool cache; private mail uses a
separate configured/default pool. No location lookup or relay connection occurs on
ordinary launch. Optional private favorite delivery reuses the relay session in
a separate subscription mode; it is disabled by default and never bridges
private content into public channels.

Services use `src/platform/` for secure storage, asynchronous key/value
preferences, foreground location, lifecycle, notices, and BLE. Services do not
import React Native or Expo. The project-owned `modules/expo-proximity` native
module is retained because it supplies Bluetooth central/peripheral roles,
framing, and compression needed by Bitchat.

A new device identity is generated locally and kept in platform secure storage.
Bluetooth Noise/Ed25519 keys remain stable. Location signing keys are generated independently for each exact channel and
rotate daily with a bounded private delivery window. A shared nickname or public
radio behaviour can still link activity; rotation is not an anonymity guarantee.

By default, both transports stop on background. Pending operations are cancelled or rejected,
connections/timers are released, private session key material is cleared, and
message history is retained. Foreground resumption reconnects sessions that were
active before backgrounding. The opt-in Android foreground service uses connected-device and remote-messaging
types as applicable and retains joined mesh or Location sessions independently, with an ongoing
notification, a scoped CPU wake lock, and an active Headless JS task for timers.
The platform port confirms native service state; failure falls back to pausing.
Location-only sessions use the same opt-in service without requiring Bluetooth;
iOS uses the default pause/resume path.
See [background lifecycle](protocols/background-connectivity.md). Cold launch restores history and selections without
opening a transport until Join. History uses an asynchronous SQLite platform port,
indexed by keyed room/message identifiers and insertion sequence, with 200-record pages and a 512-record
visible window. Chat-history rows expire after six hours; indexed cleanup and
read-time exclusion are separate from protected delivery/payment records. Writes are incremental and serialized with reads and deletion.
Drafts are keyed per public/private mesh conversation or geohash. Settings provides
explicit deletion. The adapter encrypts message payloads and private preferences
with a device-secured independent key and authenticated, versioned records.
Upgrades from mobile plaintext storage are transactional and resumable; unreadable
encrypted data is preserved rather than reset. There is no background delivery promise.
Protocol records are encrypted through a distinct async platform port, with
scoped keyed indexes and bounded paging. An identity wipe stops both
transports and cancels lifecycle resume before deleting local keys and data.
Both the confirmed Settings action and the immediate triple-tap shortcut invoke
the same operation; see [quick erase](protocols/quick-erase.md).
See [local storage](security/local-storage.md) and the
[compatibility inventory](protocols/compatibility.md).

Historical third-party notice snapshots are retained in source for provenance.
The mobile notice generator selects the locked mobile dependency closure and
preserves complete mobile framework notices; only generated referenced assets
are bundled. Copyright texts are not rewritten or replaced with app branding.


Courier/prekey state and consented gateway/bridge routing live in the Bitchat
compatibility services, reusing Noise, protected storage, the private outbox and
relay session. Private prekey seeds stay behind the secure-storage port. An
origin signs public carrier events; gateways verify and forward those completed
events, never composing bridge copies of received radio chat. Public bridged
rows are marked and keyed by Nostr event ID, with radio hints used only for
replacement. Delivery receipts and contact updates are serialized so shutdown
can wait for work before an identity wipe. Protocol details and resource limits
belong in [courier and bridge](protocols/courier-and-bridge.md).

Session replacements preserve working ciphers until authenticated completion.
Area-private conversations reuse envelope/outbox/storage services but are scoped
to the area identity; mesh contacts and their verification state are not inferred
from Nostr nicknames. Directory refresh is foreground and internet-consent bound,
with validated persistent data and bundled fallback. Shutdown waits for private
message and directory-cache work before identity erasure. See
[connection and internet lifecycle](protocols/connection-and-internet.md).

Channel identity ownership belongs to a serialized secure-storage key-ring manager.
The running geohash service commits random keys before swapping public signers
and private inboxes, and drains maintenance before erasure. Private conversation
roots are separate from wire identities, preserving indexed history and queues
without whole-history rewrites. Only authenticated proof/acknowledgment changes
peer routes and acknowledged local signing identities. See
[channel identity lifecycle](protocols/channel-identity-rotation.md).

Contact persistence distinguishes explicit trust/save decisions from temporary
24-hour discoveries. Queue identity metadata survives until its pending mail is
settled; expiry cannot silently repin or authorize new sends. The directory uses
virtualized rows and bounded loaded-history data; see [contact retention](protocols/contact-retention.md).

[Public mentions](protocols/mentions.md) use the saved shared nickname and existing
plain-text messages. New-message callbacks feed a bounded notification service;
history hydration does not. The notification port isolates OS permission and
local scheduling from protocol code. Wipe invalidates/drains alert work and
attempts to clear mention, private-message and background Nearby notifications before deleting local data.

The optional Wear OS companion is a UI mirror, never a transport. Services emit
metadata snapshots, redacted alerts and live events into `src/services/watch/`;
`src/platform/ports/watch.ts` and the auto-linked `modules/expo-wear` module
carry them over the Play services Data Layer. Incoming watch commands are
validated against the current bridge id, conversation scope, rate limits and
reply bounds, then reuse the same send path as the phone composer. Public
channels stay read-only. The watch never receives transport identities, keys,
Cashu tokens or attachment bytes, and it keeps no message database: thread pages
expire with the six-hour retention window and snapshots are replaced on each
sync. Disabling the bridge or erasing the identity retires the bridge id and
deletes the mirrored DataItems so an offline watch clears on reconnect. The
committed `wear/` Compose project is a separate Play track with its own app
bundle and version namespace; see [the wear bridge protocol](protocols/wear-bridge.md).

[Private Bluetooth groups](protocols/private-groups.md) reuse the BLE bearer,
Noise control sessions, authenticated protected storage and opaque gossip cache.
Group membership and key epochs are serialized separately from network waits;
UI stores contain metadata, never symmetric keys. Group messages use their own
encrypted histories/drafts and never enter public, bridge, geohash or courier
send paths. Full wipe removes group state; history clearing retains membership.

The persisted nickname store publishes only completed storage reads/writes from
the serialized preference boundary. Chat/setup and mention highlighting observe
it directly instead of maintaining another asynchronous screen copy. Identity
erasure clears this transient store as well as the persisted preference.

Nickname presentation adds identity-derived four-hex discriminators for active duplicate names without
changing nickname wire fields. The common header owns the editable nickname
shortcut except on Settings; setup bodies do not maintain duplicate name fields.
Save/edit guards prevent delayed focus loads or transport startup from restoring
stale values. Qualified mentions bind display suffixes to the relevant current
public identity; base-only legacy mentions remain explicitly ambiguous.

Nearby and Location-channel private-message arrival callbacks feed a separate bounded local-alert queue
and preference. Both alert categories share the native local-notification port,
with separate Android channels and selective cleanup. History hydration never
feeds arrival alerts. Unread UI derives from received delivery/read status in the
bounded loaded window; marking read requires a focused foreground thread.

Location DM arrival hooks fire only after new authenticated message persistence,
not on delivery/read status changes. Proven rotation aliases share an unread
conversation root; counts stay scoped to the loaded area and bounded history.

[Message actions](protocols/message-actions.md) use the existing send paths and a
native clipboard port. Receive/display blocks are identity-keyed encrypted
protected records, restored before network startup; they suppress notifications
and include proven Nostr thread aliases. UI state never treats nicknames as block
keys. Full erasure invalidates pending writes and clears in-memory rules.

[Conversation deletion](protocols/conversation-deletion.md) erases private content
for one peer across stored pages while preserving encrypted replay markers and
keyed indexes. The history port owns transactional bounded scans; the service
owns peer-scoped outbox cancellation, stale-load invalidation and deferred-merge
guards. Contact/trust records and unrelated conversation scopes are preserved.

Private internet configuration is shared between Settings and the Location private
composer through `services/preferences/internet-private.ts`. Changes are serialized,
published after both transports configure successfully, rolled back on failure,
and canceled across identity erasure. Nearby private-conversation preparation uses
already discovered keys and existing contact identity checks without marking a
contact saved, favorite, or verified.

[Cashu transfers](protocols/cashu-transfers.md) own prepared-token framing and
serialized encrypted protected records, separate from chat history and outboxes.
The live Nearby Noise-DM path dispatches reserved frames to durable assembly;
private mail, public channels and groups cannot import them. UI state contains
only bounded metadata. No mint client is created and no mint network request is
made. Full erasure drains Cashu writes before deleting the local store.

Conversation visibility uses a transient scope store plus current OS lifecycle and
identity epoch, never just mounted-screen state. Public/group activity dots use
bounded in-memory arrival timestamps and retention maintenance; DM unread state
continues to derive from persisted read/delivery status. The optional all-Nearby
alert policy requires both background state and a running native connected-device
service. It reuses accepted message callbacks and the local notification port,
with a separate native cleanup category; it adds no transport or remote push.

The native BLE adapter is Bitchat-only. It transports one MTU-bounded raw frame
per mailbox write/notification; the Bitchat session owns protocol fragmentation
and reassembly. Do not restore a GATT profile characteristic, alternate service
UUIDs, private native chunk headers or native profile/role compatibility APIs.
