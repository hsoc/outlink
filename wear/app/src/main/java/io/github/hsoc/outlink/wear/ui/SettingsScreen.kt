package io.github.hsoc.outlink.wear.ui

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.wear.compose.foundation.ScrollInfoProvider
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.Card
import androidx.wear.compose.material3.ListHeader
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.ScreenScaffold
import androidx.wear.compose.material3.SwitchButton
import androidx.wear.compose.material3.Text
import io.github.hsoc.outlink.wear.data.WatchRepository

@Composable
fun SettingsScreen(repository: WatchRepository, onBack: () -> Unit, onLicenses: () -> Unit) {
  val context = LocalContext.current
  val settings by repository.settings.collectAsState()
  val listState = rememberScalingLazyListState()
  var confirmForget by remember { mutableStateOf(false) }

  val permissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
  fun requestNotificationPermission() {
    if (Build.VERSION.SDK_INT >= 33 &&
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) {
      permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
    }
  }

  ScreenScaffold(scrollInfoProvider = ScrollInfoProvider(listState)) { padding ->
    ScalingLazyColumn(
      state = listState,
      contentPadding = padding,
    ) {
      item { ListHeader { Text("Settings") } }
      item {
        SwitchButton(
          checked = settings.alertsEnabled,
          onCheckedChange = { enabled ->
            repository.setAlertsEnabled(enabled)
            if (enabled) requestNotificationPermission()
          },
          label = { Text("Message alerts") },
        )
      }
      item {
        SwitchButton(
          checked = settings.largeText,
          onCheckedChange = { repository.setLargeText(it) },
          label = { Text("Large text") },
        )
      }
      item {
        Button(onClick = { repository.refresh() }, modifier = Modifier.fillMaxWidth()) {
          Text("Refresh from phone")
        }
      }
      item {
        Button(
          onClick = {
            if (confirmForget) {
              repository.forgetPhoneData()
              confirmForget = false
            } else {
              confirmForget = true
            }
          },
          modifier = Modifier.fillMaxWidth(),
        ) {
          Text(if (confirmForget) "Tap again to forget" else "Forget watch data")
        }
      }
      item {
        Card(
          modifier = Modifier.fillMaxWidth(),
          contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
        ) {
          Text(
            text = "Alerts show sender and text from your phone. Watch data is kept only on this watch, expires after six hours, and is wiped when the phone erases its identity.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
      item {
        Button(onClick = onLicenses, modifier = Modifier.fillMaxWidth()) {
          Text("Third-party notices")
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
