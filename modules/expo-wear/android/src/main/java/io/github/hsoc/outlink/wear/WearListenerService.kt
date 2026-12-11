package io.github.hsoc.outlink.wear

import com.google.android.gms.tasks.Task
import com.google.android.gms.wearable.WearableListenerService

/** Play services owns this lifecycle; hand the request to the bus and return. */
class WearListenerService : WearableListenerService() {
  override fun onRequest(nodeId: String, path: String, request: ByteArray): Task<ByteArray> =
    WearCommandBus.request(nodeId, path, request)
}
