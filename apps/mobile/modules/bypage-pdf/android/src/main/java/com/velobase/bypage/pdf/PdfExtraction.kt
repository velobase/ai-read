package com.velobase.bypage.pdf

import android.util.Log
import com.tom_roush.pdfbox.pdmodel.PDDocument
import java.io.Closeable
import java.io.File
import java.util.UUID
import java.util.concurrent.CancellationException
import kotlin.math.roundToInt

internal data class Plan(
  val id: String, val uri: String, val password: String?,
  val from: Int, val to: Int, val ocr: String?
) {
  val total get() = to - from + 1
}

private class Session(val plan: Plan, val file: File, val document: PDDocument) : Closeable {
  val pages = mutableListOf<Payload>()
  var length = 0
  var raster: PdfRaster? = null
  private val recognizer = plan.ocr?.let { PdfOcr(it) }

  fun envelope(status: String, error: String? = null): Payload {
    val out = mutableMapOf<String, Any>(
      "status" to status, "completed" to pages.size, "total" to plan.total
    )
    if (pages.size < plan.total) out["sourcePage"] = plan.from + pages.size
    if (error != null) out["errorCode"] = error
    if (status == "complete") out["document"] = metadata(document) + ("pages" to pages)
    return out
  }

  fun recognize(index: Int, cancelled: () -> Boolean): List<String> {
    val renderer = raster ?: PdfRaster(document, file).also { raster = it }
    val size = document.getPage(index).dimensions()
    val bitmap = renderer.render(index, (size.width * 2.5f).roundToInt().coerceAtLeast(1), 2200)
    try {
      return requireNotNull(recognizer).recognize(bitmap, cancelled)
    } finally {
      bitmap.recycle()
    }
  }

  override fun close() {
    try {
      recognizer?.close()
    } finally {
      try { raster?.close() } finally { document.close() }
    }
  }
}

/** Page commits and pause notifications share one lock. Only the extraction worker touches the PDF. */
internal class PdfExtraction(private val progress: (Payload) -> Unit) : Closeable {
  private val cancelled = linkedSetOf<String>()
  private var session: Session? = null
  @Volatile private var stopped = false

  @Synchronized fun cancel(job: String) {
    if (job.length != 36) return
    cancelled.add(job)
    // Cancel can race a completed Promise or reach the worker before it has started.
    while (cancelled.size > 64) cancelled.remove(cancelled.first())
  }

  @Synchronized private fun paused(job: String) = stopped || job in cancelled
  fun stop() { stopped = true }

  fun extract(store: PdfStore, plan: Plan, job: String): Payload {
    checkPdf(plan.from >= 1 && plan.to in plan.from..MAX_PAGES, "PDF_PAGE_RANGE")
    UUID.fromString(job)
    UUID.fromString(plan.id)
    try {
      val current = session?.also {
        checkPdf(it.plan.id == plan.id, "PDF_SESSION_LIMIT")
        checkPdf(it.plan == plan, "PDF_SESSION_INVALID")
      } ?: run {
        if (paused(job)) return mapOf(
          "status" to "paused", "sourcePage" to plan.from, "total" to plan.total, "completed" to 0
        )
        val file = store.local(plan.uri)
        val document = store.open(file, plan.password, extract = true)
        if (plan.to > document.numberOfPages) {
          document.close()
          throw PdfError("PDF_PAGE_RANGE")
        }
        try {
          Session(plan, file, document).also { session = it }
        } catch (error: Exception) {
          document.close()
          throw error
        }
      }
      fun emit() = progress(
        mapOf("job" to job, "page" to current.pages.size, "total" to plan.total)
      )
      emit()
      while (current.pages.size < plan.total) {
        if (paused(job)) return current.envelope("paused")
        val page = plan.from + current.pages.size
        try {
          val index = page - 1
          val body = PdfText(index, false) { paused(job) }.read(current.document).blocks()
          val ocr = plan.ocr != null && body.isEmpty()
          val paragraphs = if (ocr) current.recognize(index) { paused(job) } else body
          val count = paragraphs.sumOf { it.length }
          val result = mapOf(
            "pageNumber" to page, "method" to if (ocr) "ocr" else "text",
            "blocks" to paragraphs.map { mapOf("text" to it) }
          )
          synchronized(this) {
            if (paused(job)) return current.envelope("paused")
            if (count > MAX_TEXT - current.length) return current.envelope("failed", "PDF_TEXT_LIMIT")
            current.pages.add(result)
            current.length += count
          }
          emit()
        } catch (error: Exception) {
          if (error !is CancellationException) Log.e(PDF_LOG, "Extract job=$job page=$page", error)
          if (paused(job)) return current.envelope("paused")
          return current.envelope("failed", if (error is PdfError && error.code == "PDF_TEXT_LIMIT")
            "PDF_TEXT_LIMIT" else "PDF_PAGE_FAILED")
        }
      }
      return current.envelope(if (paused(job)) "paused" else "complete")
    } finally {
      synchronized(this) { cancelled.remove(job) }
    }
  }

  fun close(id: String) {
    if (session?.plan?.id == id) close()
  }

  override fun close() {
    val current = session
    session = null
    current?.close()
  }
}
