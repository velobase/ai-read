package com.velobase.bypage.reader

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.PointF
import android.graphics.RectF
import android.graphics.Shader
import android.net.Uri
import android.util.Log
import android.util.LruCache
import android.view.View
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

internal class Selection(val fragment: Fragment, var start: Int, var end: Int) {
  val startPoint get() = fragment.handle(start, true)
  val endPoint get() = fragment.handle(end, false)
  fun path() = fragment.path(start, end)

  fun event(density: Float): Map<String, Any> {
    val rect = RectF()
    @Suppress("DEPRECATION")
    path().computeBounds(rect, true)
    rect.intersect(fragment.bounds)
    return mapOf(
      "paragraph" to fragment.paragraph, "source" to fragment.source,
      "start" to start, "end" to end,
      "rect" to mapOf(
        "x" to rect.left / density, "y" to rect.top / density,
        "width" to rect.width() / density, "height" to rect.height() / density
      )
    )
  }
}

// Keep decoded pictures local to this reader. Never resolve a remote URI from a book.
private class PictureCache(private val view: View, private val report: (String) -> Unit) {
  private val decoder = Executors.newSingleThreadExecutor()
  private val cache = object : LruCache<String, Bitmap>((Runtime.getRuntime().maxMemory() / 8).toInt()) {
    override fun sizeOf(key: String, value: Bitmap) = value.allocationByteCount
  }
  private val pending = mutableSetOf<String>()
  val failures = mutableSetOf<String>()

  fun get(image: Illustration, bounds: RectF): Bitmap? {
    val uri = image.uri
    cache.get(uri)?.let { return it }
    if (decoder.isShutdown || uri in failures || !pending.add(uri)) return null
    decoder.execute {
      val result = try {
        val parsed = Uri.parse(uri)
        val path = File(requireNotNull(parsed.path)).canonicalFile
        val directory = File(view.context.cacheDir, "bypage-book-images").canonicalPath
        require(parsed.scheme == "file" && path.path.startsWith(directory + File.separator))
        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(path.path, opts)
        require(opts.outWidth > 0 && opts.outHeight > 0) { "Invalid dimensions for $uri" }
        val targetWidth = max(bounds.width(), 1f)
        val targetHeight = max(bounds.height(), 1f)
        var sample = 1
        while (opts.outWidth / sample > 2 * targetWidth ||
          opts.outHeight / sample > 2 * targetHeight ||
          (opts.outWidth.toLong() / sample) * (opts.outHeight / sample) * 4 > cache.maxSize()
        ) sample *= 2
        opts.inJustDecodeBounds = false
        opts.inSampleSize = sample
        BitmapFactory.decodeFile(path.path, opts) ?: throw IOException("Could not decode reader image: $uri")
      } catch (error: Exception) {
        Log.e("ByPageReader", "Could not load illustration ${image.id}", error)
        null
      }
      view.post {
        if (decoder.isShutdown) return@post
        pending.remove(uri)
        if (result == null) {
          failures.add(uri)
          report(image.id)
        } else cache.put(uri, result)
        view.invalidate()
      }
    }
    return null
  }

  fun close() {
    decoder.shutdownNow()
    cache.evictAll()
  }
}

internal class ReaderDrawing(private val view: View, error: (String) -> Unit) {
  private val dp = view.resources.displayMetrics.density
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
  private val pictures = PictureCache(view, error)
  private val width get() = view.width.toFloat()
  private val height get() = view.height.toFloat()
  fun allowImageRepair() = pictures.failures.clear()
  fun close() = pictures.close()

  fun draw(
    canvas: Canvas, style: ReaderStyle, current: Page, target: Page?,
    selection: Selection?, signedProgress: Float, touchY: Float, effect: String
  ) {
    if (target == null || signedProgress == 0f) {
      page(canvas, style, current, selection)
      return
    }
    val forward = signedProgress > 0
    val progress = abs(signedProgress)
    if (effect == "slide") {
      canvas.save()
      canvas.translate(-signedProgress * width, 0f)
      page(canvas, style, current, null)
      canvas.translate(if (forward) width else -width, 0f)
      page(canvas, style, target, null)
      canvas.restore()
    } else {
      curl(canvas, style, current, target, progress, forward, touchY)
    }
  }

