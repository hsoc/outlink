package io.github.hsoc.outlink.wear

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import io.github.hsoc.outlink.wear.data.WatchConversation
import io.github.hsoc.outlink.wear.data.WatchGraph
import io.github.hsoc.outlink.wear.notifications.WatchNotifications
import io.github.hsoc.outlink.wear.ui.OutlinkWearApp
import org.json.JSONObject

class MainActivity : ComponentActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    WatchGraph.repository(this).start()
    handleIntent(intent)
    setContent { OutlinkWearApp(WatchGraph.repository(this)) }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    handleIntent(intent)
  }

  private fun handleIntent(intent: Intent?) {
    val raw = intent?.getStringExtra(WatchNotifications.EXTRA_CONVERSATION) ?: return
    val conversation = runCatching { WatchConversation.parse(JSONObject(raw)) }.getOrNull() ?: return
    WatchGraph.repository(this).requestOpen(conversation)
    intent.removeExtra(WatchNotifications.EXTRA_CONVERSATION)
  }
}
