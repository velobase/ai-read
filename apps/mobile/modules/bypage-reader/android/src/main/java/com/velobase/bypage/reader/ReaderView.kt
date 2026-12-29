package com.velobase.bypage.reader

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.PointF
import android.icu.text.BreakIterator
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.accessibility.AccessibilityNodeInfo
import android.view.animation.DecelerateInterpolator
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import org.json.JSONObject
import java.util.concurrent.CancellationException
import java.util.concurrent.Executors
import java.util.concurrent.Future
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

class ReaderView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var chapterJSON = ""
  var anchorJSON = ""
  var effect = "curl"
  var clearSelectionNonce = 0

  private val onPageChange by EventDispatcher()
  private val onInteractionChange by EventDispatcher()
  private val onCenterTap by EventDispatcher()
  private val onSelect by EventDispatcher()
  private val onHighlightPress by EventDispatcher()
  private val onBoundary by EventDispatcher()
  private val onImagePress by EventDispatcher()
  private val onImageError by EventDispatcher()
  private val onReferencePress by EventDispatcher()

  private val dp = resources.displayMetrics.density
  private val slop = ViewConfiguration.get(context).scaledTouchSlop
  private val drawing = ReaderDrawing(this) { id -> onImageError(mapOf("placementId" to id)) }
  private val worker = Executors.newSingleThreadExecutor()
  private var calculation: Future<*>? = null
  private var revision = 0
  private var activeJSON = ""
  private var lastAnchor = ""
  private var lastCommand = -1
  private var lastClear = 0
  private var pageWidth = 0
  private var pageHeight = 0
  private var pendingJump: JSONObject? = null
  private var completed: PageWindow? = null
  private var window: PageWindow? = null
  private var current: Page? = null
  private var target: Page? = null
  private var selection: Selection? = null
  private var animator: ValueAnimator? = null
  private var progress = 0f
  private var downX = 0f
  private var downY = 0f
  private var touchY = 0f
  private var touched = false
  private var moved = false
  private var turning = false
  private var holding = false
  private var draggingHandle = 0
  private val longPress = Runnable { selectWord() }
  private val pageActions = mutableMapOf<Int, Pair<String, () -> Unit>>()

  init {
    setWillNotDraw(false)
    isClickable = true
    isFocusable = true
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    update()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    update()
  }

  override fun onDetachedFromWindow() {
    stopMotion()
    super.onDetachedFromWindow()
  }

  fun dispose() {
    ++revision
    stopMotion()
    worker.shutdownNow()
    drawing.close()
    window = null
    completed = null
    current = null
    selection = null
    pageActions.clear()
  }

  fun update() {
    if (worker.isShutdown) return
    if (lastClear != clearSelectionNonce) {
      lastClear = clearSelectionNonce
      clearSelection(false)
    }
    if (!isAttachedToWindow || width < 2 || height < 2 || chapterJSON.isEmpty()) return
    if (lastAnchor != anchorJSON && anchorJSON.isNotEmpty()) {
      lastAnchor = anchorJSON
      val command = JSONObject(anchorJSON)
      if (command.getInt("commandId") != lastCommand) {
        lastCommand = command.getInt("commandId")
        pendingJump = command
        stopMotion()
      }
    }

    if (activeJSON == chapterJSON && width == pageWidth && height == pageHeight) {
      displayCompleted()
      return
    }

    // Layout is CPU-intensive for long chapters. Discard superseded work; a
    // translation or resize must never apply stale geometry to a later command.
    val json = chapterJSON
    activeJSON = json
    val w = width
    val h = height
    pageWidth = w
    pageHeight = h
    val request = ++revision
    completed = null
    calculation?.cancel(true)
    val previous = window?.layouts.orEmpty()
    calculation = worker.submit {
      try {
        val result = Paginator(w, h, dp, json, previous).paginate()
        post {
          if (request != revision) return@post
          calculation = null
          completed = result
          displayCompleted()
        }
      } catch (cancel: CancellationException) {
        // A newer layout request owns the viewport.
        throw cancel
      } catch (error: Exception) {
        Log.e("ByPageReader", "Pagination failed for viewport ${w}x$h, request $request", error)
        post {
          if (request == revision) {
            calculation = null
            activeJSON = ""
          }
        }
      }
    }
  }

  private fun displayCompleted() {
    if (!isAttachedToWindow || turning || calculation != null || touched) return
    val command = pendingJump
    if (completed == null && command == null) return
    val next = completed ?: window ?: return
    val previous = current?.takeIf { window?.bookId == next.bookId && it.chapter in next.chapters }
    val chapter = command?.getInt("chapterIndex")?.takeIf { it in next.chapters }
      ?: previous?.chapter ?: next.center
    val point = if (command == null) previous?.anchor else ReadingPoint(
      command.getString("paragraphId"), command.getString("textSource"), command.getInt("textOffset")
    )
    val illustration = previous?.takeIf { command == null && it.fragments.none { f -> f.selectable } }
      ?.fragments?.firstNotNullOfOrNull { it.image?.id }
    val imagePage = illustration?.let { id ->
      next.chapters[chapter]?.firstOrNull { it.fragments.any { f -> f.image?.id == id } }
    }
    val page = imagePage ?: next.locate(
      chapter, point, command?.optBoolean("startAtEnd") == true,
      if (command == null) previous?.index ?: 0 else 0
    )
    if (completed != null) drawing.allowImageRepair()
    completed = null
    pendingJump = null
    window = next
    if (command != null) clearSelection(true)
    val old = selection
    if (old != null) {
      val match = page.fragments.firstOrNull {
        it.paragraph == old.fragment.paragraph && it.source == old.fragment.source &&
          it.start <= old.start && old.end <= it.end &&
          it.layout?.text?.toString() == old.fragment.layout?.text?.toString()
      }
      if (match == null) clearSelection(true) else {
        selection = Selection(match, old.start, old.end)
        publishSelection()
      }
    }
    show(page, false)
  }

  private fun show(page: Page, userTurn: Boolean) {
    current = page
    val total = window!!.chapters.getValue(page.chapter).size
    prepareAccessibility(page)
    contentDescription = page.fragments.joinToString("\n") {
      it.image?.label ?: it.layout?.text?.subSequence(it.start, it.end)?.toString().orEmpty()
    }
    invalidate()
    onPageChange(page.event(total, userTurn))
  }

  private fun prepareAccessibility(page: Page) {
    pageActions.clear()
    val select = if (resources.configuration.locales[0].language == "zh") "选文" else "Select passage"
    fun action(label: String, body: () -> Unit) {
      pageActions[0x7f490000 + pageActions.size] = label to body
    }
    for ((index, fragment) in page.fragments.withIndex()) {
      fragment.image?.let { image ->
        action(image.label) { onImagePress(mapOf("placementId" to image.id)) }
      }
      if (fragment.selectable) {
        action("$select ${index + 1}") {
          selection = Selection(fragment, fragment.start, fragment.end)
          publishSelection()
          invalidate()
        }
      }
      for (link in fragment.links) {
        action(link.label) {
          onReferencePress(mapOf("id" to link.id, "paragraph" to fragment.paragraph, "start" to link.start))
        }
      }
    }
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val style = window?.style ?: return
    val page = current ?: return
    drawing.draw(canvas, style, page, target, selection, progress, touchY, effect)
  }

  private val direction get() = if (window?.style?.rtl == true) -1 else 1
  private val animate get() = effect != "none" &&
    (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || ValueAnimator.areAnimatorsEnabled())

  private fun stopMotion() {
    touched = false
    removeCallbacks(longPress)
    animator?.removeAllListeners()
    animator?.cancel()
    animator = null
    progress = 0f
    target = null
    setTurning(false)
  }

  private fun setTurning(active: Boolean) {
    if (turning == active) return
    turning = active
    onInteractionChange(mapOf("active" to active))
  }

  private fun turn(delta: Int, commit: Boolean = true) {
    val page = current ?: return
    if (animator != null) return
    clearSelection(true)
    target = window?.neighbor(page, delta)
    if (target == null) {
      progress = 0f
      setTurning(false)
      if (commit) onBoundary(mapOf("direction" to delta))
      invalidate()
      displayCompleted()
      return
    }
    setTurning(true)
    val end = if (commit) (direction * delta).toFloat() else 0f
    fun finish() {
      val destination = target
      animator = null
      progress = 0f
      target = null
      setTurning(false)
      if (commit && destination != null) show(destination, true)
      invalidate()
      displayCompleted()
    }
    if (!animate || progress == end) {
      finish()
      return
    }
    val animation = ValueAnimator.ofFloat(progress, end)
    animator = animation
    animation.duration = max(80L, (abs(end - progress) * (if (effect == "curl") 310 else 220)).toLong())
    animation.interpolator = DecelerateInterpolator()
    animation.addUpdateListener {
      progress = it.animatedValue as Float
      invalidate()
    }
    animation.addListener(object : AnimatorListenerAdapter() {
      override fun onAnimationEnd(animation: Animator) = finish()
    })
    animation.start()
  }

  private fun tap(x: Float, y: Float) {
    if (selection != null) {
      clearSelection(true)
      return
    }
    for (fragment in current?.fragments.orEmpty()) {
      val image = fragment.image
      if (image != null && fragment.bounds.contains(x, y)) {
        onImagePress(mapOf("placementId" to image.id))
        return
      }
      val offset = fragment.offsetAt(x, y, false) ?: continue
      fragment.links.firstOrNull { offset in it.start until it.end }?.let {
        onReferencePress(mapOf("id" to it.id, "paragraph" to fragment.paragraph, "start" to it.start))
        return
      }
      fragment.marks.firstOrNull { offset in it.start until it.end }?.let {
        val hit = Selection(fragment, max(it.start, fragment.start), min(it.end, fragment.end))
        onHighlightPress(hit.event(dp) + ("noteId" to it.id))
        return
      }
    }
    when {
      x < width * 0.22f -> turn(-direction)
      x > width * 0.78f -> turn(direction)
      else -> performClick()
    }
  }

  override fun performClick(): Boolean {
    super.performClick()
    onCenterTap(emptyMap())
    return true
  }

  override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
    super.onInitializeAccessibilityNodeInfo(info)
    info.isScrollable = true
    info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_FORWARD)
    info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_BACKWARD)
    for ((id, action) in pageActions) info.addAction(AccessibilityNodeInfo.AccessibilityAction(id, action.first))
  }

  override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean {
    pageActions[action]?.let {
      it.second.invoke()
      return true
    }
    when (action) {
      AccessibilityNodeInfo.ACTION_SCROLL_FORWARD -> turn(1)
      AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD -> turn(-1)
      else -> return super.performAccessibilityAction(action, arguments)
    }
    return true
  }

  private fun clearSelection(notify: Boolean) {
    if (selection == null) return
    selection = null
    draggingHandle = 0
    invalidate()
    if (notify) onSelect(mapOf("active" to false))
  }

  private fun publishSelection() {
    selection?.let { onSelect(it.event(dp) + ("active" to true)) }
  }

  private fun selectWord() {
    if (!touched || moved || turning) return
    for (fragment in current?.fragments.orEmpty()) {
      val offset = fragment.offsetAt(downX, downY, false) ?: continue
      selection = wordSelection(fragment, offset)
      holding = true
      performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
      publishSelection()
      invalidate()
      return
    }
  }

  // ICU segments CJK text without relying on spaces. Resolve taps on punctuation
  // to a nearby word, and keep emoji and other composed symbols intact.
  private fun wordSelection(fragment: Fragment, offset: Int): Selection {
    val text = fragment.layout!!.text.subSequence(fragment.start, fragment.end).toString()
    val at = offset - fragment.start
    val glyphs = BreakIterator.getCharacterInstance()
    glyphs.setText(text)
    val glyphEnd = glyphs.following(at)
    val glyphStart = glyphs.previous()
    fun range(start: Int, end: Int) = Selection(fragment, start + fragment.start, end + fragment.start)
    val code = text.codePointAt(glyphStart)
    if (Character.getType(code) == Character.OTHER_SYMBOL.toInt()) return range(glyphStart, glyphEnd)
    val words = BreakIterator.getWordInstance()
    words.setText(text)
    var start = words.first()
    var closest = range(glyphStart, glyphEnd)
    var distance = 7
    while (start <= at + 6) {
      val end = words.next()
      if (end == BreakIterator.DONE) break
      if (Character.isLetterOrDigit(text.codePointAt(start))) {
        if (at in start until end) return range(start, end)
        val gap = if (at < start) start - at else at - end
        if (gap < distance) {
          closest = range(start, end)
          distance = gap
        }
      }
      start = end
    }
    return closest
  }

  private fun handleAt(x: Float, y: Float): Int {
    val active = selection ?: return 0
    fun distance(point: PointF): Float {
      val dx = point.x - x
      val dy = point.y - y
      return dx * dx + dy * dy
    }
    val a = distance(active.startPoint)
    val b = distance(active.endPoint)
    return if (min(a, b) > 24 * dp * 24 * dp) 0 else if (a < b) -1 else 1
  }

  private fun dragHandle(x: Float, y: Float) {
    val active = selection ?: return
    val fragment = active.fragment
    val offset = fragment.offsetAt(x, y - draggingHandle * 8 * dp, true) ?: return
    // getOffsetForHorizontal snaps to valid carets. Never manufacture a
    // single-code-unit selection that would split an emoji or combining mark.
    if (draggingHandle < 0 && offset < active.end) active.start = offset
    if (draggingHandle > 0 && offset > active.start) active.end = offset
    invalidate()
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    val x = event.x
    val y = event.y
    if (event.actionMasked == MotionEvent.ACTION_DOWN) {
      if (animator != null || current == null || pendingJump != null) return false
      touched = true
      moved = false
      holding = false
      downX = x
      downY = y
      touchY = y
      draggingHandle = handleAt(x, y)
      if (draggingHandle == 0) postDelayed(longPress, ViewConfiguration.getLongPressTimeout().toLong())
      else parent?.requestDisallowInterceptTouchEvent(true)
      return true
    }
    if (!touched) return false
    val dx = downX - x
    val dy = downY - y
    val delta = if (dx > 0) direction else -direction
    val horizontal = abs(dx) > abs(dy)
    when (event.actionMasked) {
      MotionEvent.ACTION_MOVE -> {
        if (abs(dx) > slop || abs(dy) > slop) {
          moved = true
          removeCallbacks(longPress)
        }
        if (draggingHandle != 0) dragHandle(x, y)
        else if (moved && selection == null && (horizontal || turning)) {
          parent?.requestDisallowInterceptTouchEvent(true)
          setTurning(true)
          target = window?.neighbor(current!!, delta)
          progress = if (target != null && animate) (dx / width).coerceIn(-1f, 1f) else 0f
          touchY = y
          invalidate()
        }
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        touched = false
        removeCallbacks(longPress)
        parent?.requestDisallowInterceptTouchEvent(false)
        val canceled = event.actionMasked == MotionEvent.ACTION_CANCEL
        when {
          draggingHandle != 0 -> publishSelection()
          turning -> {
            val velocity = abs(dx) / max(1L, event.eventTime - event.downTime)
            val commit = !canceled && horizontal && (abs(dx) > width * 0.19f || velocity > 0.38f * dp)
            turn(delta, commit)
          }
          !canceled && !moved && !holding -> tap(x, y)
        }
        draggingHandle = 0
        displayCompleted()
      }
    }
    return true
  }
}
