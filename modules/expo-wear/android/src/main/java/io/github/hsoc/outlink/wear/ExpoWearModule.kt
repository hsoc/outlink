package io.github.hsoc.outlink.wear

import android.os.Handler
import android.os.Looper
import com.google.android.gms.wearable.CapabilityClient
import com.google.android.gms.wearable.Wearable
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicInteger

private const val WATCH_CAPABILITY = "outlink_watch"
private const val EVENT_PATH = "/outlink/event"
private const val WIPE_PATH = "/outlink/wipe"

class ExpoWearModule : Module() {
  private val handler = Handler(Looper.getMainLooper())

  override fun definition() = ModuleDefinition {
    Name("ExpoWear")

    Events("onCommand", "onAvailability")

    OnCreate {
      WearCommandBus.register(object : WearCommandBus.Consumer {
        override fun onCommand(requestId: String, nodeId: String, path: String, data: String) {
          handler.post {
            sendEvent("onCommand", mapOf(
              "requestId" to requestId,
              "nodeId" to nodeId,
              "path" to path,
              "data" to data,
            ))
          }
        }
      })
      WearCommandBus.onAvailable = {
        handler.post { sendEvent("onAvailability", mapOf("available" to true)) }
      }
    }

    OnDestroy {
      WearCommandBus.register(null)
      WearCommandBus.onAvailable = null
    }

    AsyncFunction("publishSnapshotAsync") { json: String, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) promise.reject("ERR_WEAR", "Application unavailable", null)
      else WearSnapshotWriter.publish(context, json)
        .addOnSuccessListener { promise.resolve() }
        .addOnFailureListener { promise.reject("ERR_WEAR", "Snapshot could not be published", it) }
    }

    AsyncFunction("sendEventAsync") { json: String, promise: Promise ->
      sendToWatches(EVENT_PATH, json, promise)
    }

    AsyncFunction("wipeAsync") { json: String, promise: Promise ->
      sendToWatches(WIPE_PATH, json, promise)
    }

    AsyncFunction("clearAsync") { promise: Promise ->
      val context = appContext.reactContext
      if (context == null) promise.reject("ERR_WEAR", "Application unavailable", null)
      else WearSnapshotWriter.clear(context)
        .addOnSuccessListener { promise.resolve() }
        .addOnFailureListener { promise.reject("ERR_WEAR", "Snapshot could not be cleared", it) }
    }

    AsyncFunction("nodesAsync") { promise: Promise ->
      val context = appContext.reactContext
      if (context == null) promise.reject("ERR_WEAR", "Application unavailable", null)
      else Wearable.getCapabilityClient(context)
        .getCapability(WATCH_CAPABILITY, CapabilityClient.FILTER_REACHABLE)
        .addOnSuccessListener { promise.resolve(it.nodes.size) }
        .addOnFailureListener { promise.reject("ERR_WEAR", "Wear OS unavailable", it) }
    }

    AsyncFunction("respondAsync") { requestId: String, json: String ->
      WearCommandBus.respond(requestId, json)
    }
  }

  private fun sendToWatches(path: String, json: String, promise: Promise) {
    val context = appContext.reactContext
    if (context == null) {
      promise.reject("ERR_WEAR", "Application unavailable", null)
      return
    }
    val capability = Wearable.getCapabilityClient(context)
      .getCapability(WATCH_CAPABILITY, CapabilityClient.FILTER_REACHABLE)
    capability.addOnFailureListener { promise.reject("ERR_WEAR", "Wear OS unavailable", it) }
    capability.addOnSuccessListener { info ->
      val nodes = info.nodes
      if (nodes.isEmpty()) {
        promise.resolve()
        return@addOnSuccessListener
      }
      val remaining = AtomicInteger(nodes.size)
      val message = json.toByteArray(StandardCharsets.UTF_8)
      for (node in nodes) {
        Wearable.getMessageClient(context)
          .sendMessage(node.id, path, message)
          .addOnCompleteListener { if (remaining.decrementAndGet() == 0) promise.resolve() }
      }
    }
  }
}
