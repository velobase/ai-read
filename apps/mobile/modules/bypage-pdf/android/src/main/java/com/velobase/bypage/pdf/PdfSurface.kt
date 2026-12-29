package com.velobase.bypage.pdf

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import android.widget.OverScroller
import kotlin.math.roundToInt

internal data class PageRequest(val index: Int, val thumbnail: Boolean, val width: Int)
internal data class PagePixels(val bitmap: Bitmap, val links: List<PageLink>)

/** A continuous vertical page canvas. Decoding is limited to the current viewport and thumbnail strip. */
internal class PdfSurface(
  context: Context,
  private val layoutReady: () -> Unit,
  private val changed: (Int) -> Unit,
  private val request: (PageRequest) -> Unit
) : View(context) {
  private val dp = resources.displayMetrics.density
  private val gap = 6 * dp
  private val slot = 76 * dp
  private val paper = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
  private val marker = Paint(Paint.ANTI_ALIAS_FLAG).also { it.color = 0x80FFD229.toInt() }
  private val label = Paint(Paint.ANTI_ALIAS_FLAG).also {
    it.textSize = 12 * dp
    it.textAlign = Paint.Align.CENTER
  }
  private val scroll = OverScroller(context)
  private var pages = emptyList<PageSize>()
  private var offsets = FloatArray(0)
  private var zoom = 1f
  private var leftOffset = 0f
  private var topOffset = 0f
  private var stripOffset = 0f
  private var stripGesture = false
  private var selected = -1
  private var hit: Hit? = null
  private var strip = false
  private val stripHeight get() = if (strip) minOf(115 * dp, height * .3f) else 0f
  private val viewport get() = height - stripHeight
  private val pageWidth get() = width * zoom
  private val maxTop get() = maxOf(0f, (offsets.lastOrNull() ?: 0f) - gap - viewport)
  private val maxLeft get() = maxOf(0f, pageWidth - width)
  private val maxStrip get() = maxOf(0f, pages.size * slot - width)
  private val images = mutableMapOf<PageRequest, PagePixels>()
  private val pending = java.util.concurrent.ConcurrentHashMap.newKeySet<PageRequest>()
  fun requested(key: PageRequest): Boolean = pending.contains(key)
  private val visible = mutableSetOf<PageRequest>()

  fun reset(sizes: List<PageSize>) {
    scroll.forceFinished(true)
    pages = sizes
    zoom = 1f
    selected = -1
    hit = null
    leftOffset = 0f
    topOffset = 0f
    stripOffset = 0f
    images.clear()
    pending.clear()
    visible.clear()
    measurePages()
    invalidate()
  }

  fun receive(key: PageRequest, image: PagePixels) {
    pending.remove(key)
    if (key in visible) {
      images[key] = image
      invalidate()
    }
  }

  fun showStrip(value: Boolean) {
    if (strip == value) return
    strip = value
    centerStrip()
    topOffset = topOffset.coerceIn(0f, maxTop)
    invalidate()
  }

  fun clearHit() {
    hit = null
    invalidate()
  }

  fun go(index: Int, result: Hit?) {
    if (index !in pages.indices) return
    scroll.forceFinished(true)
    hit = result
    selected = index
    val box = result?.boxes?.firstOrNull()
    val scale = pageWidth / pages[index].width
    val x = if (box == null) 0f else box.centerX() * scale - width / 2f
    val y = if (box == null) 0f else box.centerY() * scale - viewport / 2f
    leftOffset = x.coerceIn(0f, maxLeft)
    topOffset = (offsets[index] + y).coerceIn(0f, maxTop)
    centerStrip()
    invalidate()
  }

  private fun centerStrip() {
    stripOffset = ((selected + .5f) * slot - width / 2f).coerceIn(0f, maxStrip)
  }

  private fun measurePages() {
    offsets = FloatArray(pages.size + 1)
    for ((i, page) in pages.withIndex()) {
      offsets[i + 1] = offsets[i] + pageWidth * (page.height / page.width) + gap
    }
  }

  private fun at(y: Float): Int {
    val result = offsets.binarySearch(y)
    val index = if (result >= 0) result else result.inv() - 1
    return index.coerceIn(0, pages.lastIndex)
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    if (w == 0 || h == 0 || pages.isEmpty()) return
    val ratio = if (oldw > 0) w.toFloat() / oldw else 1f
    scroll.forceFinished(true)
    val anchor = topOffset - at(topOffset) * gap
    val top = anchor * ratio + at(topOffset) * gap
    measurePages()
    val row = selected.takeIf { it >= 0 }
    topOffset = top.coerceIn(0f, maxTop)
    if (row != null && (offsets[row] >= topOffset + viewport || offsets[row + 1] <= topOffset)) {
      topOffset = offsets[row].coerceIn(0f, maxTop)
    }
    leftOffset = (leftOffset * ratio).coerceIn(0f, maxLeft)
    centerStrip()
    layoutReady()
  }

  private fun render(canvas: Canvas, key: PageRequest, rect: RectF) {
    visible.add(key)
    var pixels = images[key]
    if (pixels == null) {
      if (pending.add(key)) request(key)
      // Keep showing the previous raster under a pinch until the higher resolution is ready.
      val previous = images.keys.firstOrNull { it.index == key.index && it.thumbnail == key.thumbnail }
      if (previous != null) {
        visible.add(previous)
        pixels = images[previous]
      }
    }
    if (pixels == null) {
      paper.color = Color.WHITE
      canvas.drawRect(rect, paper)
    } else canvas.drawBitmap(pixels.bitmap, null, rect, paper)
  }

  private fun mainRequest(index: Int): PageRequest {
    val w = if (zoom <= 1.05f) width else if (zoom <= 2f) width * 2 else width * 3
    return PageRequest(index, false, w.coerceIn(1, 2400))
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    canvas.drawColor(0xFFE5E5E9.toInt())
    if (pages.isEmpty() || width <= 0 || height <= 0) return
    visible.clear()
    canvas.save()
    canvas.clipRect(0f, 0f, width.toFloat(), viewport)
    for (i in at(topOffset) .. at(topOffset + viewport)) {
      val rect = RectF(-leftOffset, offsets[i] - topOffset,
        pageWidth - leftOffset, offsets[i + 1] - gap - topOffset)
      render(canvas, mainRequest(i), rect)
      val active = hit
      if (active != null && active.page == i + 1) {
        val scale = pageWidth / pages[i].width
        for (box in active.boxes) {
          canvas.drawRect(rect.left + box.left * scale, rect.top + box.top * scale,
            rect.left + box.right * scale, rect.top + box.bottom * scale, marker)
        }
      }
    }
    canvas.restore()
    if (strip && stripHeight > 20 * dp) {
      paper.color = 0xFFF1F1F4.toInt()
      canvas.drawRect(0f, viewport, width.toFloat(), height.toFloat(), paper)
      val first = (stripOffset / slot).toInt()
      val last = minOf(pages.lastIndex, ((stripOffset + width) / slot).toInt())
      for (i in first..last) {
        val size = pages[i]
        val scale = minOf((slot - 12 * dp) / size.width, (stripHeight - 24 * dp) / size.height)
        if (scale <= 0) continue
        val x = (i + .5f) * slot - stripOffset
        val y = viewport + (stripHeight - 16 * dp) / 2
        val dx = size.width * scale * .5f
        val dy = size.height * scale * .5f
        val rect = RectF(x - dx, y - dy, x + dx, y + dy)
        if (selected == i) {
          paper.color = 0xFF245E46.toInt()
          canvas.drawRect(rect.left - 2 * dp, rect.top - 2 * dp, rect.right + 2 * dp, rect.bottom + 2 * dp, paper)
        }
        render(canvas, PageRequest(i, true, (2 * dx).roundToInt().coerceAtLeast(1)), rect)
        label.color = if (selected == i) 0xFF245E46.toInt() else Color.DKGRAY
        canvas.drawText((i + 1).toString(), x, height - 3 * dp, label)
      }
    }
    images.keys.retainAll(visible)
    pending.retainAll(visible)
  }

  private fun pan(x: Float, y: Float) {
    leftOffset = x.coerceIn(0f, maxLeft)
    topOffset = y.coerceIn(0f, maxTop)
    val current = at(topOffset + viewport / 2f)
    if (current != selected) {
      selected = current
      clearHit()
      centerStrip()
      changed(current)
    }
    invalidate()
  }

  private fun scaleAt(next: Float, x: Float, y: Float) {
    val factor = next / zoom
    val gaps = at(topOffset + y) * gap
    val top = (topOffset + y - gaps) * factor + gaps - y
    zoom = next
    measurePages()
    pan((leftOffset + x) * factor - x, top)
  }

  private val pinch = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
    override fun onScale(detector: ScaleGestureDetector): Boolean {
      scaleAt((zoom * detector.scaleFactor).coerceIn(1f, 5f), detector.focusX, detector.focusY)
      return true
    }
  }).apply { isQuickScaleEnabled = false }

  private val gestures = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
    override fun onDown(event: MotionEvent): Boolean {
      scroll.forceFinished(true)
      stripGesture = strip && event.y >= viewport
      return true
    }

    override fun onScroll(start: MotionEvent?, event: MotionEvent, dx: Float, dy: Float): Boolean {
      if (pinch.isInProgress || pages.isEmpty()) return true
      if (stripGesture) {
        stripOffset = (stripOffset + dx).coerceIn(0f, maxStrip)
        invalidate()
      } else pan(leftOffset + dx, topOffset + dy)
      return true
    }

    override fun onFling(start: MotionEvent?, event: MotionEvent, vx: Float, vy: Float): Boolean {
      if (pinch.isInProgress || pages.isEmpty()) return true
      if (stripGesture) {
        scroll.fling(stripOffset.toInt(), 0, -vx.toInt(), 0, 0, maxStrip.toInt(), 0, 0)
      } else {
        scroll.fling(leftOffset.toInt(), topOffset.toInt(), -vx.toInt(), -vy.toInt(),
          0, maxLeft.toInt(), 0, maxTop.toInt())
      }
      postInvalidateOnAnimation()
      return true
    }

    override fun onDoubleTap(event: MotionEvent): Boolean {
      if (!stripGesture && pages.isNotEmpty()) scaleAt(if (zoom > 1.1f) 1f else 2.4f, event.x, event.y)
      return true
    }

    override fun onSingleTapConfirmed(event: MotionEvent): Boolean {
      if (pages.isEmpty()) return false
      val target = if (stripGesture) {
        ((event.x + stripOffset) / slot).toInt()
      } else {
        val i = at(topOffset + event.y)
        val scale = pageWidth / pages[i].width
        val x = (leftOffset + event.x) / scale
        val y = (topOffset + event.y - offsets[i]) / scale
        images[mainRequest(i)]?.links?.firstOrNull { it.bounds.contains(x, y) }?.index
      }
      if (target != null && target in pages.indices) {
        performClick()
        go(target, null)
        changed(target)
        return true
      }
      return false
    }
  })

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (pages.isEmpty()) return false
    if (event.actionMasked == MotionEvent.ACTION_DOWN) parent.requestDisallowInterceptTouchEvent(true)
    pinch.onTouchEvent(event)
    gestures.onTouchEvent(event)
    if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) {
      parent.requestDisallowInterceptTouchEvent(false)
    }
    return true
  }

  override fun performClick(): Boolean {
    super.performClick()
    return true
  }

  override fun computeScroll() {
    if (!scroll.computeScrollOffset() || pages.isEmpty()) return
    if (stripGesture) stripOffset = scroll.currX.toFloat()
    else pan(scroll.currX.toFloat(), scroll.currY.toFloat())
    postInvalidateOnAnimation()
  }
}
