package io.github.hsoc.outlink.wear.data

import io.github.hsoc.outlink.wear.Protocol
import org.json.JSONArray
import org.json.JSONObject

enum class RouteState(val wire: String, val label: String) {
  READY("ready", "Connected"),
  PAUSED("paused", "Unavailable");

  companion object {
    fun parse(value: String?): RouteState = if (value == PAUSED.wire) PAUSED else READY
  }
}

enum class Delivery(val wire: String) {
  QUEUED("queued"),
  SENDING("sending"),
  SENT("sent"),
  DELIVERED("delivered"),
  READ("read"),
  FAILED("failed");

  companion object {
    fun parse(value: String?): Delivery? = entries.firstOrNull { it.wire == value }
  }
}

/** A conversation is the phone's existing scope tuple; labels stay on the phone. */
data class WatchConversation(
  val kind: Kind,
  val transport: Transport,
  val area: String? = null,
  val peer: String? = null,
  val group: String? = null,
) {
  enum class Kind(val wire: String) { PUBLIC("public"), DM("dm"), GROUP("group") }
  enum class Transport(val wire: String) { MESH("mesh"), GEO("geo") }

  /** Derived key, never persisted independently of the tuple. */
  val id: String
    get() = when (kind) {
      Kind.PUBLIC -> if (transport == Transport.MESH) "mesh:public" else "geo:$area:public"
      Kind.DM -> if (transport == Transport.MESH) "mesh:dm:$peer" else "geo:$area:dm:$peer"
      Kind.GROUP -> "mesh:group:$group"
    }

  val replyable: Boolean get() = kind != Kind.PUBLIC

  fun toJson(): JSONObject {
    val json = JSONObject()
      .put("kind", kind.wire)
      .put("transport", transport.wire)
    when (kind) {
      Kind.PUBLIC -> if (transport == Transport.GEO) json.put("area", area)
      Kind.DM -> {
        if (transport == Transport.GEO) json.put("area", area)
        json.put("peer", peer)
      }
      Kind.GROUP -> json.put("group", group)
    }
    return json
  }

  fun kindLabel(): String = when (kind) {
    Kind.GROUP -> "Group"
    Kind.PUBLIC -> if (transport == Transport.GEO) "Location channel" else "Nearby channel"
    Kind.DM -> if (transport == Transport.GEO) "Location DM" else "Nearby DM"
  }

  fun defaultLabel(): String = when (kind) {
    Kind.GROUP -> group ?: "Group"
    Kind.PUBLIC -> if (transport == Transport.GEO) "#${area ?: "area"}" else "Nearby"
    Kind.DM -> peer?.take(8) ?: "Direct message"
  }

  companion object {
    private val HEX16 = Regex("^[0-9a-f]{16}$", RegexOption.IGNORE_CASE)
    private val HEX64 = Regex("^[0-9a-f]{64}$", RegexOption.IGNORE_CASE)
    private val AREA = Regex("^[0-9a-z]{1,13}$", RegexOption.IGNORE_CASE)
    private val GROUP = Regex("^[0-9a-f:]{16,140}$", RegexOption.IGNORE_CASE)

    /** Parse untrusted watch input into a descriptor the phone can resolve. */
    fun parse(json: JSONObject?): WatchConversation? {
      if (json == null) return null
      val kind = json.string("kind")
      val transport = json.string("transport")
      if (transport == Transport.MESH.wire) {
        return when (kind) {
          Kind.PUBLIC.wire -> WatchConversation(Kind.PUBLIC, Transport.MESH)
          Kind.DM.wire -> {
            val peer = json.string("peer")?.takeIf { HEX16.matches(it) }?.lowercase() ?: return null
            WatchConversation(Kind.DM, Transport.MESH, peer = peer)
          }
          Kind.GROUP.wire -> {
            val group = json.string("group")?.takeIf { GROUP.matches(it) }?.lowercase() ?: return null
            WatchConversation(Kind.GROUP, Transport.MESH, group = group)
          }
          else -> null
        }
      }
      if (transport == Transport.GEO.wire) {
        val area = json.string("area")?.takeIf { AREA.matches(it) }?.lowercase() ?: return null
        return when (kind) {
          Kind.PUBLIC.wire -> WatchConversation(Kind.PUBLIC, Transport.GEO, area = area)
          Kind.DM.wire -> {
            val peer = json.string("peer")?.takeIf { HEX64.matches(it) }?.lowercase() ?: return null
            WatchConversation(Kind.DM, Transport.GEO, area = area, peer = peer)
          }
          else -> null
        }
      }
      return null
    }
  }
}

