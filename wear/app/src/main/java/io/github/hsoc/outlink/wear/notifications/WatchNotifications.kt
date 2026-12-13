package io.github.hsoc.outlink.wear.notifications

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import io.github.hsoc.outlink.wear.MainActivity
import io.github.hsoc.outlink.wear.R
import io.github.hsoc.outlink.wear.data.WatchConversation
import io.github.hsoc.outlink.wear.data.WatchEvent

/**
 * Watch-local alerts. The phone sends the already-redacted preview; this class
 * only renders it with a RemoteInput reply action.
 */
class WatchNotifications(private val context: Context) {
  private val manager = NotificationManagerCompat.from(context)

  fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val channel = NotificationChannel(
      CHANNEL_ID,
      context.getString(R.string.channel_alerts),
      NotificationManager.IMPORTANCE_HIGH,
    ).apply {
      description = context.getString(R.string.channel_alerts_description)
      setShowBadge(true)
      // A locked watch must not reveal private previews on the lock screen.
      lockscreenVisibility = Notification.VISIBILITY_PRIVATE
    }
    context.getSystemService(NotificationManager::class.java)?.createNotificationChannel(channel)
  }

  fun showAlert(event: WatchEvent.Alert) {
    if (!canNotify()) return
    val id = notificationId(event.conversation)
    val builder = base(event.conversation)
      .setContentTitle(event.sender.ifBlank { context.getString(R.string.app_name) })
      .setContentText(event.text)
      .setStyle(NotificationCompat.BigTextStyle().bigText(event.text))
      .setSubText(
        if (event.kind == "public") context.getString(R.string.notification_public)
        else context.getString(R.string.notification_private),
      )
      .setWhen(event.timestamp)
      .setShowWhen(true)
      .setContentIntent(openIntent(event.conversation, id))
    if (event.conversation.replyable) builder.addAction(replyAction(event.conversation, id))
    notifySafely(id, builder)
  }

  fun showFailure(conversation: WatchConversation, reason: String) {
    if (!canNotify()) return
    val id = notificationId(conversation)
    val builder = base(conversation)
      .setContentTitle(conversation.defaultLabel())
      .setContentText(context.getString(R.string.notification_reply_failed, reason))
      .setContentIntent(openIntent(conversation, id))
    if (conversation.replyable) builder.addAction(replyAction(conversation, id))
    notifySafely(id, builder)
  }

  fun cancel(conversation: WatchConversation) {
    manager.cancel(notificationId(conversation))
  }

  fun cancelAll() {
    manager.cancelAll()
  }

  fun notificationId(conversation: WatchConversation): Int = conversation.id.hashCode() and 0x7fffffff

  private fun base(conversation: WatchConversation): NotificationCompat.Builder =
    NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_outlink)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
      .setLocalOnly(true)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setGroup(GROUP)
      .setGroupSummary(false)
      .setContentIntent(openIntent(conversation, notificationId(conversation)))

  private fun openIntent(conversation: WatchConversation, id: Int): PendingIntent {
    val intent = Intent(context, MainActivity::class.java)
      .putExtra(EXTRA_CONVERSATION, conversation.toJson().toString())
      .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    return PendingIntent.getActivity(
      context,
      id,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun replyAction(conversation: WatchConversation, id: Int): NotificationCompat.Action {
    val remoteInput = RemoteInput.Builder(REPLY_KEY)
      .setLabel(context.getString(R.string.reply_label))
      .build()
    val intent = Intent(context, WatchReplyReceiver::class.java)
      .putExtra(EXTRA_CONVERSATION, conversation.toJson().toString())
      .putExtra(EXTRA_NOTIFICATION_ID, id)
    val pending = PendingIntent.getBroadcast(
      context,
      id,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
    )
    return NotificationCompat.Action.Builder(R.drawable.ic_outlink, context.getString(R.string.reply_label), pending)
      .addRemoteInput(remoteInput)
      .setAllowGeneratedReplies(true)
      .build()
  }

  private fun notifySafely(id: Int, builder: NotificationCompat.Builder) {
    runCatching { manager.notify(id, builder.build()) }
  }

  private fun canNotify(): Boolean =
    Build.VERSION.SDK_INT < 33 ||
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

  companion object {
    const val CHANNEL_ID = "outlink_messages"
    const val REPLY_KEY = "outlink_reply"
    const val EXTRA_CONVERSATION = "outlink_conversation"
    const val EXTRA_NOTIFICATION_ID = "outlink_notification_id"
    const val GROUP = "outlink"
  }
}
