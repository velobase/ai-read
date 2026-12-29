package com.velobase.bypage.reader

import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PointF
import android.graphics.RectF
import android.graphics.Typeface
import android.text.Layout
import android.text.SpannableString
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextDirectionHeuristics
import android.text.TextPaint
import android.text.style.BackgroundColorSpan
import android.text.style.ForegroundColorSpan
import android.text.style.LineHeightSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import android.text.style.SuperscriptSpan
import android.text.style.TypefaceSpan
import android.text.style.UnderlineSpan
import org.json.JSONObject
import java.util.concurrent.CancellationException
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

internal data class ReaderStyle(
  val background: Int, val ink: Int, val muted: Int, val accent: Int, val highlight: Int,
  val size: Float, val spacing: Float, val serif: Boolean, val rtl: Boolean, val mode: String
) {
  constructor(data: JSONObject) : this(
    Color.parseColor(data.getString("background")), Color.parseColor(data.getString("ink")),
    Color.parseColor(data.getString("muted")), Color.parseColor(data.getString("accent")),
    Color.parseColor(data.getString("highlight")), data.getDouble("fontSize").toFloat(),
    data.getDouble("lineHeight").toFloat(), data.getBoolean("serif"), data.getBoolean("rtl"),
    data.getString("readingMode")
  )
}

internal fun Int.opacity(alpha: Int) = (this and 0x00ffffff) or (alpha shl 24)

internal data class RangeMark(val id: String, val start: Int, val end: Int, val label: String)
internal data class Illustration(val id: String, val uri: String, val label: String, val error: String)
internal data class ReadingPoint(val paragraph: String, val source: String, val offset: Int)

// Android Layout and JS strings both count UTF-16 code units. Keep the original
// paragraph layout, even on later pages, so shaping, marks and offsets agree.
internal class Fragment(
  val paragraph: String,
  val bounds: RectF,
  val source: String = "original",
  val kind: String = "image",
  val layout: StaticLayout? = null,
  val firstLine: Int = 0,
  val lastLine: Int = 0,
  val marks: List<RangeMark> = emptyList(),
  val links: List<RangeMark> = emptyList(),
  val image: Illustration? = null
) {
  val start = layout?.getLineStart(firstLine) ?: 0
  val end = layout?.getLineEnd(lastLine) ?: 0
  val originY = bounds.top - (layout?.getLineTop(firstLine) ?: 0)
  val selectable get() = paragraph.isNotEmpty() && end > start
  fun offsetAt(x: Float, y: Float, dragging: Boolean): Int? {
    val text = layout ?: return null
    if (!selectable) return null
    val line = text.getLineForVertical((y - originY).roundToInt()).coerceIn(firstLine, lastLine)
    val localX = x - bounds.left
    if (!dragging && (y < bounds.top || y >= bounds.bottom ||
        localX < text.getLineLeft(line) || localX > text.getLineRight(line))) return null
    val nearest = text.getOffsetForHorizontal(line, localX)
    if (dragging) return nearest.coerceIn(start, end)
    // Layout returns the nearest caret, while a note or link is hit by its glyph.
    val caretX = text.getPrimaryHorizontal(nearest)
    val preceding = nearest > text.getLineStart(line) && (
      nearest == text.getLineEnd(line) ||
        (text.isRtlCharAt(nearest - 1) && localX > caretX) ||
        (!text.isRtlCharAt(nearest - 1) && localX < caretX)
      )
    return (if (preceding) nearest - 1 else nearest).coerceIn(start, end - 1)
  }

  fun path(from: Int, to: Int) = Path().also {
    layout!!.getSelectionPath(from, to, it)
    it.offset(bounds.left, originY)
  }

  fun handle(offset: Int, isStart: Boolean): PointF {
    val text = layout!!
    val line = text.getLineForOffset(if (isStart) offset else offset - 1)
    val x = if (!isStart && text.getLineForOffset(offset) != line) {
      if (text.getParagraphDirection(line) < 0) text.getLineLeft(line) else text.getLineRight(line)
    } else text.getPrimaryHorizontal(offset)
    val y = if (isStart) text.getLineTop(line) else text.getLineBottom(line)
    return PointF(bounds.left + x, originY + y)
  }
}