data class SnapshotEntry(
  val id: String,
  val conversation: WatchConversation,
  val label: String,
  val unread: Int,
  val activity: Long,
  val expiresAt: Long,
  val replyable: Boolean,
  val state: RouteState,
)

data class WatchSnapshot(
  val bridgeId: String,
  val generatedAt: Long,
  val conversations: List<SnapshotEntry>,
) {
  companion object {
    fun parse(raw: String, now: Long): WatchSnapshot? {
      val json = runCatching { JSONObject(raw) }.getOrNull() ?: return null
      return parse(json, now)
    }

    fun parse(json: JSONObject, now: Long): WatchSnapshot? {
      if (json.int("schema") != Protocol.SCHEMA) return null
      val bridgeId = json.string("bridgeId")?.takeIf { it.isNotBlank() } ?: return null
      val generatedAt = json.long("generatedAt") ?: now
      val array = json.optJSONArray("conversations") ?: JSONArray()
      val entries = ArrayList<SnapshotEntry>(minOf(array.length(), Protocol.MAX_CONVERSATIONS))
      for (index in 0 until array.length()) {
        if (entries.size >= Protocol.MAX_CONVERSATIONS) break
        val item = array.optJSONObject(index) ?: continue
        val conversation = WatchConversation.parse(item.optJSONObject("conversation")) ?: continue
        val activity = item.long("activity") ?: 0L
        val label = Protocol.truncate(
          Protocol.sanitizeWatchText(item.string("label") ?: conversation.defaultLabel()).trim(),
          Protocol.LABEL_LIMIT,
        ).ifBlank { conversation.defaultLabel() }
        entries += SnapshotEntry(
          id = conversation.id,
          conversation = conversation,
          label = label,
          unread = (item.int("unread") ?: 0).coerceIn(0, 9_999),
          activity = activity,
          expiresAt = item.long("expiresAt") ?: (activity + Protocol.MESSAGE_LIFETIME_MS),
          replyable = conversation.replyable && (item.boolean("replyable") ?: true),
          state = RouteState.parse(item.string("state")),
        )
      }
      return WatchSnapshot(bridgeId, generatedAt, entries)
    }
  }
}

data class ThreadMessage(
  val id: String,
  val sender: String,
  val text: String,
  val timestamp: Long,
  val outgoing: Boolean,
  val delivery: Delivery? = null,
)

data class WatchThread(
  val conversation: WatchConversation,
  val messages: List<ThreadMessage>,
  val generatedAt: Long,
  /** Local receipt time used for the six-hour cache deadline. */
  val receivedAt: Long,
) {
  companion object {
    fun parse(json: JSONObject, now: Long): WatchThread? {
      val conversation = WatchConversation.parse(json.optJSONObject("conversation")) ?: return null
      val generatedAt = json.long("generatedAt") ?: now
      val array = json.optJSONArray("messages") ?: JSONArray()
      val messages = ArrayList<ThreadMessage>(minOf(array.length(), Protocol.MAX_THREAD_MESSAGES))
      var bytes = 0
      for (index in 0 until array.length()) {
        if (messages.size >= Protocol.MAX_THREAD_MESSAGES) break
        val item = array.optJSONObject(index) ?: continue
        val id = item.string("id")?.takeIf { it.isNotBlank() } ?: continue
        val text = Protocol.safeText(item.string("text") ?: "", Protocol.TEXT_LIMIT)
        val sender = Protocol.truncate(
          Protocol.sanitizeWatchText(item.string("sender") ?: "").trim(),
          Protocol.SENDER_LIMIT,
        )
        bytes += Protocol.utf8Length(text) + Protocol.utf8Length(sender) + 64
        if (bytes > Protocol.MAX_THREAD_BYTES) break
        messages += ThreadMessage(
          id = id,
          sender = sender,
          text = text,
          timestamp = item.long("timestamp") ?: 0L,
          outgoing = item.boolean("outgoing") ?: false,
          delivery = Delivery.parse(item.string("delivery")),
        )
      }
      return WatchThread(conversation, messages, generatedAt, receivedAt = now)
    }
  }
}

sealed interface WatchEvent {
  val conversation: WatchConversation

