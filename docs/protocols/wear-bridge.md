# Wear bridge protocol

The Outlink Wear OS companion is a **UI mirror**, not a transport. The Android
phone owns BLE, Noise, Nostr, group crypto, history and notification
preferences. The watch renders a bounded view and returns validated commands.

This document owns the wire contract between
`src/services/watch/` + `modules/expo-wear` and the `wear/` Kotlin app. Product
scope is in [`docs/plans/wear-os-companion.md`](../plans/wear-os-companion.md).

## Transport

Wear OS Data Layer through Google Play services
(`com.google.android.gms:play-services-wearable`). There is no Firebase, no push
service and no custom pairing UI.

| Path | Kind | Direction | Lifetime |
| --- | --- | --- | --- |
| `/outlink/snapshot` | DataItem | phone → watch | Persistent until replaced, deleted or expired |
| `/outlink/event` | Message | phone → watch | Ephemeral, best effort |
| `/outlink/rpc` | RPC request | watch → phone | Request/response `Task` |
| `/outlink/wipe` | Message | phone → watch | Ephemeral; deletion of the DataItem is the durable clear |

Capabilities:

- Phone advertises `outlink_phone`.
- Watch advertises `outlink_watch`.
- The phone sends snapshots and events to every reachable `outlink_watch` node.
- The watch sends RPCs to a reachable `outlink_phone` node.
- Node ids are never persisted. Re-resolve on connect and capability change.

Both apps use `applicationId = io.github.hsoc.outlink` but separate version-code
namespaces; see [`docs/RELEASING.md`](../RELEASING.md).

## Envelopes

Every JSON object carries:

```json
{ "schema": 1, "bridgeId": "64-hex-or-empty" }
```

- `schema` is the major protocol version. Unknown versions are rejected, never
  partially parsed.
- `bridgeId` is a random 128-bit value created when the phone bridge is first
  enabled and stored in secure storage. It is retired on disable and wipe.
- A payload whose `bridgeId` differs from the watch's accepted id is a new
  bridge: the watch clears cached content before adopting it.
- After a wipe the watch refuses payloads with the retired id until a new id
  arrives.

All paths are fixed. Limits are shared from `src/services/watch/limits.ts`; the
Kotlin app mirrors them in `wear/app/src/main/java/io/github/hsoc/outlink/wear/Protocol.kt`.

## Conversation descriptor

Conversations use the phone's existing scope tuple, not a persisted id:

```json
{ "kind": "dm", "transport": "mesh", "peer": "0123456789abcdef" }
{ "kind": "dm", "transport": "geo", "area": "u4pruyd", "peer": "…64 hex…" }
{ "kind": "group", "transport": "mesh", "group": "…" }
{ "kind": "public", "transport": "mesh" }
{ "kind": "public", "transport": "geo", "area": "u4pruyd" }
```

`label` is optional display text computed on the phone. Labels follow
[`docs/protocols/display-names.md`](display-names.md); the watch never derives
nickname discriminators.

The phone resolves the descriptor against live state on every command. It
rejects deleted conversations, blocked authors and changed areas. Conversation
ids in snapshots are derived keys (`mesh:dm:<peer>`,
`geo:<area>:dm:<peer>`, `mesh:group:<id>`, `mesh:public`,
`geo:<area>:public`) and are not stable outside the current area/bridge.

## Snapshot

`/outlink/snapshot` is metadata only. It never contains a message body.

```json
{
  "schema": 1,
  "bridgeId": "…",
  "generatedAt": 1760000000000,
  "conversations": [
    {
      "id": "mesh:dm:0123456789abcdef",
      "conversation": { "kind": "dm", "transport": "mesh", "peer": "0123456789abcdef" },
      "label": "Ada",
      "unread": 2,
      "activity": 1759999990000,
      "expiresAt": 1760021600000,
      "replyable": true,
      "state": "ready"
    }
  ]
}
```

- At most 64 conversations, most recent activity first.
- `state` is `ready | paused`; the watch shows `paused` as offline/route
  unavailable.
