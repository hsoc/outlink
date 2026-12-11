package io.github.hsoc.outlink.wear.ui

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.wear.compose.foundation.ScrollInfoProvider
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.ListHeader
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.ScreenScaffold
import androidx.wear.compose.material3.Text
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * The watch ships its own third-party notices because the phone app's notice
 * screen does not cover the watch's dependencies. The text is a bundled asset;
 * nothing is fetched at runtime.
 */
@Composable
fun LicensesScreen(onBack: () -> Unit) {
  val context = LocalContext.current
  val notice by produceState(initialValue = "") {
    value = withContext(Dispatchers.IO) {
      runCatching { context.assets.open("NOTICE").bufferedReader().use { it.readText() } }
        .getOrDefault("")
    }
  }
  val listState = rememberScalingLazyListState()

  ScreenScaffold(scrollInfoProvider = ScrollInfoProvider(listState)) { padding ->
    ScalingLazyColumn(
      state = listState,
      contentPadding = padding,
    ) {
      item { ListHeader { Text("Third-party notices") } }
      // Blank-line separated paragraphs keep each lazy item small enough to measure cheaply.
      for (paragraph in notice.split("\n\n")) {
        if (paragraph.isBlank()) continue
        item {
          Text(
            text = paragraph.trim(),
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.fillMaxWidth(),
          )
        }
      }
      item {
        Button(onClick = onBack, modifier = Modifier.fillMaxWidth()) {
          Text("Back")
        }
      }
    }
  }
}
