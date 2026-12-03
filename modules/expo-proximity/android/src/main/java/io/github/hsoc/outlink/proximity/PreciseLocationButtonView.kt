package io.github.hsoc.outlink.proximity

import android.content.Context
import android.view.View
import android.widget.FrameLayout
import androidx.core.locationbutton.LocationButton
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class PreciseLocationButtonView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onLocationPermission by EventDispatcher<Map<String, Boolean>>()

  init {
    val button = LocationButton(context).apply {
      id = View.generateViewId()
      parentActivity = appContext.currentActivity
      setTextType(LocationButton.TEXT_TYPE_USE_PRECISE_LOCATION)
      setOnPermissionResultListener { granted ->
        onLocationPermission(mapOf("granted" to granted))
      }
      setOnErrorListener {
        onLocationPermission(mapOf("granted" to false))
      }
    }
    addView(button, FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }
}
