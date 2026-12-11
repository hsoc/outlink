package io.github.hsoc.outlink.wear.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import io.github.hsoc.outlink.wear.Protocol
import java.io.IOException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.map
import org.json.JSONObject

private val Context.watchDataStore: DataStore<Preferences> by preferencesDataStore(name = "outlink_watch")

/** Local-only watch settings. No identities, tokens or phone content live here. */
data class WatchSettings(
  val alertsEnabled: Boolean = true,
  val largeText: Boolean = false,
  val acceptedBridgeId: String? = null,
  val retiredBridgeId: String? = null,
  val lastPayloadAt: Long = 0L,
  val drafts: Map<String, String> = emptyMap(),
)

class WatchStore(context: Context) {
  private val dataStore = context.watchDataStore

  val settings: Flow<WatchSettings> = dataStore.data
    .catch { error -> if (error is IOException) emit(emptyPreferences()) else throw error }
    .map { preferences ->
      WatchSettings(
        alertsEnabled = preferences[Keys.ALERTS] ?: true,
        largeText = preferences[Keys.LARGE_TEXT] ?: false,
        acceptedBridgeId = preferences[Keys.ACCEPTED_BRIDGE]?.takeIf { it.isNotBlank() },
        retiredBridgeId = preferences[Keys.RETIRED_BRIDGE]?.takeIf { it.isNotBlank() },
        lastPayloadAt = preferences[Keys.LAST_PAYLOAD] ?: 0L,
        drafts = decodeDrafts(preferences[Keys.DRAFTS]),
      )
    }

  suspend fun setAlertsEnabled(enabled: Boolean) {
    dataStore.edit { it[Keys.ALERTS] = enabled }
  }

  suspend fun setLargeText(enabled: Boolean) {
    dataStore.edit { it[Keys.LARGE_TEXT] = enabled }
  }

  suspend fun setAcceptedBridgeId(value: String?) {
    dataStore.edit { preferences ->
      if (value == null) preferences.remove(Keys.ACCEPTED_BRIDGE) else preferences[Keys.ACCEPTED_BRIDGE] = value
    }
  }

  suspend fun setRetiredBridgeId(value: String?) {
    dataStore.edit { preferences ->
      if (value == null) preferences.remove(Keys.RETIRED_BRIDGE) else preferences[Keys.RETIRED_BRIDGE] = value
    }
  }

  suspend fun setLastPayloadAt(value: Long) {
    dataStore.edit { it[Keys.LAST_PAYLOAD] = value }
  }

  suspend fun setDraft(conversationId: String, text: String) {
    dataStore.edit { preferences ->
      val drafts = decodeDrafts(preferences[Keys.DRAFTS]).toMutableMap()
      val clean = Protocol.truncate(Protocol.sanitizeReply(text), Protocol.MAX_REPLY_BYTES)
      if (clean.isBlank()) drafts.remove(conversationId) else drafts[conversationId] = clean
      if (drafts.isEmpty()) preferences.remove(Keys.DRAFTS) else preferences[Keys.DRAFTS] = encodeDrafts(drafts)
    }
  }

  suspend fun clearDraft(conversationId: String) = setDraft(conversationId, "")

  suspend fun clearDrafts() {
    dataStore.edit { it.remove(Keys.DRAFTS) }
  }

  private fun decodeDrafts(raw: String?): Map<String, String> {
    if (raw.isNullOrBlank()) return emptyMap()
    val json = runCatching { JSONObject(raw) }.getOrNull() ?: return emptyMap()
    val output = LinkedHashMap<String, String>()
    for (key in json.keys()) {
      if (output.size >= Protocol.MAX_CONVERSATIONS) break
      val value = json.opt(key) as? String ?: continue
      if (value.isBlank()) continue
      output[key] = Protocol.truncate(value, Protocol.MAX_REPLY_BYTES)
    }
    return output
  }

  private fun encodeDrafts(drafts: Map<String, String>): String {
    val json = JSONObject()
    for ((key, value) in drafts) json.put(key, value)
    return json.toString()
  }

  private object Keys {
    val ALERTS = booleanPreferencesKey("alerts_enabled")
    val LARGE_TEXT = booleanPreferencesKey("large_text")
    val ACCEPTED_BRIDGE = stringPreferencesKey("accepted_bridge_id")
    val RETIRED_BRIDGE = stringPreferencesKey("retired_bridge_id")
    val LAST_PAYLOAD = longPreferencesKey("last_payload_at")
    val DRAFTS = stringPreferencesKey("drafts_json")
  }
}