  data class Message(
    override val conversation: WatchConversation,
    val message: ThreadMessage,
    val activity: Long,
  ) : WatchEvent

  data class Unread(
    override val conversation: WatchConversation,
    val unread: Int,
    val activity: Long,
  ) : WatchEvent

  data class State(
    override val conversation: WatchConversation,
    val state: RouteState,
  ) : WatchEvent

  data class Alert(
    override val conversation: WatchConversation,
    val messageId: String,
    val sender: String,
    val text: String,
    val timestamp: Long,
    val kind: String,
  ) : WatchEvent

  data class DeliveryEvent(
    override val conversation: WatchConversation,
    val messageId: String,
    val status: Delivery,
    val commandId: String?,
    val reason: String?,
  ) : WatchEvent

  companion object {
    fun parse(json: JSONObject, now: Long): WatchEvent? {
      val type = json.string("type") ?: return null
      val conversation = WatchConversation.parse(json.optJSONObject("conversation")) ?: return null
      return when (type) {
        "message" -> {
          val item = json.optJSONObject("message") ?: return null
          val message = ThreadMessage(
            id = item.string("id")?.takeIf { it.isNotBlank() } ?: return null,
            sender = Protocol.truncate(
              Protocol.sanitizeWatchText(item.string("sender") ?: "").trim(),
              Protocol.SENDER_LIMIT,
            ),
            text = Protocol.safeText(item.string("text") ?: "", Protocol.TEXT_LIMIT),
            timestamp = item.long("timestamp") ?: now,
            outgoing = item.boolean("outgoing") ?: false,
            delivery = Delivery.parse(item.string("delivery")),
          )
          Message(conversation, message, json.long("activity") ?: message.timestamp)
        }
        "unread" -> Unread(
          conversation,
          (json.int("unread") ?: 0).coerceIn(0, 9_999),
          json.long("activity") ?: 0L,
        )
        "state" -> State(conversation, RouteState.parse(json.string("state")))
        "alert" -> Alert(
          conversation = conversation,
          messageId = json.string("messageId") ?: "",
          sender = Protocol.truncate(
            Protocol.sanitizeWatchText(json.string("sender") ?: "").trim(),
            Protocol.SENDER_LIMIT,
          ),
          text = Protocol.safeText(json.string("text") ?: "", Protocol.PREVIEW_LIMIT),
          timestamp = json.long("timestamp") ?: now,
          kind = if (json.string("kind") == "public") "public" else "private",
        )
        "delivery" -> {
          val status = Delivery.parse(json.string("status")) ?: return null
          DeliveryEvent(
            conversation = conversation,
            messageId = json.string("messageId") ?: "",
            status = status,
            commandId = json.string("commandId"),
            reason = json.string("reason"),
          )
        }
        else -> null
      }
    }
  }
}

data class WatchCommandRequest(val id: String, val bridgeId: String, val json: String)

data class WatchResponse(
  val bridgeId: String,
  val id: String,
  val ok: Boolean,
  val reason: String?,
  val thread: WatchThread?,
  val snapshot: WatchSnapshot?,
) {
  companion object {
    fun parse(raw: String, expectedId: String, now: Long): WatchResponse? {
      val json = runCatching { JSONObject(raw) }.getOrNull() ?: return null
      if (json.int("schema") != Protocol.SCHEMA) return null
      val id = json.string("id") ?: return null
      val ok = json.boolean("ok") ?: return null
      // The phone module answers `phone-app-inactive` before JS sees the command,
      // so that response carries the placeholder id `unknown`.
      if (id != expectedId && (id != "unknown" || ok)) return null
      val bridgeId = json.string("bridgeId") ?: ""
      if (ok && bridgeId.isBlank()) return null
      return WatchResponse(
        bridgeId = bridgeId,
        id = id,
        ok = ok,
        reason = json.string("reason"),
        thread = json.optJSONObject("thread")?.let { WatchThread.parse(it, now) },
        snapshot = json.optJSONObject("snapshot")?.let { WatchSnapshot.parse(it, now) },
      )
    }
  }
}

internal fun JSONObject.string(name: String): String? = opt(name) as? String

internal fun JSONObject.long(name: String): Long? = (opt(name) as? Number)?.toLong()

internal fun JSONObject.int(name: String): Int? = (opt(name) as? Number)?.toInt()

internal fun JSONObject.boolean(name: String): Boolean? = opt(name) as? Boolean
