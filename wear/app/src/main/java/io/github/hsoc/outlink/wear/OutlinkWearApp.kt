package io.github.hsoc.outlink.wear

import android.app.Application
import io.github.hsoc.outlink.wear.data.WatchGraph
import io.github.hsoc.outlink.wear.notifications.WatchNotifications

class OutlinkWearApp : Application() {
  override fun onCreate() {
    super.onCreate()
    WatchNotifications(this).ensureChannel()
    WatchGraph.repository(this).start()
  }
}
