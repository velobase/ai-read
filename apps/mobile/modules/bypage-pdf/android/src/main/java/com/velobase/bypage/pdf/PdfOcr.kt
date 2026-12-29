package com.velobase.bypage.pdf

import android.graphics.Bitmap
import android.util.Log
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import com.google.mlkit.vision.text.devanagari.DevanagariTextRecognizerOptions
import com.google.mlkit.vision.text.japanese.JapaneseTextRecognizerOptions
import com.google.mlkit.vision.text.korean.KoreanTextRecognizerOptions
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.io.Closeable
import java.lang.Character.UnicodeScript
import java.util.concurrent.CancellationException
import kotlin.math.sqrt

private enum class Script(val id: String) {
  CHINESE("zh"), LATIN("latin"), JAPANESE("ja"), KOREAN("ko"), DEVANAGARI("deva");

  fun open(): TextRecognizer = when (this) {
    CHINESE -> TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build())
    LATIN -> TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
    JAPANESE -> TextRecognition.getClient(JapaneseTextRecognizerOptions.Builder().build())
    KOREAN -> TextRecognition.getClient(KoreanTextRecognizerOptions.Builder().build())
    DEVANAGARI -> TextRecognition.getClient(DevanagariTextRecognizerOptions.Builder().build())
  }
}

private data class Reading(
  val script: Script, val lines: List<String>, val letters: Int,
  val confidence: Double, val score: Double
)

/** One import owns at most one open model. All candidates share the very same page bitmap. */
internal class PdfOcr(private val choice: String) : Closeable {
  private var selected = if (choice == "auto") Script.CHINESE else
    Script.entries.firstOrNull { it.id == choice } ?: throw PdfError("PDF_OCR_LANGUAGE")
  private var active: Script? = null
  private var engine: TextRecognizer? = null
  private var pagesSinceProbe = 0
  private var probed = false
  private var reliable = false

  private fun useModel(script: Script): TextRecognizer {
    if (active != script) {
      close()
      engine = script.open()
      active = script
    }
    return requireNotNull(engine)
  }

  private fun read(script: Script, image: InputImage, cancelled: () -> Boolean): Reading {
    if (cancelled()) throw CancellationException()
    val result = Tasks.await(useModel(script).process(image))
    if (cancelled()) throw CancellationException()
    val rows = result.textBlocks.flatMap { it.lines }
      .sortedWith(compareBy<Text.Line>({ it.boundingBox?.top }, { it.boundingBox?.left }))
    val lines = rows.map { it.text.trim() }.filter { it.isNotEmpty() }
    var total = 0
    var native = 0
    var han = 0
    var latin = 0
    var confidence = 0.0
    var measured = 0
    for (row in rows) {
      // Some versions of the bundled models report zero when confidence is unavailable.
      if (row.confidence > 0f && row.confidence.isFinite()) {
        confidence += row.confidence.coerceAtMost(1f) * row.text.length
        measured += row.text.length
      }
      var offset = 0
      while (offset < row.text.length) {
        val ch = row.text.codePointAt(offset)
        offset += Character.charCount(ch)
        if (!Character.isLetter(ch)) continue
        total++
        when (UnicodeScript.of(ch)) {
          UnicodeScript.HAN -> han++
          UnicodeScript.LATIN -> latin++
          UnicodeScript.HANGUL -> if (script == Script.KOREAN) native++
          UnicodeScript.HIRAGANA, UnicodeScript.KATAKANA -> if (script == Script.JAPANESE) native++
          UnicodeScript.DEVANAGARI -> if (script == Script.DEVANAGARI) native++
          else -> Unit
        }
      }
    }
    val quality = if (measured == 0) .75 else confidence / measured
    // Kana make Japanese distinct from Han-only Chinese. Every recognizer also
    // reads Latin text, so common Latin headings alone shouldn't decide the book.
    val own = when (script) {
      Script.CHINESE -> han
      Script.LATIN -> latin
      Script.JAPANESE -> if (native > 0) native + han else 0
      else -> native
    }
    val affinity = own / maxOf(1, total).toDouble()
    val distinctive = if (native >= 3 && native * 10 >= total) 1.35 else 1.0
    val coverage = sqrt(total.toDouble() + lines.size.coerceAtMost(10) * .2)
    val score = quality * coverage * (.65 + .35 * affinity) * distinctive
    return Reading(script, lines, total, quality, score)
  }

  fun recognize(bitmap: Bitmap, cancelled: () -> Boolean): List<String> {
    val image = InputImage.fromBitmap(bitmap, 0)
    if (choice != "auto") return read(selected, image, cancelled).lines
    fun candidate(script: Script): Reading? = try {
      read(script, image, cancelled)
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      // An unavailable secondary model must not discard text already recognized locally.
      Log.e(PDF_LOG, "OCR model failed script=" + script.id, error)
      close()
      null
    }
    val first = candidate(selected)
    pagesSinceProbe++
    // Sample a representative body page after a short cover. Re-evaluate if the
    // book changes script or the current model repeatedly finds little useful text.
    if (first != null) {
      val weak = first.letters < 12 || first.confidence < .58
      val compare = !probed || (!reliable && first.letters >= 24 && first.confidence >= .58) ||
        (weak && pagesSinceProbe >= 3) || pagesSinceProbe >= 24
      if (!compare) return first.lines
    }
    var best = first
    for (script in Script.entries) {
      if (script == selected) continue
      val reading = candidate(script) ?: continue
      if (best == null || reading.score > best.score) best = reading
    }
    if (best == null) throw PdfError("PDF_OCR_FAILED")
    if (first != null && reliable && best.score <= first.score * 1.08) best = first
    if (first == null || best.letters >= 12 || !reliable) selected = best.script
    reliable = reliable || (best.letters >= 24 && best.confidence >= .58)
    pagesSinceProbe = 0
    probed = true
    if (active != selected) close()
    return best.lines
  }

  override fun close() {
    engine?.close()
    engine = null
    active = null
  }
}
