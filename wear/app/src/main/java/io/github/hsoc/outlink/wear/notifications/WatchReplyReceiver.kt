package io.github.hsoc.outlink.wear.notifications

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.RemoteInput
import io.github.hsoc.outlink.wear.data.WatchConversation
import io.github.hsoc.outlink.wear.data.WatchGraph
import org.json.JSONObject

/** Handles the notification RemoteInput reply without opening the app. */
class WatchReplyReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val results = RemoteInput.getResultsFromIntent(intent) ?: return
    val text = results.getCharSequence(WatchNotifications.REPLY_KEY)?.toString()?.trim().orEmpty()
    if (text.isEmpty()) return
    val raw = intent.getStringExtra(WatchNotifications.EXTRA_CONVERSATION) ?: return
    val conversation = runCatching { WatchConversation.parse(JSONObject(raw)) }.getOrNull() ?: return
    val pending = goAsync()
    WatchGraph.repository(context).sendFromNotification(conversation, text) { pending.finish() }
  }
}
