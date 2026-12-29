package com.velobase.bypage.pdf

import android.graphics.RectF
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.PDPageTree
import com.tom_roush.pdfbox.text.PDFTextStripper
import com.tom_roush.pdfbox.text.TextPosition
import java.util.concurrent.CancellationException
import kotlin.math.abs

private fun cjk(point: Int): Boolean = when (Character.UnicodeScript.of(point)) {
  Character.UnicodeScript.HAN, Character.UnicodeScript.HIRAGANA, Character.UnicodeScript.KATAKANA -> true
  else -> false
}
private val marker = Regex("[0-9]{1,3}[.)]")
private val listItem = Regex("^[0-9]{1,3}[.)]\\s+")
private data class Glyph(val start: Int, val end: Int, val bounds: RectF)
private data class Line(val text: String, val bounds: RectF)
internal data class Hit(val page: Int, val boxes: List<RectF>, val evidence: Map<String, String>?)

/** Read one physical page, retaining UTF-16 offsets only for an in-progress search. */
internal class PdfText(
  private val index: Int,
  private val search: Boolean,
  private val cancelled: () -> Boolean
) : PDFTextStripper() {
  private val text = StringBuilder()
  private val glyphs = mutableListOf<Glyph>()
  private val lines = mutableListOf<Line>()
  private var lineStart = 0
  private val lineBounds = RectF()
  private var characters = 0
  private val textLimit = if (search) 1024 * 1024 else MAX_TEXT

  init {
    sortByPosition = true
    // processPages visits only the requested page. PDFBox's internal iterator stays at 0.
    startPage = 0
  }

  override fun processPages(pages: PDPageTree) {
    val page = pages.get(index)
    if (page.hasContents()) processPage(page)
  }

  override fun processTextPosition(position: TextPosition) {
    if (cancelled()) throw CancellationException()
    characters += position.unicode.length
    checkPdf(characters <= textLimit, "PDF_TEXT_LIMIT")
    super.processTextPosition(position)
  }

  override fun writeString(value: String, positions: List<TextPosition>) {
    val start = text.length
    text.append(value)
    var offset = start
    for (glyph in positions) {
      val height = maxOf(glyph.height, glyph.fontSizeInPt * .8f, 1f)
      val box = RectF(glyph.x, glyph.y - height, glyph.x + maxOf(glyph.width, 1f), glyph.y + height * .2f)
      lineBounds.union(box)
      if (search) {
        val end = minOf(text.length, offset + glyph.unicode.length)
        if (end > offset) glyphs.add(Glyph(offset, end, box))
        offset = end
      }
    }
    checkPdf(text.length <= textLimit, "PDF_TEXT_LIMIT")
  }

  override fun writeWordSeparator() { text.append(' ') }

  override fun writeLineSeparator() {
    if (text.length == lineStart) return
    val value = text.substring(lineStart).trim()
    if (value.isNotEmpty() && !search) lines.add(Line(value, RectF(lineBounds)))
    lineBounds.setEmpty()
    text.append('\n')
    lineStart = text.length
  }

  fun read(document: PDDocument): PdfText {
    getText(document)
    writeLineSeparator()
    return this
  }

  /** Preserve reading order; fold a detached list marker only if geometry identifies one body. */
  private fun joinedLines(): List<Line> {
    val listIndices = lines.indices.filter { marker.matches(lines[it].text) }.toSet()
    if (listIndices.isEmpty()) return lines
    val claims = mutableMapOf<Int, MutableList<Int>>()
    val byTop = lines.indices.filter { it !in listIndices }.sortedBy { lines[it].bounds.centerY() }
    for (i in listIndices) {
      if (cancelled()) throw CancellationException()
      val box = lines[i].bounds
      val low = box.centerY() - box.height() * .25f
      val high = box.centerY() + box.height() * .25f
      val start = byTop.binarySearch { if (lines[it].bounds.centerY() < low) -1 else 1 }.inv()
      var candidate: Int? = null
      for (k in start until byTop.size) {
        val j = byTop[k]
        val body = lines[j].bounds
        if (body.centerY() > high) break
        val gap = body.left - box.right
        if (gap < 0 || gap > maxOf(body.height(), box.height()) * 2 ||
          abs(body.centerY() - box.centerY()) > minOf(body.height(), box.height()) * .25f) continue
        if (candidate != null) { candidate = null; break }
        candidate = j
      }
      candidate?.let { claims.getOrPut(it) { mutableListOf() }.add(i) }
    }
    val consumed = mutableSetOf<Int>()
    val output = lines.toMutableList()
    for ((i, markers) in claims) {
      val other = markers.singleOrNull() ?: continue
      val body = lines[i]
      val number = lines[other]
      output[i] = Line(number.text + " " + body.text, RectF(body.bounds).apply { union(number.bounds) })
      consumed.add(other)
    }
    return output.filterIndexed { i, _ -> i !in consumed }
  }

  fun blocks(): List<String> {
    val output = mutableListOf<String>()
    val paragraph = StringBuilder()
    fun commit() {
      if (paragraph.isNotEmpty()) output.add(paragraph.toString())
      paragraph.setLength(0)
    }
    var previous: RectF? = null
    for ((value, bounds) in joinedLines()) {
      val last = previous
      if (last != null) {
        val height = maxOf(last.height(), bounds.height(), 1f)
        if (listItem.containsMatchIn(value) || bounds.top - last.bottom > height * .65f ||
          bounds.bottom < last.top || abs(bounds.height() - last.height()) > 2 ||
          abs(bounds.left - last.left) > height * 3) commit()
      }
      if (paragraph.isNotEmpty() &&
        !(cjk(paragraph.codePointBefore(paragraph.length)) && cjk(value.codePointAt(0)))) {
        paragraph.append(' ')
      }
      paragraph.append(value)
      previous = bounds
    }
    commit()
    return output
  }

  val length get() = text.length
  val hasText get() = text.isNotBlank()

  private fun evidence(start: Int, end: Int): Map<String, String>? {
    fun boundary(i: Int) = i == 0 || i == text.length ||
      !Character.isSurrogatePair(text[i - 1], text[i])
    if (end - start !in 1..640 || !boundary(start) || !boundary(end)) return null
    var before = maxOf(0, start - 80)
    var after = minOf(text.length, end + 80)
    if (!boundary(before)) before++
    if (!boundary(after)) after--
    return mapOf(
      "quote" to text.substring(start, end),
      "before" to text.substring(before, start),
      "after" to text.substring(end, after)
    )
  }

  /** Return true only after finding an additional match beyond the result budget. */
  fun find(pattern: Regex, results: MutableList<Hit>): Boolean {
    var cursor = 0
    for (match in pattern.findAll(text)) {
      if (cancelled()) throw CancellationException()
      if (results.size == 2000) return true
      val start = match.range.first
      val end = match.range.last + 1
      while (cursor < glyphs.size && glyphs[cursor].end <= start) cursor++
      var i = cursor
      val boxes = mutableListOf<RectF>()
      while (i < glyphs.size && glyphs[i].start < end) {
        val box = glyphs[i++].bounds
        val last = boxes.lastOrNull()
        if (last != null && abs(box.centerY() - last.centerY()) < box.height() / 2) last.union(box)
        else boxes.add(RectF(box))
      }
      results.add(Hit(index + 1, boxes, evidence(start, end)))
    }
    return false
  }
}