internal class Page(val chapter: Int, val index: Int, val fragments: List<Fragment>) {
  val anchor: ReadingPoint? = (fragments.firstOrNull { it.selectable }
    ?: fragments.firstOrNull { it.paragraph.isNotEmpty() })?.let {
    ReadingPoint(it.paragraph, it.source, it.start)
  }

  fun event(total: Int, userTurn: Boolean): Map<String, Any> {
    val visible = linkedSetOf<String>()
    val refs = linkedMapOf<Pair<String, String>, Map<String, Any>>()
    for (f in fragments) {
      if (f.paragraph.isEmpty()) continue
      visible.add(f.paragraph)
      for (link in f.links) refs.putIfAbsent(link.id to f.paragraph, mapOf(
        "id" to link.id, "label" to link.label, "paragraph" to f.paragraph, "start" to link.start
      ))
    }
    return mapOf(
      "chapterIndex" to chapter, "page" to index + 1, "totalPages" to total,
      "paragraph" to (anchor?.paragraph ?: ""), "textOffset" to (anchor?.offset ?: 0),
      "textSource" to (anchor?.source ?: "original"), "userTurn" to userTurn,
      "visibleParagraphs" to visible.toList(), "references" to refs.values.toList()
    )
  }
}

// Cache only the layouts used by this three-chapter window. Translation batches
// and note edits can repaginate without reshaping every unchanged paragraph.
internal data class LayoutKey(
  val value: String, val kind: String, val translated: Boolean, val title: Boolean,
  val style: ReaderStyle, val width: Int, val emphasis: String?,
  val links: List<RangeMark>, val marks: List<RangeMark>
)

internal class PageWindow(
  val bookId: String, val center: Int, val style: ReaderStyle, val chapters: Map<Int, List<Page>>,
  val layouts: Map<LayoutKey, StaticLayout>
) {
  fun neighbor(page: Page, delta: Int): Page? =
    chapters[page.chapter]?.getOrNull(page.index + delta)
      ?: chapters[page.chapter + delta]?.let { if (delta > 0) it.first() else it.last() }

  fun locate(chapter: Int, point: ReadingPoint?, atEnd: Boolean, previousIndex: Int): Page {
    val pages = chapters.getValue(chapter)
    if (atEnd) return pages.last()
    if (point != null) {
      var first: Page? = null
      for (page in pages) for (fragment in page.fragments) {
        if (fragment.paragraph != point.paragraph || fragment.image != null) continue
        if (first == null) first = page
        if (fragment.source == point.source && point.offset in fragment.start until fragment.end) return page
      }
      if (first != null) return first
    }
    return pages[previousIndex.coerceIn(0, pages.lastIndex)]
  }
}

private fun JSONObject.objects(key: String): List<JSONObject> {
  val array = optJSONArray(key) ?: return emptyList()
  return List(array.length()) { array.getJSONObject(it) }
}

private fun checkActive() {
  if (Thread.currentThread().isInterrupted) throw CancellationException()
}

private class LineHeight(private val desired: Int) : LineHeightSpan {
  override fun chooseHeight(
    text: CharSequence, start: Int, end: Int, spanstartv: Int, v: Int, fm: Paint.FontMetricsInt
  ) {
    val extra = (desired - (fm.descent - fm.ascent)).coerceAtLeast(0)
    fm.ascent -= extra / 2
    fm.descent += extra - extra / 2
    fm.top = fm.ascent
    fm.bottom = fm.descent
  }
}

