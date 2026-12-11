package io.github.hsoc.outlink.wear.data

import android.content.Context

/** One repository per watch process; the Application and the reply receiver share it. */
object WatchGraph {
  @Volatile private var instance: WatchRepository? = null

  fun repository(context: Context): WatchRepository =
    instance ?: synchronized(this) {
      instance ?: WatchRepository(context.applicationContext).also { instance = it }
    }
}
