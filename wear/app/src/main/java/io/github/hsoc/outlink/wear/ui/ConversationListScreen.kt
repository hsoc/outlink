package io.github.hsoc.outlink.wear.ui

import android.text.format.DateUtils
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.wear.compose.foundation.ScrollInfoProvider
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.Card
import androidx.wear.compose.material3.ListHeader
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.ScreenScaffold
import androidx.wear.compose.material3.Text
import io.github.hsoc.outlink.wear.data.RouteState
import io.github.hsoc.outlink.wear.data.SnapshotEntry
import io.github.hsoc.outlink.wear.data.WatchRepository

@Composable
fun ConversationListScreen(
  repository: WatchRepository,
  onOpen: (io.github.hsoc.outlink.wear.data.WatchConversation) -> Unit,
  onSettings: () -> Unit,
) {
  val entries by repository.entries.collectAsState()
  val reachable by repository.reachable.collectAsState()
  val loaded by repository.loaded.collectAsState()
  val listState = rememberScalingLazyListState()

  LaunchedEffect(reachable) {
    if (reachable && entries.isEmpty()) repository.refresh()
  }

  ScreenScaffold(scrollInfoProvider = ScrollInfoProvider(listState)) { padding ->
    ScalingLazyColumn(
      state = listState,
      contentPadding = padding,
    ) {
      item { ListHeader { Text("Outlink") } }
      item { StatusCard(reachable, loaded, entries.size) }
      if (entries.isEmpty()) {
        item { HintCard(reachable, loaded) }
      } else {
        items(entries, key = { entry -> entry.id }) { entry ->
          ConversationCard(entry = entry, onClick = { onOpen(entry.conversation) })
        }
      }
      item {
        Button(onClick = { repository.refresh() }, modifier = Modifier.fillMaxWidth()) {
          Text("Refresh")
        }
      }
      item {
        Button(onClick = onSettings, modifier = Modifier.fillMaxWidth()) {
          Text("Settings")
        }
      }
    }
  }
}

@Composable
private fun StatusCard(reachable: Boolean, loaded: Boolean, count: Int) {
  Card(
    modifier = Modifier.fillMaxWidth(),
    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
  ) {
    Column(modifier = Modifier.fillMaxWidth()) {
      Text(
        text = when {
          !loaded -> "Loading…"
          reachable -> "Phone connected"
          else -> "Phone not connected"
        },
        style = MaterialTheme.typography.titleSmall,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
      Text(
        text = when {
          !loaded -> "Reading the phone snapshot"
          count > 0 && reachable -> "$count conversations"
          count > 0 -> "Showing cached conversations"
          reachable -> "No conversations yet"
          else -> "Open Outlink on your phone"
        },
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
      )
    }
  }
}

@Composable
private fun HintCard(reachable: Boolean, loaded: Boolean) {
  if (!loaded) return
  Card(
    modifier = Modifier.fillMaxWidth(),
    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
  ) {
    Text(
      text = if (reachable) {
        "Message someone on your phone to start a conversation."
      } else {
        "Open Outlink on your phone, then enable the watch companion in Settings."
      },
      style = MaterialTheme.typography.bodySmall,
    )
  }
}

@Composable
private fun ConversationCard(entry: SnapshotEntry, onClick: () -> Unit) {
  Card(
    onClick = onClick,
    modifier = Modifier.fillMaxWidth(),
    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.SpaceBetween,
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(
        text = entry.label,
        style = MaterialTheme.typography.titleSmall,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f),
      )
      if (entry.unread > 0) {
        Text(
          text = if (entry.unread > 99) "99+" else entry.unread.toString(),
          style = MaterialTheme.typography.titleSmall,
          color = MaterialTheme.colorScheme.primary,
        )
      }
    }
    Text(
      text = subtitle(entry),
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
    Text(
      text = relativeTime(entry.activity),
      style = MaterialTheme.typography.labelSmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      maxLines = 1,
    )
  }
}

private fun subtitle(entry: SnapshotEntry): String {
  val parts = mutableListOf(entry.conversation.kindLabel())
  if (entry.state == RouteState.PAUSED) parts += "unavailable"
  if (!entry.replyable) parts += "read-only"
  return parts.joinToString(" • ")
}

internal fun relativeTime(timestamp: Long): String {
  if (timestamp <= 0L) return ""
  return DateUtils.getRelativeTimeSpanString(
    timestamp,
    System.currentTimeMillis(),
    DateUtils.MINUTE_IN_MILLIS,
    DateUtils.FORMAT_ABBREV_RELATIVE,
  ).toString()
}