- `replyable` is false for public channels in v1.
- `expiresAt` is `activity + six hours` and never extends on delivery/read.
- The phone writes only when the snapshot changes, debounced 500 ms. The
  DataItem is retained, so a watch that was offline receives the latest state
  when it connects.
- The watch drops entries whose `expiresAt` has passed.

## Live events

`/outlink/event` is one envelope plus an event body:

```json
{ "schema": 1, "bridgeId": "…", "type": "message",
  "conversation": { "kind": "dm", "transport": "mesh", "peer": "…" },
  "message": { "id": "…", "sender": "Ada", "text": "hi", "timestamp": 0, "outgoing": false },
  "activity": 0 }
```

| `type` | Body |
| --- | --- |
| `message` | `conversation`, `message`, `activity` |
| `unread` | `conversation`, `unread`, `activity` |
| `state` | `conversation`, `state` |
| `alert` | `conversation`, `messageId`, `sender`, `text`, `timestamp`, `kind` |
| `delivery` | `conversation`, `messageId`, `status`, optional `commandId`, optional `reason` |

- `text` is already redacted and truncated on the phone.
- `alert` is emitted only after the phone's existing gating: preference,
  focused conversation, mention match, blocked-user filter, background and
  all-Nearby rules, and the non-Nearby 10-second floor.
- v1 phone services emit `alert` events. The other bodies are reserved and may
  arrive later; the watch must tolerate their absence, re-fetches a thread when
  it opens, and re-fetches an open thread when a newer snapshot activity
  arrives (at most every 15 seconds).
- `delivery.status` is `queued | sending | sent | delivered | read | failed`.
- Events are best effort and never persisted. A reconnect/refresh replaces them
  with the current snapshot and an on-demand thread page.

## Commands

The watch uses `MessageClient.sendRequest` on `/outlink/rpc`. The returned
Kotlin `Task<ByteArray>` contains exactly one response, so no correlation id is
added to the wire.

Request:

```json
{
  "schema": 1,
  "bridgeId": "…",
  "id": "cmd-…",
  "type": "send",
  "conversation": { "kind": "dm", "transport": "mesh", "peer": "…" },
  "text": "short reply",
  "createdAt": 1760000000000
}
```

`type` is `send | thread.get | focus | blur | refresh | resync`.
`send`, `thread.get`, `focus` and `blur` require `conversation`; `refresh` and
`resync` do not. `id` is 1–128 characters from `[A-Za-z0-9._:-]` and is the
idempotency key.

Response:

```json
{ "schema": 1, "bridgeId": "…", "id": "cmd-…", "ok": true }
{ "schema": 1, "bridgeId": "…", "id": "cmd-…", "ok": false, "reason": "route-unavailable" }
```

Success may also include `thread` (`thread.get`) or `snapshot`
(`refresh`/`resync`).

Reject reasons: `disabled`, `phone-app-inactive`, `invalid`, `unsupported`,
`not-found`, `blocked`, `empty`, `too-long`, `route-unavailable`,
`conversation-unavailable`, `rate-limited`, `busy`, `send-failed`, `timeout`.

Validation order:

1. Payload ≤ 8 KiB; schema, id, type and bridge id valid.
2. At most 8 in-flight commands per watch node.
3. At most 20 commands per minute per watch node.
4. Descriptor resolves; conversation is not mid-deletion; author is not
   blocked; text is non-empty and ≤ 255 UTF-8 bytes after control-character
   stripping.
5. Route is available.
6. Reply text that matches a Cashu token or a group command (`/group…`) is
   rejected as `unsupported`. Public replies are rejected by `replyable=false`
   on the watch and by route validation on the phone.
7. The command id is deduplicated for 10 minutes; retries return the original
   response.

Accepted `send` means the phone service accepted the message, not that a peer
received it. Delivery or failure arrives later as a `delivery` event.

### Thread page

`thread.get` returns a bounded page; it is never full history:

```json
{
  "schema": 1, "bridgeId": "…", "id": "cmd-…", "ok": true,
  "thread": {
    "conversation": { "kind": "dm", "transport": "mesh", "peer": "…" },
    "generatedAt": 1760000000000,
    "messages": [
      { "id": "…", "sender": "Ada", "text": "hi", "timestamp": 0, "outgoing": false, "delivery": "read" }
    ]
  }
}
```

Limits: newest 50 messages, ≤ 64 KiB, six-hour freshness. Expired messages are
omitted, not greyed. `sender` and `text` are phone-computed and redacted.

### Focus and blur

`focus` and `blur` suppress **watch** alerts for one conversation. They do not
change phone notifications or read state. The watch calls `focus` on thread open
and `blur` on close. The phone also suppresses alerts for its own focused
foreground conversation before forwarding.

## Redaction

Redaction runs on the phone before every serialization, for snapshots (which
carry no bodies), events and thread pages:

- Cashu token patterns become `[Cashu token — open on phone]`.
- Attachment/voice-note markers become `[Attachment — open on phone]`.
- Control characters and bidi overrides are removed.
- Text is truncated on a grapheme boundary: 4 KiB for thread bodies, 80
  characters for previews/alerts, 64 characters for sender labels.

Never sent to the watch:

- Noise/X25519/Ed25519/Nostr private keys, channel identities, rotation state.
- Group keys, epochs, roster fingerprints.
- Contact verification codes, prekeys, courier payloads.
- Cashu tokens, proofs, mints or amounts.
- Attachment bytes, filenames, URIs or media references.
- Relay URLs, mailbox keys, outbox contents, drafts or block-list internals.
- Content from a blocked author (filtered on the phone).

## Watch storage and expiry

- Snapshot: DataItem owned by Play services; metadata only, with `generatedAt`
  and per-entry `expiresAt`. The watch keeps the last accepted snapshot to show
  while the phone is unreachable.
- Thread bodies: memory only. Cleared on process death, thread close, six-hour
  expiry, wipe and bridge-id change.
- Drafts and the local alert toggle: `DataStore`; no identities. A failed-reply
  draft is content: it is cleared on wipe, disable, six-hour expiry and the
  24-hour silence purge, and is rechecked on process restart.
- On `wipe`: delete the snapshot, thread cache, drafts and notifications; retire
  the current `bridgeId`; accept nothing until a payload with a different
  `bridgeId` arrives.
- Keep a bounded set of retired ids (16) so late snapshots or events from any
  earlier enable/disable cycle cannot be adopted as a new session.
- Drop snapshot entries after `expiresAt`; drop threads older than six hours;
  purge all cached content after 24 hours without a phone payload.
- The watch never marks phone messages read, never creates a wire packet and
  never opens a transport.

## Wipe

The phone calls the bridge before local erasure
([`docs/protocols/quick-erase.md`](quick-erase.md)):

1. Stop the bridge and drain pending alerts, commands and results.
2. Delete `/outlink/snapshot` and every `/outlink/*` DataItem. Deletion is what
   reaches a watch that is offline during the wipe.
3. Send `/outlink/wipe` to connected watches.

```json
{ "schema": 1, "bridgeId": "retired-id", "nonce": "…", "reason": "identity-wipe" }
```

`reason` is `identity-wipe | disabled`.

The phone then clears `watch.bridgeId` with secure storage. Disabling the
companion uses the same retirement path with reason `disabled`.
`resumePendingWipe()` repeats the deletion and message if the process died
mid-way.

The watch treats the id as retired, clears content, and refuses later payloads
carrying it. A newly enabled bridge publishes a fresh id, which is adopted only
after the watch has cleared the old content.

## Failure modes

| Condition | Behaviour |
| --- | --- |
| Phone app not running | RPC answers `phone-app-inactive`; watch shows the idle state |
| No reachable phone | Watch shows cached metadata; sending is disabled |
| Transport paused | `state=paused`; send/thread may return `route-unavailable` |
| Watch offline at wipe time | DataItem deletion and the id change clear it on reconnect |
| Duplicate command retry | Same response for 10 minutes; no duplicate send |
| Snapshot too old | Entries disappear at `expiresAt`; hard purge at 24 hours |
