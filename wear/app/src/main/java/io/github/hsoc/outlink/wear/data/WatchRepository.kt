package io.github.hsoc.outlink.wear.data

import android.content.Context
import android.net.Uri
import com.google.android.gms.tasks.Task
import com.google.android.gms.wearable.CapabilityClient
import com.google.android.gms.wearable.DataClient
import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.Wearable
import io.github.hsoc.outlink.wear.Protocol
import io.github.hsoc.outlink.wear.notifications.WatchNotifications
import java.nio.charset.StandardCharsets
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject

class WatchError(val reason: String) : Exception(reason)

/**
 * The watch-side mirror. It owns no transport, keys or history: it accepts a
 * metadata snapshot, bounded thread pages and alerts, and forwards validated
 * commands to the paired phone.
 */
class WatchRepository(
  context: Context,
  private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
) {
  private val dataClient = Wearable.getDataClient(context)
  private val messageClient = Wearable.getMessageClient(context)
  private val capabilityClient = Wearable.getCapabilityClient(context)
  private val store = WatchStore(context)
  private val notifications = WatchNotifications(context)
  private val ready = CompletableDeferred<Unit>()
  private val bridgeMutex = Mutex()

  private val _entries = MutableStateFlow<List<SnapshotEntry>>(emptyList())
  val entries: StateFlow<List<SnapshotEntry>> = _entries.asStateFlow()

  private val _threads = MutableStateFlow<Map<String, WatchThread>>(emptyMap())
  val threads: StateFlow<Map<String, WatchThread>> = _threads.asStateFlow()

  private val _loadingThreads = MutableStateFlow<Set<String>>(emptySet())
  val loadingThreads: StateFlow<Set<String>> = _loadingThreads.asStateFlow()

  private val _reachable = MutableStateFlow(false)
  val reachable: StateFlow<Boolean> = _reachable.asStateFlow()

  private val _loaded = MutableStateFlow(false)
  val loaded: StateFlow<Boolean> = _loaded.asStateFlow()

  private val _settings = MutableStateFlow(WatchSettings())
  val settings: StateFlow<WatchSettings> = _settings.asStateFlow()

  private val _openRequest = MutableStateFlow<WatchConversation?>(null)
  val openRequest: StateFlow<WatchConversation?> = _openRequest.asStateFlow()

  @Volatile private var started = false
  /** Bridge acceptance is volatile for read paths; mutations hold [bridgeMutex]. */
  private val bridges = BridgeLedger(MAX_RETIRED_BRIDGES)
  private val acceptedBridgeId: String? get() = bridges.accepted
  @Volatile private var lastPayloadAt = 0L
  @Volatile private var lastPayloadPersist = 0L
  @Volatile private var focusedId: String? = null
  @Volatile private var phoneNodeId: String? = null
  @Volatile private var lastFocusRefreshAt = 0L
  private var expiryJob: Job? = null

  private val capabilityListener = CapabilityClient.OnCapabilityChangedListener { info ->
    phoneNodeId = info.nodes.firstOrNull()?.id
    _reachable.value = phoneNodeId != null
    if (phoneNodeId != null) {
      scope.launch {
        awaitReady()
        readSnapshotAndHandle()
      }
    }
  }

  fun start() {
    if (started) return
    started = true
    scope.launch {
      store.settings.collect { _settings.value = it }
    }
    scope.launch {
      val stored = runCatching { store.settings.first() }.getOrElse { WatchSettings() }
      bridges.restore(stored.acceptedBridgeId, stored.retiredBridgeIds)
      lastPayloadAt = stored.lastPayloadAt
      val now = System.currentTimeMillis()
      // Failed-reply drafts are content: they never outlive the bridge, the
      // six-hour message lifetime or the 24-hour hard purge, including across
      // a process restart.
      if (stored.drafts.isNotEmpty() && (
          stored.acceptedBridgeId == null || stored.lastPayloadAt == 0L ||
            stored.draftsAt <= 0L ||
            now - stored.draftsAt > Protocol.MESSAGE_LIFETIME_MS ||
            now - stored.lastPayloadAt > Protocol.PURGE_AFTER_SILENCE_MS
        )) {
        runCatching { store.clearDrafts() }
      }
      if (lastPayloadAt > 0 && now - lastPayloadAt > Protocol.PURGE_AFTER_SILENCE_MS) {
        purgeContent(clearDrafts = true)
        lastPayloadAt = 0
        runCatching { store.setLastPayloadAt(0) }
      }
      ready.complete(Unit)
      capabilityClient.addListener(capabilityListener, Protocol.PHONE_CAPABILITY)
      refreshReachability()
      readSnapshotAndHandle()
      _loaded.value = true
      if (acceptedBridgeId != null && _entries.value.isEmpty() && _reachable.value) refreshFromPhone()
    }
  }

  /** Play services delivers events here while the process is alive or via the service. */
  fun handleMessage(event: MessageEvent) {
    val path = event.path
    val raw = runCatching { String(event.data, StandardCharsets.UTF_8) }.getOrNull() ?: return
    scope.launch {
      awaitReady()
      when (path) {
        Protocol.EVENT_PATH -> handleEventBytes(raw)
        Protocol.WIPE_PATH -> handleWipeBytes(raw)
      }
    }
  }

  fun handleDataChanged(events: DataEventBuffer) {
    try {
      for (event in events) {
        if (event.dataItem.uri.path != Protocol.SNAPSHOT_PATH) continue
        when (event.type) {
          DataEvent.TYPE_DELETED -> scope.launch {
            awaitReady()
            // Deleting the DataItem is the phone's durable clear. Retire the
            // accepted id as well so a delayed snapshot cannot resurrect it.
            retireAccepted()
            _loaded.value = true
          }
          DataEvent.TYPE_CHANGED -> {
            val bytes = event.dataItem.data?.copyOf() ?: continue
            scope.launch {
              awaitReady()
              handleSnapshotBytes(bytes)
            }
          }
        }
      }
    } finally {
      events.release()
    }
  }

  fun refresh() {
    scope.launch {
      awaitReady()
      refreshFromPhone()
    }
  }

  fun forgetPhoneData() {
    scope.launch {
      awaitReady()
      // Keep the accepted bridge so a later refresh can repopulate; only the
      // mirrored content and drafts are discarded.
      bridgeMutex.withLock { purgeContent(clearDrafts = true) }
    }
  }

  fun setAlertsEnabled(enabled: Boolean) {
    scope.launch { runCatching { store.setAlertsEnabled(enabled) } }
  }

  fun setLargeText(enabled: Boolean) {
    scope.launch { runCatching { store.setLargeText(enabled) } }
  }

  fun requestOpen(conversation: WatchConversation) {
    _openRequest.value = conversation
  }

  fun consumeOpen() {
    _openRequest.value = null
  }

  fun openThread(conversation: WatchConversation) {
    focusedId = conversation.id
    scope.launch {
      awaitReady()
      runCatching { request("focus", conversation) }
    }
    scope.launch { loadThread(conversation) }
  }

  fun closeThread(conversation: WatchConversation) {
    if (focusedId == conversation.id) focusedId = null
    _threads.value = _threads.value - conversation.id
    scope.launch {
      awaitReady()
      runCatching { request("blur", conversation) }
    }
  }

  suspend fun send(conversation: WatchConversation, rawText: String): SendResult {
    awaitReady()
    if (!conversation.replyable) return SendResult.Failure("unsupported")
    val text = Protocol.sanitizeReply(rawText)
    if (text.isEmpty()) return SendResult.Failure("empty")
    if (Protocol.utf8Length(text) > Protocol.MAX_REPLY_BYTES) return SendResult.Failure("too-long")
    if (Protocol.containsCashuToken(text) || Protocol.isGroupCommand(text)) return SendResult.Failure("unsupported")
    val bridgeId = acceptedBridgeId ?: return SendResult.Failure("disabled")
    if (!_reachable.value) refreshReachability()
    if (!_reachable.value) return SendResult.Failure("phone-app-inactive")

    val command = WatchCommands.build(bridgeId, "send", conversation, text)
    addPending(conversation, command.id, text)
    return try {
      val response = request(command)
      if (response.ok) {
        updatePending(conversation, command.id, Delivery.SENT)
        runCatching { store.clearDraft(conversation.id) }
        SendResult.Success(command.id)
      } else {
        failSend(conversation, command.id, text, response.reason ?: "send-failed")
      }
    } catch (error: WatchError) {
      failSend(conversation, command.id, text, error.reason)
    } catch (_: Exception) {
      failSend(conversation, command.id, text, "send-failed")
    }
  }

  fun sendFromNotification(conversation: WatchConversation, text: String, done: () -> Unit) {
    scope.launch {
      val result = send(conversation, text)
      withContext(Dispatchers.Main) {
        when (result) {
          is SendResult.Success -> notifications.cancel(conversation)
          is SendResult.Failure -> notifications.showFailure(conversation, WatchReason.message(result.reason))
        }
        done()
      }
    }
  }

  private suspend fun awaitReady() {
    ready.await()
  }

  private suspend fun refreshReachability() {
    val info = runCatching {
      capabilityClient.getCapability(Protocol.PHONE_CAPABILITY, CapabilityClient.FILTER_REACHABLE).awaitResult()
    }.getOrNull()
    phoneNodeId = info?.nodes?.firstOrNull()?.id
    _reachable.value = phoneNodeId != null
  }

  private suspend fun readSnapshotAndHandle() {
    val bytes = runCatching { readSnapshotData() }.getOrNull() ?: return
    handleSnapshotBytes(bytes)
  }

  private suspend fun readSnapshotData(): ByteArray? {
    val buffer = dataClient
      .getDataItems(Uri.parse("wear://*/outlink/snapshot"), DataClient.FILTER_LITERAL)
      .awaitResult()
    try {
      for (item in buffer) {
        if (item.uri.path == Protocol.SNAPSHOT_PATH) return item.data?.copyOf()
      }
    } finally {
      buffer.release()
    }
    return null
  }

  private suspend fun handleSnapshotBytes(bytes: ByteArray) {
    if (bytes.size > Protocol.MAX_SNAPSHOT_BYTES) return
    val snapshot = WatchSnapshot.parse(String(bytes, StandardCharsets.UTF_8), System.currentTimeMillis()) ?: return
    acceptSnapshot(snapshot)
  }

  private suspend fun acceptSnapshot(snapshot: WatchSnapshot) = bridgeMutex.withLock {
    if (!acceptEnvelopeLocked(snapshot.bridgeId)) return@withLock
    val now = System.currentTimeMillis()
    _entries.value = snapshot.conversations
      .filter { it.expiresAt > now }
      .distinctBy { it.id }
      .sortedWith(compareByDescending<SnapshotEntry> { it.activity }.thenBy { it.label.lowercase() })
      .take(Protocol.MAX_CONVERSATIONS)
    markPayload()
    scheduleExpiry()
    refreshFocusedThreadIfChanged()
  }

  /**
   * New phone messages re-publish the snapshot. Re-fetch only the thread the
   * user is looking at, and at most once per [FOCUSED_REFRESH_MS], so a busy
   * channel does not exhaust the command rate.
   */
  private fun refreshFocusedThreadIfChanged() {
    val id = focusedId ?: return
    if (id in _loadingThreads.value) return
    val entry = _entries.value.firstOrNull { it.id == id } ?: return
    val thread = _threads.value[id] ?: return
    val newest = thread.messages.maxOfOrNull { it.timestamp } ?: 0L
    if (entry.activity <= newest) return
    val now = System.currentTimeMillis()
    // Stamp before launching: snapshots arrive faster than a thread page, so
    // the loading set alone would let a burst queue several identical fetches.
    if (now - lastFocusRefreshAt < FOCUSED_REFRESH_MS) return
    lastFocusRefreshAt = now
    val conversation = thread.conversation
    scope.launch { loadThread(conversation) }
  }

  private suspend fun handleEventBytes(raw: String) = bridgeMutex.withLock {
    if (Protocol.utf8Length(raw) > Protocol.MAX_COMMAND_BYTES) return@withLock
    val json = runCatching { JSONObject(raw) }.getOrNull() ?: return@withLock
    if (json.int("schema") != Protocol.SCHEMA) return@withLock
    val bridgeId = json.string("bridgeId")?.takeIf { it.isNotBlank() } ?: return@withLock
    if (!acceptEnvelopeLocked(bridgeId)) return@withLock
    val event = WatchEvent.parse(json, System.currentTimeMillis()) ?: return@withLock
    handleEvent(event)
  }

  private suspend fun handleWipeBytes(raw: String) {
    if (Protocol.utf8Length(raw) > Protocol.MAX_COMMAND_BYTES) return
    val json = runCatching { JSONObject(raw) }.getOrNull() ?: return
    if (json.int("schema") != Protocol.SCHEMA) return
    val bridgeId = json.string("bridgeId")?.takeIf { it.isNotBlank() } ?: return
    retireBridge(bridgeId)
  }

  private suspend fun handleEvent(event: WatchEvent) {
    when (event) {
      is WatchEvent.Alert -> {
        if (_settings.value.alertsEnabled && focusedId != event.conversation.id) notifications.showAlert(event)
      }
      is WatchEvent.Message -> {
        updateEntry(event.conversation.id) { entry ->
          val activity = maxOf(entry.activity, event.activity)
          entry.copy(activity = activity, expiresAt = maxOf(entry.expiresAt, activity + Protocol.MESSAGE_LIFETIME_MS))
        }
        appendEventMessage(event.conversation, event.message)
      }
      is WatchEvent.Unread -> updateEntry(event.conversation.id) { entry ->
        val activity = maxOf(entry.activity, event.activity)
        entry.copy(
          unread = event.unread,
          activity = activity,
          expiresAt = maxOf(entry.expiresAt, activity + Protocol.MESSAGE_LIFETIME_MS),
        )
      }
      is WatchEvent.State -> updateEntry(event.conversation.id) { entry -> entry.copy(state = event.state) }
      is WatchEvent.DeliveryEvent -> applyDelivery(event)
    }
    markPayload()
    scheduleExpiry()
  }

  private fun appendEventMessage(conversation: WatchConversation, message: ThreadMessage) {
    val current = _threads.value[conversation.id] ?: return
    if (current.messages.any { it.id == message.id }) return
    val messages = (current.messages + message)
      .sortedBy { it.timestamp }
      .takeLast(Protocol.MAX_THREAD_MESSAGES)
    _threads.value = _threads.value + (conversation.id to current.copy(messages = messages))
  }

  private suspend fun applyDelivery(event: WatchEvent.DeliveryEvent) {
    val current = _threads.value[event.conversation.id] ?: return
    var changed = false
    val messages = current.messages.map { message ->
      val match = (event.commandId != null && message.id == event.commandId) || message.id == event.messageId
      if (!match || message.delivery == event.status) message else {
        changed = true
        message.copy(delivery = event.status)
      }
    }
    if (changed) _threads.value = _threads.value + (event.conversation.id to current.copy(messages = messages))
    if (event.status == Delivery.FAILED) {
      current.messages
        .firstOrNull { it.id == event.commandId || it.id == event.messageId }
        ?.text
        ?.takeIf { it.isNotBlank() }
        ?.let { runCatching { store.setDraft(event.conversation.id, it) } }
    }
  }

  private fun updateEntry(id: String, transform: (SnapshotEntry) -> SnapshotEntry) {
    val current = _entries.value
    val index = current.indexOfFirst { it.id == id }
    if (index < 0) return
    val updated = current.toMutableList()
    updated[index] = transform(updated[index])
    _entries.value = updated.sortedWith(compareByDescending<SnapshotEntry> { it.activity }.thenBy { it.label.lowercase() })
  }

  private suspend fun loadThread(conversation: WatchConversation) {
    awaitReady()
    val now = System.currentTimeMillis()
    val cached = _threads.value[conversation.id]
    // v1 phone services do not push live message events, so re-fetch when the
    // user opens a thread. The short window only debounces repeated taps.
    if (cached != null && now - cached.receivedAt < THREAD_OPEN_CACHE_MS) return
    val stamp = bridges.stamp()
    val bridge = acceptedBridgeId ?: return

    _loadingThreads.value = _loadingThreads.value + conversation.id
    try {
      val response = request("thread.get", conversation)
      when {
        response.ok && response.thread != null -> {
          // A wipe, disable or bridge rotation while the RPC was in flight
          // must win over the late page.
          bridgeMutex.withLock {
            if (bridges.accepts(stamp, bridge))
              _threads.value = _threads.value + (conversation.id to response.thread)
          }
        }
        response.reason == "phone-app-inactive" || response.reason == "timeout" -> _reachable.value = false
      }
    } catch (error: WatchError) {
      if (error.reason == "phone-app-inactive" || error.reason == "timeout") _reachable.value = false
    } catch (_: Exception) {
      // Keep the list usable; the thread screen explains that the phone is away.
    } finally {
      _loadingThreads.value = _loadingThreads.value - conversation.id
    }
  }

  private suspend fun refreshFromPhone() {
    try {
      val response = request("refresh")
      if (response.ok) {
        val snapshot = response.snapshot
        if (snapshot != null) acceptSnapshot(snapshot) else readSnapshotAndHandle()
      } else if (response.reason == "phone-app-inactive" || response.reason == "timeout") {
        _reachable.value = false
      }
    } catch (error: WatchError) {
      if (error.reason == "phone-app-inactive" || error.reason == "timeout") _reachable.value = false
    } catch (_: Exception) {
      _reachable.value = false
    } finally {
      _loaded.value = true
    }
  }

  private suspend fun request(type: String, conversation: WatchConversation? = null, text: String? = null): WatchResponse {
    awaitReady()
    val bridgeId = acceptedBridgeId ?: throw WatchError("disabled")
    return request(WatchCommands.build(bridgeId, type, conversation, text))
  }

  private suspend fun request(command: WatchCommandRequest): WatchResponse {
    awaitReady()
    val bytes = try {
      sendRequest(command)
    } catch (error: WatchError) {
      throw error
    } catch (_: Exception) {
      _reachable.value = false
      throw WatchError("phone-app-inactive")
    }
    if (bytes.size > Protocol.MAX_RPC_RESPONSE_BYTES) throw WatchError("invalid")
    val response = WatchResponse.parse(
      String(bytes, StandardCharsets.UTF_8),
      command.id,
      System.currentTimeMillis(),
    ) ?: throw WatchError("invalid")
    if (response.bridgeId.isNotBlank()) {
      if (response.bridgeId != command.bridgeId) {
        if (!acceptEnvelope(response.bridgeId)) throw WatchError("invalid")
        scope.launch { readSnapshotAndHandle() }
      }
    } else if (response.ok) {
      throw WatchError("invalid")
    }
    if (response.reason == "phone-app-inactive" || response.reason == "timeout") {
      _reachable.value = false
    } else {
      _reachable.value = true
    }
    markPayload()
    return response
  }

  private suspend fun sendRequest(command: WatchCommandRequest): ByteArray {
    val first = resolveNode() ?: throw WatchError("phone-app-inactive")
    val payload = command.json.toByteArray(StandardCharsets.UTF_8)
    return try {
      messageClient.sendRequest(first, Protocol.RPC_PATH, payload).awaitResult()
    } catch (error: Exception) {
      phoneNodeId = null
      val second = resolveNode() ?: throw WatchError("phone-app-inactive")
      if (second == first) throw error
      messageClient.sendRequest(second, Protocol.RPC_PATH, payload).awaitResult()
    }
  }

  private suspend fun resolveNode(): String? {
    phoneNodeId?.let { return it }
    val info = runCatching {
      capabilityClient.getCapability(Protocol.PHONE_CAPABILITY, CapabilityClient.FILTER_REACHABLE).awaitResult()
    }.getOrNull() ?: return null
    return info.nodes.firstOrNull()?.id?.also {
      phoneNodeId = it
      _reachable.value = true
    }
  }

  private suspend fun acceptEnvelope(bridgeId: String): Boolean = bridgeMutex.withLock {
    acceptEnvelopeLocked(bridgeId)
  }

  /** Caller must hold [bridgeMutex]. */
  private suspend fun acceptEnvelopeLocked(bridgeId: String): Boolean {
    val previous = bridges.accepted
    return when (bridges.offer(bridgeId)) {
      BridgeLedger.Decision.IGNORED -> false
      BridgeLedger.Decision.UNCHANGED -> true
      BridgeLedger.Decision.ACCEPTED -> {
        // Rotating away from a live bridge retires the old id so a delayed
        // snapshot or event from it cannot be mistaken for a new session.
        if (previous != null || _entries.value.isNotEmpty() || _threads.value.isNotEmpty()) {
          purgeContent(clearDrafts = true)
        }
        runCatching { store.setAcceptedBridgeId(bridgeId) }
        if (previous != null) runCatching { store.setRetiredBridgeIds(bridges.retiredIds()) }
        true
      }
    }
  }

  private suspend fun retireBridge(bridgeId: String) = bridgeMutex.withLock {
    val cleared = bridges.retire(bridgeId)
    runCatching { store.setRetiredBridgeIds(bridges.retiredIds()) }
    if (cleared) clearAcceptedLocked()
  }

  /** A deleted snapshot DataItem is the phone's durable clear; retire the id too. */
  private suspend fun retireAccepted() = bridgeMutex.withLock {
    bridges.retireAccepted()
    runCatching { store.setRetiredBridgeIds(bridges.retiredIds()) }
    clearAcceptedLocked()
  }

  /** Caller must hold [bridgeMutex]. */
  private suspend fun clearAcceptedLocked() {
    purgeContent(clearDrafts = true)
    bridges.clearAccepted()
    runCatching { store.setAcceptedBridgeId(null) }
    lastPayloadAt = 0
    runCatching { store.setLastPayloadAt(0) }
  }

  /** Caller must hold [bridgeMutex] or accept a best-effort clear from a command path. */
  private suspend fun purgeContent(clearDrafts: Boolean) {
    // Invalidate any RPC or focus fetch already in flight so it cannot restore
    // content after a wipe, disable or bridge rotation.
    bridges.invalidate()
    _entries.value = emptyList()
    _threads.value = emptyMap()
    _loadingThreads.value = emptySet()
    focusedId = null
    expiryJob?.cancel()
    expiryJob = null
    notifications.cancelAll()
    if (clearDrafts) runCatching { store.clearDrafts() }
  }

  private fun scheduleExpiry() {
    expiryJob?.cancel()
    expiryJob = scope.launch {
      val now = System.currentTimeMillis()
      val deadlines = _entries.value.map { it.expiresAt } +
        listOfNotNull(lastDraftAt()?.plus(Protocol.MESSAGE_LIFETIME_MS))
      val next = deadlines.minOrNull() ?: return@launch
      val delayMs = next - now
      if (delayMs > 0) delay(delayMs)
      pruneExpired()
    }
  }

  private suspend fun pruneExpired() = bridgeMutex.withLock {
    val now = System.currentTimeMillis()
    _entries.value = _entries.value.filter { it.expiresAt > now }
    _threads.value = _threads.value.filterValues { now - it.receivedAt < Protocol.MESSAGE_LIFETIME_MS }
    // Drafts share the message lifetime, so a failed reply cannot outlive the
    // conversation content it answers.
    if (lastDraftAt()?.let { now - it > Protocol.MESSAGE_LIFETIME_MS } == true) {
      runCatching { store.clearDrafts() }
    }
    if (lastPayloadAt > 0 && now - lastPayloadAt > Protocol.PURGE_AFTER_SILENCE_MS) {
      // Persist the reset before purging: purgeContent cancels this timer job,
      // which would cancel a later suspending write.
      lastPayloadAt = 0
      runCatching { store.setLastPayloadAt(0) }
      purgeContent(clearDrafts = true)
    } else {
      scheduleExpiry()
    }
  }

  /** When the persisted drafts were last written, or null when there are none. */
  private suspend fun lastDraftAt(): Long? {
    val stored = runCatching { store.settings.first() }.getOrNull() ?: return null
    return if (stored.drafts.isEmpty() || stored.draftsAt <= 0L) null else stored.draftsAt
  }

  private fun markPayload() {
    val now = System.currentTimeMillis()
    lastPayloadAt = now
    if (now - lastPayloadPersist > 60_000) {
      lastPayloadPersist = now
      scope.launch { runCatching { store.setLastPayloadAt(now) } }
    }
  }

  private fun addPending(conversation: WatchConversation, commandId: String, text: String) {
    val current = _threads.value[conversation.id] ?: return
    if (current.messages.any { it.id == commandId }) return
    val message = ThreadMessage(
      id = commandId,
      sender = "You",
      text = text,
      timestamp = System.currentTimeMillis(),
      outgoing = true,
      delivery = Delivery.SENDING,
    )
    val messages = (current.messages + message).takeLast(Protocol.MAX_THREAD_MESSAGES)
    _threads.value = _threads.value + (conversation.id to current.copy(messages = messages))
  }

  private fun updatePending(conversation: WatchConversation, commandId: String, delivery: Delivery) {
    val current = _threads.value[conversation.id] ?: return
    var changed = false
    val messages = current.messages.map { message ->
      if (message.id != commandId || message.delivery == delivery) message else {
        changed = true
        message.copy(delivery = delivery)
      }
    }
    if (changed) _threads.value = _threads.value + (conversation.id to current.copy(messages = messages))
  }

  private suspend fun failSend(
    conversation: WatchConversation,
    commandId: String,
    text: String,
    reason: String,
  ): SendResult {
    updatePending(conversation, commandId, Delivery.FAILED)
    runCatching { store.setDraft(conversation.id, text) }
    return SendResult.Failure(reason)
  }
}

private suspend fun <T> Task<T>.awaitResult(): T = suspendCancellableCoroutine { continuation ->
  addOnSuccessListener { value -> if (continuation.isActive) continuation.resume(value) }
  addOnFailureListener { error -> if (continuation.isActive) continuation.resumeWithException(error) }
  addOnCanceledListener { continuation.cancel() }
}

/** Treat an immediate re-open as the same gesture; every other open re-fetches. */
private const val THREAD_OPEN_CACHE_MS = 10_000L

/** Remember enough rotated ids to reject late traffic without unbounded storage. */
private const val MAX_RETIRED_BRIDGES = 16

/** Minimum gap between snapshot-driven re-fetches of the focused thread. */
private const val FOCUSED_REFRESH_MS = 15_000L
