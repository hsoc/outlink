package io.github.hsoc.outlink.wear.data

import io.github.hsoc.outlink.wear.Protocol
import java.util.UUID
import org.json.JSONObject

object WatchCommands {
  private val TYPES = setOf("send", "thread.get", "focus", "blur", "refresh", "resync")

  fun newId(): String = "cmd-${UUID.randomUUID()}"

  fun build(
    bridgeId: String,
    type: String,
    conversation: WatchConversation? = null,
    text: String? = null,
    now: Long = System.currentTimeMillis(),
    id: String = newId(),
  ): WatchCommandRequest {
    require(type in TYPES) { "Unknown command type: $type" }
    val root = JSONObject()
      .put("schema", Protocol.SCHEMA)
      .put("bridgeId", bridgeId)
      .put("id", id)
      .put("type", type)
      .put("createdAt", now)
    if (conversation != null) root.put("conversation", conversation.toJson())
    if (text != null) root.put("text", text)
    val json = root.toString()
    check(Protocol.utf8Length(json) <= Protocol.MAX_COMMAND_BYTES) { "Command too large" }
    return WatchCommandRequest(id, bridgeId, json)
  }
}
