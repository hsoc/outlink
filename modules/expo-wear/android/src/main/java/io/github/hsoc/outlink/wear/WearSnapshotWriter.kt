package io.github.hsoc.outlink.wear

import android.content.Context
import android.net.Uri
import com.google.android.gms.tasks.Task
import com.google.android.gms.wearable.DataItem
import com.google.android.gms.wearable.PutDataRequest
import com.google.android.gms.wearable.Wearable
import java.nio.charset.StandardCharsets

/** The only writer of watch-bound DataItems, so updates and wipe cannot race. */
internal object WearSnapshotWriter {
  const val SNAPSHOT_PATH = "/outlink/snapshot"
  private const val SNAPSHOT_URI = "wear://*/outlink/snapshot"

  fun publish(context: Context, json: String): Task<DataItem> {
    val request = PutDataRequest.create(SNAPSHOT_PATH).setData(json.toByteArray(StandardCharsets.UTF_8))
    return Wearable.getDataClient(context).putDataItem(request)
  }

  /** Deleting the item is what reaches an offline watch when it reconnects. */
  fun clear(context: Context): Task<Int> = Wearable.getDataClient(context).deleteDataItems(Uri.parse(SNAPSHOT_URI))
}
