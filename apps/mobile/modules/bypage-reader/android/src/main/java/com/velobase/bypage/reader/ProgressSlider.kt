package com.velobase.bypage.reader

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.os.Bundle
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.SeekBar
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import org.json.JSONObject

class ProgressSlider(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  private val onValueChange by EventDispatcher()
  private val slider: SeekBar = object : SeekBar(context) {
    override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean {
      val step = when (action) {
        AccessibilityNodeInfo.ACTION_SCROLL_FORWARD -> 1
        AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD -> -1
        else -> return super.performAccessibilityAction(action, arguments)
      }
      if (!isEnabled || (progress + step) !in 0..max) return false
      progress += step
      publish()
      return true
    }
  }
  private var source = ""
  private var command = ""
  private var sequence = 0
  private var maximum = -1

  init {
    addView(slider, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    slider.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
      override fun onStartTrackingTouch(bar: SeekBar) {
        parent?.requestDisallowInterceptTouchEvent(true)
      }
      override fun onStopTrackingTouch(bar: SeekBar) {
        parent?.requestDisallowInterceptTouchEvent(false)
      }
      override fun onProgressChanged(bar: SeekBar, value: Int, fromUser: Boolean) {
        if (fromUser) publish()
      }
    })
  }

  private fun publish() {
    sequence++
    snapshot()?.let { onValueChange(it) }
  }

  fun update(json: String) {
    val data = JSONObject(json)
    val nextSource = data.getString("id")
    val nextCommand = data.getString("commandId")
    val max = data.getInt("maximum")
    val changed = source != nextSource || maximum != max
    if (changed) sequence = 0
    maximum = max
    source = nextSource
    slider.max = max.coerceAtLeast(1)
    slider.keyProgressIncrement = 1
    slider.isEnabled = data.getBoolean("enabled") && max > 0
    slider.progressTintList = ColorStateList.valueOf(Color.parseColor(data.getString("accent")))
    slider.thumbTintList = slider.progressTintList
    slider.progressBackgroundTintList = ColorStateList.valueOf(Color.parseColor(data.getString("track")))
    if (changed || nextCommand != command) {
      command = nextCommand
      slider.progress = data.getInt("value")
    }
    slider.contentDescription = listOf("label", "valueLabel", "hint").joinToString(", ") { data.getString(it) }
  }

  fun snapshot(): Map<String, Any>? = if (!isAttachedToWindow || maximum < 0) null else mapOf(
    "id" to source,
    "commandId" to command,
    "sequence" to sequence,
    "value" to slider.progress.coerceAtMost(maximum)
  )
}
