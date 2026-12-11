package io.github.hsoc.outlink.wear

/**
 * Wire constants shared with the phone bridge. These values mirror
 * `src/services/watch/limits.ts` and `src/services/watch/types.ts`; change the
 * TypeScript source first and keep this object in lockstep.
 */
object Protocol {
  const val SCHEMA = 1

  const val SNAPSHOT_PATH = "/outlink/snapshot"
  const val EVENT_PATH = "/outlink/event"
  const val RPC_PATH = "/outlink/rpc"
  const val WIPE_PATH = "/outlink/wipe"

  const val PHONE_CAPABILITY = "outlink_phone"
  const val WATCH_CAPABILITY = "outlink_watch"

  const val MAX_CONVERSATIONS = 64
  const val MAX_THREAD_MESSAGES = 50
  const val MAX_THREAD_BYTES = 64 * 1024
  const val MAX_SNAPSHOT_BYTES = 32 * 1024
  const val MAX_REPLY_BYTES = 255
  const val MAX_COMMAND_BYTES = 8 * 1024

  /** Defensive cap for one RPC response; the phone bounds a thread to 64 KiB. */
  const val MAX_RPC_RESPONSE_BYTES = 128 * 1024

  const val MAX_COMMANDS_PER_MINUTE = 20
  const val MAX_COMMANDS_IN_FLIGHT = 8
  const val DEDUPE_MS = 10 * 60 * 1000L

  const val MESSAGE_LIFETIME_MS = 6 * 60 * 60 * 1000L
  const val PURGE_AFTER_SILENCE_MS = 24 * 60 * 60 * 1000L

  const val PREVIEW_LIMIT = 80
  const val TEXT_LIMIT = 4096
  const val SENDER_LIMIT = 64
  const val LABEL_LIMIT = 64

  const val CASHU_PLACEHOLDER = "[Cashu token — open on phone]"
  const val ATTACHMENT_PLACEHOLDER = "[Attachment — open on phone]"

  private val CONTROL = Regex("[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F]")
  private val BIDI = Regex("[\\u061C\\u200E\\u200F\\u202A-\\u202E\\u2066-\\u2069]")
  private val CASHU = Regex("(?:^|[^A-Za-z0-9])(?:OLC1:|(?:cashu:)?cashu[AB][0-9A-Za-z])")
  private val ATTACHMENT = Regex("\\[(?:attachment|voice note|voice-note)]|^outlink\\.(?:jpg|png|webp|m4a)\\b", RegexOption.IGNORE_CASE)
  private val GROUP_COMMAND = Regex("^/group(?:\\s|$)", RegexOption.IGNORE_CASE)

  fun utf8Length(value: String): Int = value.toByteArray(Charsets.UTF_8).size

  /** The phone strips control characters from replies; the watch repeats it defensively. */
  fun sanitizeReply(value: String): String = value.replace(CONTROL, "").trim()

  fun containsCashuToken(value: String): Boolean = CASHU.containsMatchIn(value)

  fun containsAttachmentMarker(value: String): Boolean = ATTACHMENT.containsMatchIn(value)

  fun isGroupCommand(value: String): Boolean = GROUP_COMMAND.containsMatchIn(value)

  fun sanitizeWatchText(value: String): String = value.replace(BIDI, "").replace(CONTROL, " ")

  /** Truncate on a code-point boundary so a surrogate pair is never split. */
  fun truncate(value: String, max: Int): String {
    if (value.length <= max) return value
    val output = StringBuilder(max)
    var index = 0
    while (index < value.length) {
      val codePoint = value.codePointAt(index)
      val count = Character.charCount(codePoint)
      if (output.length + count > max) break
      output.appendCodePoint(codePoint)
      index += count
    }
    return output.toString()
  }

  /** Phone-side redaction is authoritative; this is a defensive second pass. */
  fun safeText(value: String, limit: Int): String {
    if (containsCashuToken(value)) return CASHU_PLACEHOLDER
    if (containsAttachmentMarker(value)) return ATTACHMENT_PLACEHOLDER
    return truncate(sanitizeWatchText(value).trim(), limit)
  }
}
