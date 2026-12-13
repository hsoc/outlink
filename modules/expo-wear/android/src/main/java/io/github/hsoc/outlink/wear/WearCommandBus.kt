package io.github.hsoc.outlink.wear

import android.os.Handler
import android.os.Looper
import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.TaskCompletionSource
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Bridges Data Layer RPCs to the React bridge. The listener service may be
 * woken without the JS runtime; in that case it answers `phone-app-inactive`
 * instead of blocking or starting work that cannot complete.
 */
internal object WearCommandBus {
  fun interface Consumer {
    fun onCommand(requestId: String, nodeId: String, path: String, data: String)
  }

  private const val TIMEOUT_MS = 15_000L
  private val handler = Handler(Looper.getMainLooper())
  private val pending = ConcurrentHashMap<String, TaskCompletionSource<ByteArray>>()

  @Volatile private var consumer: Consumer? = null
  @Volatile var onAvailable: (() -> Unit)? = null

  fun register(value: Consumer?) { consumer = value }

  fun request(nodeId: String, path: String, request: ByteArray): Task<ByteArray> {
    val source = TaskCompletionSource<ByteArray>()
    val active = consumer
    if (active == null) {
      source.setResult(rejected("phone-app-inactive"))
      return source.task
    }
    val id = UUID.randomUUID().toString()
    pending[id] = source
    handler.postDelayed({ resolve(id, rejected("timeout")) }, TIMEOUT_MS)
    onAvailable?.invoke()
    try {
      active.onCommand(id, nodeId, path, String(request, StandardCharsets.UTF_8))
    } catch (error: Exception) {
      resolve(id, rejected("invalid"))
    }
    return source.task
  }

  fun respond(requestId: String, body: String) {
    resolve(requestId, body.toByteArray(StandardCharsets.UTF_8))
  }

  private fun resolve(id: String, bytes: ByteArray) {
    pending.remove(id)?.trySetResult(bytes)
  }

  private fun rejected(reason: String): ByteArray =
    """{"schema":1,"bridgeId":"","id":"unknown","ok":false,"reason":"$reason"}"""
      .toByteArray(StandardCharsets.UTF_8)
}
