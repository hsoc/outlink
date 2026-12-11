package io.github.hsoc.outlink.wear.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.wear.compose.material3.AppScaffold
import androidx.wear.compose.material3.MaterialTheme
import io.github.hsoc.outlink.wear.data.WatchConversation
import io.github.hsoc.outlink.wear.data.WatchRepository

sealed interface Screen {
  data object List : Screen
  data class Thread(val conversation: WatchConversation) : Screen
  data object Settings : Screen
  data object Licenses : Screen
}

@Composable
fun OutlinkWearApp(repository: WatchRepository) {
  val open by repository.openRequest.collectAsState()
  var screen by remember { mutableStateOf<Screen>(Screen.List) }

  LaunchedEffect(open) {
    open?.let {
      screen = Screen.Thread(it)
      repository.consumeOpen()
    }
  }

  BackHandler(enabled = screen !is Screen.List) {
    screen = when (screen) {
      is Screen.Licenses -> Screen.Settings
      else -> Screen.List
    }
  }

  MaterialTheme {
    AppScaffold {
      Box(modifier = Modifier.fillMaxSize()) {
        when (val current = screen) {
          Screen.List -> ConversationListScreen(
            repository = repository,
            onOpen = { screen = Screen.Thread(it) },
            onSettings = { screen = Screen.Settings },
          )
          is Screen.Thread -> ThreadScreen(
            repository = repository,
            conversation = current.conversation,
            onBack = { screen = Screen.List },
          )
          Screen.Settings -> SettingsScreen(
            repository = repository,
            onBack = { screen = Screen.List },
            onLicenses = { screen = Screen.Licenses },
          )
          Screen.Licenses -> LicensesScreen(onBack = { screen = Screen.Settings })
        }
      }
    }
  }
}