  // Rotate the fold axis towards the finger. Clip front, back and revealed
  // sheet individually so the live text and pictures stay sharp during a drag.
  private fun curl(
    canvas: Canvas, style: ReaderStyle, current: Page, target: Page,
    progress: Float, forward: Boolean, touchY: Float
  ) {
    page(canvas, style, target, null)
    val bend = sin(Math.PI * progress).toFloat()
    val sign = if (forward) 1f else -1f
    val fold = if (forward) width * (1 - progress) else width * progress
    val angle = sign * 14f * bend * (touchY / height - 0.5f) * 2
    val backWidth = min(116 * dp, width * 0.34f) * bend
    val edge = fold - sign * backWidth
    val shadow = max(1f, 21 * dp * bend)
    val extent = width + height
    val pivot = height / 2
    canvas.save()
    canvas.rotate(angle, fold, pivot)
    canvas.save()
    canvas.clipRect(if (forward) -extent else edge, -extent, if (forward) edge else extent, extent)
    canvas.rotate(-angle, fold, pivot)
    page(canvas, style, current, null)
    canvas.restore()
    if (backWidth > 0.5f) {
      canvas.save()
      canvas.clipRect(min(edge, fold), -extent, max(edge, fold), extent)
      canvas.save()
      canvas.scale(-1f, 1f, fold, pivot)
      canvas.rotate(-angle, fold, pivot)
      page(canvas, style, current, null)
      canvas.restore()
      canvas.drawColor(style.background.opacity(222))
      paint.shader = LinearGradient(
        edge, 0f, fold, 0f,
        intArrayOf(0x30000000, 0x0c000000, 0x18ffffff, 0x4f000000),
        floatArrayOf(0f, 0.17f, 0.6f, 1f), Shader.TileMode.CLAMP
      )
      canvas.drawRect(min(edge, fold), -extent, max(edge, fold), extent, paint)
      canvas.restore()
      for ((x, spread) in listOf(edge to -sign * shadow, fold to sign * shadow * 1.65f)) {
        paint.shader = LinearGradient(x, 0f, x + spread, 0f, 0x48000000, Color.TRANSPARENT, Shader.TileMode.CLAMP)
        canvas.drawRect(min(x, x + spread), -extent, max(x, x + spread), extent, paint)
      }
      paint.shader = null
    }
    canvas.restore()
  }

  private fun page(canvas: Canvas, style: ReaderStyle, page: Page, selection: Selection?) {
    paint.color = style.background
    canvas.drawRect(0f, 0f, width, height, paint)
    for (fragment in page.fragments) {
      val rect = fragment.bounds
      val picture = fragment.image
      if (picture != null) {
        val bitmap = pictures.get(picture, rect)
        if (bitmap != null) {
          paint.color = Color.WHITE
          canvas.drawBitmap(bitmap, null, rect, paint)
        } else {
          paint.color = style.muted.opacity(20)
          canvas.drawRoundRect(rect, 6 * dp, 6 * dp, paint)
          if (picture.uri in pictures.failures) {
            canvas.save()
            canvas.clipRect(rect)
            paint.color = style.muted
            paint.textSize = 14 * dp
            canvas.drawText(picture.error, rect.left, rect.centerY(), paint)
            canvas.restore()
          }
        }
        continue
      }

      when (fragment.kind) {
        "code" -> {
          paint.color = style.muted.opacity(20)
          canvas.drawRoundRect(rect.left - 10 * dp, rect.top, rect.right + 10 * dp, rect.bottom, 8 * dp, 8 * dp, paint)
        }
        "quote", "inline" -> {
          val quote = fragment.kind == "quote"
          val x = rect.left - (if (quote) 14 else 9) * dp
          paint.color = if (quote) style.muted.opacity(82) else style.accent.opacity(72)
          canvas.drawRoundRect(x, rect.top + 3 * dp, x + 2 * dp, rect.bottom - 3 * dp, dp, dp, paint)
        }
      }
      canvas.save()
      canvas.clipRect(rect.left - 3 * dp, rect.top, rect.right + 3 * dp, rect.bottom)
      canvas.translate(rect.left, fragment.originY)
      fragment.layout?.draw(canvas)
      canvas.restore()
    }
    if (selection != null) {
      paint.color = style.accent.opacity(56)
      canvas.drawPath(selection.path(), paint)
      paint.color = style.accent
      handle(canvas, selection.startPoint, true)
      handle(canvas, selection.endPoint, false)
    }
  }

  private fun handle(canvas: Canvas, point: PointF, start: Boolean) {
    val y = point.y + (if (start) -6 else 6) * dp
    paint.strokeWidth = 2 * dp
    canvas.drawLine(point.x, point.y, point.x, y, paint)
    canvas.drawCircle(point.x, y, 5 * dp, paint)
  }
}
