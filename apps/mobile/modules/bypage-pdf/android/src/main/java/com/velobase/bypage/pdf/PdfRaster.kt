package com.velobase.bypage.pdf

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.RectF
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.PDPage
import com.tom_roush.pdfbox.pdmodel.interactive.action.PDActionGoTo
import com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDAnnotationLink
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDNamedDestination
import com.tom_roush.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageDestination
import com.tom_roush.pdfbox.rendering.PDFRenderer
import java.io.Closeable
import java.io.File
import kotlin.math.roundToInt

internal data class PageSize(val width: Float, val height: Float)
internal data class PageLink(val bounds: RectF, val index: Int)

internal fun PDPage.dimensions(): PageSize {
  val w = cropBox.width
  val h = cropBox.height
  checkPdf(w.isFinite() && h.isFinite() && w > 0 && h > 0, "PDF_INVALID")
  return if (rotation == 90 || rotation == 270) PageSize(h, w) else PageSize(w, h)
}

/** Only destinations inside this document are actionable. No external links or scripts. */
internal fun PDDocument.links(index: Int): List<PageLink> {
  val page = getPage(index)
  val crop = page.cropBox
  return page.annotations.filterIsInstance<PDAnnotationLink>().mapNotNull { annotation ->
    val dest = annotation.destination ?: (annotation.action as? PDActionGoTo)?.destination
    val target = when (dest) {
      is PDPageDestination -> dest
      is PDNamedDestination -> documentCatalog.findNamedDestinationPage(dest)
      else -> null
    }?.retrievePageNumber() ?: return@mapNotNull null
    if (target !in 0 until numberOfPages) return@mapNotNull null
    val rect = annotation.rectangle ?: return@mapNotNull null
    val x1 = rect.lowerLeftX - crop.lowerLeftX
    val x2 = rect.upperRightX - crop.lowerLeftX
    val y1 = rect.lowerLeftY - crop.lowerLeftY
    val y2 = rect.upperRightY - crop.lowerLeftY
    val bounds = when (page.rotation) {
      90 -> RectF(y1, x1, y2, x2)
      180 -> RectF(crop.width - x2, y1, crop.width - x1, y2)
      270 -> RectF(crop.height - y2, crop.width - x2, crop.height - y1, crop.width - x1)
      else -> RectF(x1, crop.height - y2, x2, crop.height - y1)
    }
    PageLink(bounds, target)
  }
}

/** One worker owns the renderer and its PDFBox document; only finished pixels cross to the UI. */
internal class PdfRaster(private val document: PDDocument, file: File) : Closeable {
  // PdfRenderer on Android 10 cannot receive a password. For protected files, render
  // directly from the unlocked document without writing decrypted PDF bytes to disk.
  private val platform = if (document.isEncrypted) null else {
    val fd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
    try {
      PdfRenderer(fd)
    } catch (error: Throwable) {
      fd.close()
      throw error
    }
  }

  fun render(index: Int, targetWidth: Int, maxEdge: Int): Bitmap {
    val size = document.getPage(index).dimensions()
    val scale = minOf(targetWidth / size.width, maxEdge / maxOf(size.width, size.height))
    checkPdf(scale > 0 && scale.isFinite(), "PDF_INVALID")
    if (platform == null) {
      return PDFRenderer(document).apply {
        isSubsamplingAllowed = true
      }.renderImage(index, scale)
    }
    return platform.openPage(index).use { page ->
      val width = (size.width * scale).roundToInt().coerceAtLeast(1)
      val height = (size.height * scale).roundToInt().coerceAtLeast(1)
      val image = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
      image.eraseColor(Color.WHITE)
      page.render(image, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
      image
    }
  }

  override fun close() { platform?.close() }
}
