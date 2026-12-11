package io.github.hsoc.outlink.wear.service

import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.WearableListenerService
import io.github.hsoc.outlink.wear.data.WatchGraph

/** Play services owns this lifecycle; hand events to the shared repository and return. */
class WatchListenerService : WearableListenerService() {
  override fun onMessageReceived(messageEvent: MessageEvent) {
    WatchGraph.repository(this).handleMessage(messageEvent)
  }

  override fun onDataChanged(dataEvents: DataEventBuffer) {
    WatchGraph.repository(this).handleDataChanged(dataEvents)
  }
}
