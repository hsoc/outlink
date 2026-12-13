package io.github.hsoc.outlink.wear.ui

import android.app.RemoteInput
import android.content.Context
import android.content.Intent
import android.text.format.DateFormat
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.foundation.ScrollInfoProvider
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.Card
import androidx.wear.compose.material3.CircularProgressIndicator
import androidx.wear.compose.material3.ListHeader
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.ScreenScaffold
import androidx.wear.compose.material3.Text
import androidx.wear.input.RemoteInputIntentHelper
import io.github.hsoc.outlink.wear.R
import io.github.hsoc.outlink.wear.data.Delivery
import io.github.hsoc.outlink.wear.data.SendResult
import io.github.hsoc.outlink.wear.data.ThreadMessage
import io.github.hsoc.outlink.wear.data.WatchConversation
import io.github.hsoc.outlink.wear.data.WatchReason
import io.github.hsoc.outlink.wear.data.WatchRepository
import io.github.hsoc.outlink.wear.notifications.WatchNotifications
import java.util.Date
import kotlinx.coroutines.launch

@Composable
fun ThreadScreen(
  repository: WatchRepository,
  conversation: WatchConversation,
  onBack: () -> Unit,
) {
  val context = LocalContext.current
  val scope = rememberCoroutineScope()
  val threads by repository.threads.collectAsState()
  val loading by repository.loadingThreads.collectAsState()
  val reachable by repository.reachable.collectAsState()
  val settings by repository.settings.collectAsState()
  val listState = rememberScalingLazyListState()

  val thread = threads[conversation.id]
  val draft = settings.drafts[conversation.id]
  var sending by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }

  fun send(text: String) {
    if (text.isBlank() || sending) return
    error = null
    sending = true
    scope.launch {
      when (val result = repository.send(conversation, text)) {
        is SendResult.Success -> Unit
        is SendResult.Failure -> error = WatchReason.message(result.reason)
      }
      sending = false
    }
  }

  val replyLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
    val data = result.data ?: return@rememberLauncherForActivityResult
    val text = RemoteInput.getResultsFromIntent(data)
      ?.getCharSequence(WatchNotifications.REPLY_KEY)
      ?.toString()
      ?.trim()
    if (!text.isNullOrEmpty()) send(text)
  }

  DisposableEffect(conversation.id) {
    repository.openThread(conversation)
    onDispose { repository.closeThread(conversation) }
  }

  ScreenScaffold(scrollInfoProvider = ScrollInfoProvider(listState)) { padding ->
    ScalingLazyColumn(
      state = listState,
      contentPadding = padding,
    ) {
      item { ListHeader { Text(conversation.defaultLabel()) } }
      item {
        ReplyControls(
          conversation = conversation,
          reachable = reachable,
          sending = sending,
          onReply = { replyLauncher.launch(replyInputIntent(context)) },
          onBack = onBack,
        )
      }
      if (error != null) {
        item { ErrorCard(error!!) }
      }
      if (draft != null) {
        item {
          RetryCard(
            draft = draft,
            sending = sending,
            enabled = reachable,
            onRetry = { send(draft) },
          )
        }
      }
      when {
        thread != null -> {
          val messages = thread.messages
            .sortedByDescending { it.timestamp }
            .distinctBy { it.id }
          items(messages, key = { it.id }) { message ->
            MessageCard(message, settings.largeText)
          }
        }
        loading.contains(conversation.id) -> {
          item { LoadingCard() }
        }
        else -> {
          item { EmptyThreadCard(reachable) }
        }
      }
    }
  }
}

@Composable
private fun ReplyControls(
  conversation: WatchConversation,
  reachable: Boolean,
  sending: Boolean,
  onReply: () -> Unit,
  onBack: () -> Unit,
) {
  Card(
    modifier = Modifier.fillMaxWidth(),
    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
  ) {
    if (!conversation.replyable) {
      Text(
        text = "Read-only channel",
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    } else {
      Button(
        onClick = onReply,
        enabled = reachable && !sending,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Text(if (sending) "Sending…" else "Reply")
      }
      if (!reachable) {
        Text(
          text = "Open Outlink on your phone to reply.",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
    }
    Button(onClick = onBack, modifier = Modifier.fillMaxWidth()) {
      Text("Back")
    }
  }
}

@Composable
private fun MessageCard(message: ThreadMessage, largeText: Boolean) {
  Card(
    modifier = Modifier.fillMaxWidth(),
    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.SpaceBetween,
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(
        text = if (message.outgoing) "You" else message.sender.ifBlank { "Unknown" },
        style = MaterialTheme.typography.labelMedium,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
      Text(
        text = DateFormat.getTimeFormat(LocalContext.current).format(Date(message.timestamp)),
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
    Text(
      text = message.text,
      style = MaterialTheme.typography.bodyMedium.copy(fontSize = if (largeText) 18.sp else 14.sp),
    )
    deliveryLabel(message.delivery)?.let { label ->
      Text(
        text = label,
        style = MaterialTheme.typography.labelSmall,
        color = if (message.delivery == Delivery.FAILED) MaterialTheme.colorScheme.error
        else MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }
}

@Composable
private fun RetryCard(draft: String, sending: Boolean, enabled: Boolean, onRetry: () -> Unit) {
  Card(
    modifier = Modifier.fillMaxWidth(),
    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
  ) {
    Text(
      text = "Not sent: $draft",
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      maxLines = 2,
      overflow = TextOverflow.Ellipsis,
    )
    Button(onClick = onRetry, enabled = enabled && !sending, modifier = Modifier.fillMaxWidth()) {
      Text("Retry")
    }
  }
}

@Composable
private fun ErrorCard(message: String) {
  Card(
    modifier = Modifier.fillMaxWidth(),
    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
  ) {
    Text(
      text = message,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.error,
    )
  }
}

@Composable
private fun LoadingCard() {
  Card(
    modifier = Modifier.fillMaxWidth(),
    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
  ) {
    CircularProgressIndicator(modifier = Modifier.padding(4.dp))
  }
}

@Composable
private fun EmptyThreadCard(reachable: Boolean) {
  Card(
    modifier = Modifier.fillMaxWidth(),
    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
  ) {
    Text(
      text = if (reachable) "No messages yet." else "Open Outlink on your phone to load this thread.",
      style = MaterialTheme.typography.bodySmall,
    )
  }
}

private fun deliveryLabel(delivery: Delivery?): String? = when (delivery) {
  Delivery.QUEUED -> "Queued"
  Delivery.SENDING -> "Sending…"
  Delivery.SENT -> "Sent"
  Delivery.DELIVERED -> "Delivered"
  Delivery.READ -> "Read"
  Delivery.FAILED -> "Not sent"
  null -> null
}

private fun replyInputIntent(context: Context): Intent {
  val remoteInput = RemoteInput.Builder(WatchNotifications.REPLY_KEY)
    .setLabel(context.getString(R.string.reply_label))
    .build()
  return RemoteInputIntentHelper.createActionRemoteInputIntent().apply {
    RemoteInputIntentHelper.putRemoteInputsExtra(this, listOf(remoteInput))
  }
}