internal class Paginator(
  private val width: Int, height: Int, private val density: Float, json: String,
  private val previous: Map<LayoutKey, StaticLayout>
) {
  private val data = JSONObject(json)
  private val style = ReaderStyle(data.getJSONObject("style"))
  private val margin = if (width > 700 * density) max(32 * density, (width - 700 * density) / 2) else 26 * density
  private val textWidth = (width - 2 * margin).roundToInt().coerceAtLeast(1)
  private val top = 14 * density
  private val capacity = (height - 30 * density).coerceAtLeast(1f)
  private val layouts = mutableMapOf<LayoutKey, StaticLayout>()
  private var y = top
  private val pages = mutableListOf<Page>()
  private var fragments = mutableListOf<Fragment>()
  private var chapter = 0

  fun paginate(): PageWindow {
    val chapters = linkedMapOf<Int, List<Page>>()
    for (key in listOf("current", "previous", "next")) {
      val payload = data.optJSONObject(key) ?: continue
      chapter = payload.getInt("chapterIndex")
      pages.clear()
      if (payload.optBoolean("showTitle") && style.mode != "translation") {
        text(null, payload.optString("title"), "heading", false, false, 24f)
      }
      val paragraphs = payload.getJSONArray("paragraphs")
      for (i in 0 until paragraphs.length()) {
        checkActive()
        val p = paragraphs.getJSONObject(i)
        val images = p.objects("images")
        val id = p.getString("id")
        val kind = p.optString("kind", "text")
        val inline = style.mode == "original"
        val translation = p.optString(if (inline) "inlineTranslation" else "translation")
        images.filter { it.optString("position") == "before" }.forEach { image(id, it) }
        if (style.mode != "translation") {
          text(p, p.getString("text"), kind, false, false, if (translation.isEmpty()) 19f else 8f)
        }
        if (translation.isNotEmpty()) {
          val translatedKind = if (kind == "heading" && style.mode == "translation") "heading" else "text"
          text(p, translation, translatedKind, true, inline, if (inline) 20f else 21f)
        }
        images.filter { it.optString("position") == "after" }.forEach { image(id, it) }
      }
      commit()
      if (pages.isEmpty()) pages.add(Page(chapter, 0, emptyList()))
      chapters[chapter] = pages.toList()
    }
    return PageWindow(data.getString("bookId"), data.getJSONObject("current").getInt("chapterIndex"), style, chapters, layouts)
  }

  private fun commit() {
    if (fragments.isNotEmpty()) pages.add(Page(chapter, pages.size, fragments))
    fragments = mutableListOf()
    y = top
  }

  private fun image(id: String, image: JSONObject) {
    val w = max(1f, image.getDouble("width").toFloat()) * density
    val h = max(1f, image.getDouble("height").toFloat()) * density
    val scale = min(1f, min(textWidth / w, capacity / h))
    val left = (width - w * scale) / 2
    if (y + h * scale > top + capacity) commit()
    fragments.add(Fragment(id, RectF(left, y, width - left, y + h * scale), image = Illustration(
      image.getString("placementId"), image.getString("uri"), image.getString("label"), image.getString("errorLabel")
    )))
    y += h * scale + 18 * density
  }

  private fun text(p: JSONObject?, value: String, kind: String, translated: Boolean, inline: Boolean, gap: Float) {
    if (value.isEmpty()) return
    val source = if (translated) "translation" else "original"
    fun ranges(key: String): List<RangeMark> = p?.objects(key).orEmpty().mapNotNull { item ->
      if (item.optString("source", "original") != source) return@mapNotNull null
      val start = max(0, item.getInt("start"))
      val end = min(value.length, item.getInt("end"))
      if (start >= end) return@mapNotNull null
      RangeMark(item.getString("id"), start, end, item.optString("label"))
    }
    val links = ranges("links")
    val marks = ranges("highlights")
    val inset = when {
      kind == "quote" -> 14f
      kind == "code" -> 10f
      inline -> 9f
      else -> 0f
    } * density
    val left = margin + inset
    val available = (textWidth - inset - (if (kind == "code") inset else 0f)).roundToInt().coerceAtLeast(1)
    val key = LayoutKey(
      value, kind, translated, p == null, style, available,
      if (translated) null else p?.optJSONArray("spans")?.toString(), links, marks
    )
    val layout = layouts.getOrPut(key) { previous[key] ?: shape(key, p) }
    var line = 0
    while (line < layout.lineCount && layout.getLineStart(line) < value.length) {
      checkActive()
      val first = line
      val lineTop = layout.getLineTop(first)
      if (y + layout.getLineBottom(line) - lineTop > top + capacity) commit()
      while (line + 1 < layout.lineCount && y + layout.getLineBottom(line + 1) - lineTop <= top + capacity) line++
      val start = layout.getLineStart(first)
      val end = layout.getLineEnd(line)
      val bottom = y + (layout.getLineBottom(line) - lineTop)
      fragments.add(Fragment(
        p?.getString("id").orEmpty(), RectF(left, y, left + available, bottom),
        source, if (inline) "inline" else kind, layout, first, line,
        marks.filter { it.start < end && it.end > start }, links.filter { it.start < end && it.end > start }
      ))
      line++
      y = bottom + gap * density
      if (line < layout.lineCount) commit()
    }
  }

  private fun shape(key: LayoutKey, p: JSONObject?): StaticLayout {
    val value = key.value
    val translated = key.translated
    val kind = key.kind
    val secondary = translated && style.mode != "translation"
    val size = when {
      key.title -> max(25f, style.size + 7)
      secondary -> max(13f, style.size - 2)
      !translated && kind == "heading" -> style.size + 3
      else -> style.size
    } * density
    val spacing = when {
      key.title -> 1.32f
      secondary -> max(1.5f, style.spacing - 0.1f)
      else -> style.spacing
    }
    val face = when {
      kind == "code" -> Typeface.MONOSPACE
      style.serif && !translated -> Typeface.SERIF
      else -> Typeface.SANS_SERIF
    }
    val paint = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
      textSize = size
      color = if (secondary) this@Paginator.style.muted else this@Paginator.style.ink
      typeface = Typeface.create(face, when (kind) {
        "heading" -> Typeface.BOLD
        "quote" -> Typeface.ITALIC
        else -> Typeface.NORMAL
      })
    }
    val body = SpannableString(value)
    fun span(item: Any, from: Int, to: Int) {
      body.setSpan(item, from, to, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
    span(LineHeight(ceil(size * spacing).toInt()), 0, value.length)
    if (p != null && !translated) {
      for (part in p.objects("spans")) {
        val from = max(0, part.optInt("start"))
        val to = min(value.length, part.optInt("end"))
        if (from >= to) continue
        when (part.optString("style")) {
          "b" -> span(StyleSpan(Typeface.BOLD), from, to)
          "i" -> span(StyleSpan(Typeface.ITALIC), from, to)
          "code" -> {
            span(TypefaceSpan("monospace"), from, to)
            span(BackgroundColorSpan(style.muted.opacity(30)), from, to)
          }
          "sup" -> {
            span(SuperscriptSpan(), from, to)
            span(RelativeSizeSpan(0.72f), from, to)
          }
        }
      }
    }
    key.marks.forEach { span(BackgroundColorSpan(style.highlight), it.start, it.end) }
    key.links.forEach {
      span(ForegroundColorSpan(style.accent), it.start, it.end)
      span(UnderlineSpan(), it.start, it.end)
    }

    val rtl = style.rtl && !translated
    return StaticLayout.Builder.obtain(body, 0, body.length, paint, key.width)
      .setTextDirection(if (rtl) TextDirectionHeuristics.FIRSTSTRONG_RTL else TextDirectionHeuristics.FIRSTSTRONG_LTR)
      .setIncludePad(false)
      .setBreakStrategy(Layout.BREAK_STRATEGY_SIMPLE)
      .setHyphenationFrequency(Layout.HYPHENATION_FREQUENCY_NONE)
      .build()
  }
}
