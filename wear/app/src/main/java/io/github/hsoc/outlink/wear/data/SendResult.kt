package io.github.hsoc.outlink.wear.data

/** User-facing text for the machine reasons in docs/protocols/wear-bridge.md. */
object WatchReason {
  fun message(reason: String): String = when (reason) {
    "disabled" -> "Watch companion is off"
    "phone-app-inactive" -> "Open Outlink on your phone"
    "invalid" -> "Invalid reply"
    "unsupported" -> "Not supported on the watch"
    "not-found" -> "Conversation closed"
    "blocked" -> "Conversation blocked"
    "empty" -> "Reply is empty"
    "too-long" -> "Reply is too long"
    "route-unavailable" -> "Route unavailable"
    "conversation-unavailable" -> "Conversation unavailable"
    "rate-limited" -> "Too many replies, try again"
    "busy" -> "Phone is busy"
    "send-failed" -> "Could not send"
    "timeout" -> "Phone did not answer"
    else -> "Could not send"
  }
}

sealed interface SendResult {
  data class Success(val commandId: String) : SendResult
  data class Failure(val reason: String) : SendResult
}
