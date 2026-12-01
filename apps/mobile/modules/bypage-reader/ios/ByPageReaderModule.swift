import ExpoModulesCore
import ImageIO
import NaturalLanguage
import UIKit

// MARK: - Decodable Payloads (Native Pagination v2)

private struct NativeSpan: Decodable {
  let start: Int
  let end: Int
  let style: String // "b" | "i" | "code" | "sup"
}

private struct NativeHighlight: Decodable {
  let id: String
  let start: Int
  let end: Int
  let source: String // "original" | "translation"
}

private struct NativeReference: Decodable {
  let id: String
  let start: Int
  let end: Int
  let label: String
}

private struct NativeImage: Decodable {
  let placementId: String
  let uri: String
  let width: Double
  let height: Double
  let position: String // "before" | "after"
  let label: String
  let hint: String
  let errorLabel: String
}

private struct NativeParagraph: Decodable {
  let id: String
  let text: String
  let kind: String // "text" | "heading" | "quote" | "code"
  let spans: [NativeSpan]?
  let translation: String?
  let inlineTranslation: String?
  let highlights: [NativeHighlight]?
  let links: [NativeReference]?
  let images: [NativeImage]?
}

private struct NativeChapterPayload: Decodable {
  let chapterIndex: Int
  let id: String
  let title: String
  let showTitle: Bool
  let paragraphs: [NativeParagraph]
}

private struct NativeStylePayload: Decodable {
  let fontSize: Double
  let lineHeight: Double
  let serif: Bool
  let background: String
  let ink: String
  let muted: String
  let accent: String
  let highlight: String
  let rtl: Bool
  let readingMode: String // "original" | "bilingual" | "translation"
  let pendingLabel: String
}

private struct NativeReaderPayload: Decodable {
  let bookId: String
  let totalChapters: Int
  let current: NativeChapterPayload
  let previous: NativeChapterPayload?
  let next: NativeChapterPayload?
  let style: NativeStylePayload
}

private struct NativeAnchorCommand: Decodable {
  let commandId: Int
  let chapterIndex: Int
  let paragraphId: String
  let textOffset: Int
  let textSource: String
  let startAtEnd: Bool
}

// MARK: - Internal Paginated Model

private struct RenderedFragment {
  let paragraphId: String?
  let source: String // "original" | "translation"
  let kind: String
  let text: String
  let attributed: NSAttributedString?
  let start: Int
  let end: Int
  let height: CGFloat
  let gap: CGFloat
  let placeholder: Bool
  let image: NativeImage?
  let imageWidth: CGFloat
  let highlights: [NativeHighlight]
  let links: [NativeReference]
  let isQuote: Bool
  let isCode: Bool
  let isInlineTranslation: Bool
}

private struct PaginatedPage {
  let chapterIndex: Int
  let pageIndex: Int
  let totalPages: Int
  let horizontal: CGFloat
  let rtl: Bool
  let background: UIColor
  let highlightColor: UIColor
  let accentColor: UIColor
  let mutedColor: UIColor
  let fragments: [RenderedFragment]
}

private struct ActiveSelection {
  let fragmentIndex: Int
  let paragraphId: String
  let source: String
  let fragmentStart: Int
  var localStart: Int
  var localEnd: Int
}

// MARK: - Utilities

private func parseColor(_ value: String) -> UIColor {
  let raw = value.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
  guard raw.count == 6, let number = UInt(raw, radix: 16) else { return .label }
  return UIColor(
    red: CGFloat((number >> 16) & 255) / 255,
    green: CGFloat((number >> 8) & 255) / 255,
    blue: CGFloat(number & 255) / 255,
    alpha: 1
  )
}

private func containsCJK(_ text: String) -> Bool {
  for scalar in text.unicodeScalars {
    let v = scalar.value
    if (0x3400...0x9FFF).contains(v) || (0x3040...0x30FF).contains(v) || (0xAC00...0xD7AF).contains(v) {
      return true
    }
  }
  return false
}

private func readerFont(
  size: CGFloat,
  serif: Bool,
  kind: String,
  bold: Bool,
  italic: Bool,
  cjk: Bool = false
) -> UIFont {
  if kind == "code" {
    return UIFont(name: "Menlo-Regular", size: max(12, size - 1.5))
      ?? UIFont.monospacedSystemFont(ofSize: max(12, size - 1.5), weight: .regular)
  }
  if cjk {
    // Use Songti SC for CJK serif so Chinese glyphs and Latin/digits stay visually matched
    // instead of mixing PingFang sans with Georgia old-style jumping figures.
    if serif {
      let name = bold ? "STSongti-SC-Bold" : "STSongti-SC-Regular"
      if let songti = UIFont(name: name, size: size) ?? UIFont(name: "SongtiSC-Regular", size: size) {
        return songti
      }
    }
    return UIFont.systemFont(ofSize: size, weight: bold ? .semibold : .regular)
  }
  var base: UIFont
  if serif {
    base = UIFont(name: "Georgia", size: size) ?? UIFont.systemFont(ofSize: size, weight: bold ? .semibold : .regular)
  } else {
    base = UIFont.systemFont(ofSize: size, weight: bold ? .semibold : .regular)
  }
  var traits = base.fontDescriptor.symbolicTraits
  if bold { traits.insert(.traitBold) }
  if italic { traits.insert(.traitItalic) }
  if let descriptor = base.fontDescriptor.withSymbolicTraits(traits) {
    return UIFont(descriptor: descriptor, size: size)
  }
  return base
}

private func fittedImageSize(width: Double, height: Double, maxWidth: CGFloat, maxHeight: CGFloat) -> CGSize {
  let w = max(1, CGFloat(width))
  let h = max(1, CGFloat(height))
  let capW = min(maxWidth, w)
  let capH = max(48, min(maxHeight, h * (capW / w)))
  let scale = min(capW / w, capH / h, 1)
  return CGSize(width: max(1, floor(w * scale)), height: max(1, floor(h * scale)))
}

private func clampUTF16(_ value: Int, in text: NSString, snapBackward: Bool) -> Int {
  var pos = max(0, min(value, text.length))
  if pos > 0 && pos < text.length {
    let prev = text.character(at: pos - 1)
    let curr = text.character(at: pos)
    if (0xD800...0xDBFF).contains(prev) && (0xDC00...0xDFFF).contains(curr) {
      pos += snapBackward ? -1 : 1
    }
  }
  return max(0, min(pos, text.length))
}

private func wordRange(around utf16Offset: Int, in string: String) -> NSRange {
  let ns = string as NSString
  guard ns.length > 0 else { return NSRange(location: 0, length: 0) }
  let safeOffset = clampUTF16(min(utf16Offset, max(0, ns.length - 1)), in: ns, snapBackward: true)
  let tokenizer = NLTokenizer(unit: .word)
  tokenizer.string = string
  var best: NSRange?
  var nearest: (range: NSRange, dist: Int)?
  tokenizer.enumerateTokens(in: string.startIndex..<string.endIndex) { tokenRange, _ in
    let r = NSRange(tokenRange, in: string)
    if r.location <= safeOffset && safeOffset < NSMaxRange(r) {
      best = r
      return false
    }
    let dist = safeOffset < r.location ? (r.location - safeOffset) : (safeOffset - NSMaxRange(r))
    if nearest == nil || dist < nearest!.dist {
      nearest = (r, dist)
    }
    return true
  }
  if let best, best.length > 0 { return best }
  if let nearest, nearest.range.length > 0 && nearest.dist <= 6 { return nearest.range }
  let composed = ns.rangeOfComposedCharacterSequence(at: safeOffset)
  return composed.length > 0 ? composed : NSRange(location: safeOffset, length: min(1, ns.length - safeOffset))
}

// MARK: - Native TextKit Paginator

private enum NativeChapterPaginator {
  static func paginate(
    chapter: NativeChapterPayload,
    style: NativeStylePayload,
    viewport: CGSize
  ) -> [PaginatedPage] {
    let width = max(120, viewport.width)
    let height = max(120, viewport.height)
    let horizontal: CGFloat = width > 700 ? max(32, (width - 700) / 2) : 26
    let textWidth = max(80, width - horizontal * 2)
    let topInset: CGFloat = 14
    let bottomInset: CGFloat = 16
    let capacity = max(80, height - topInset - bottomInset)

    let bgColor = parseColor(style.background)
    let inkColor = parseColor(style.ink)
    let mutedColor = parseColor(style.muted)
    let accentColor = parseColor(style.accent)
    let highlightColor = parseColor(style.highlight)
    let baseSize = CGFloat(max(14, min(32, style.fontSize)))
    let lineMult = CGFloat(max(1.3, min(2.3, style.lineHeight)))

    struct RawBlock {
      let paragraphId: String?
      let source: String
      let kind: String
      let text: String
      let attributed: NSAttributedString?
      let lineHeight: CGFloat
      let afterGap: CGFloat
      let placeholder: Bool
      let image: NativeImage?
      let highlights: [NativeHighlight]
      let links: [NativeReference]
      let isQuote: Bool
      let isCode: Bool
      let isInlineTranslation: Bool
    }

    func makeAttributed(
      text: String,
      size: CGFloat,
      lineHeight: CGFloat,
      serif: Bool,
      kind: String,
      color: UIColor,
      spans: [NativeSpan]?,
      highlights: [NativeHighlight],
      links: [NativeReference],
      rtl: Bool
    ) -> NSAttributedString {
      let isHeading = kind == "heading"
      let isQuote = kind == "quote"
      let isCJK = containsCJK(text)
      let font = readerFont(size: size, serif: serif, kind: kind, bold: isHeading, italic: isQuote, cjk: isCJK)
      let paraStyle = NSMutableParagraphStyle()
      paraStyle.minimumLineHeight = lineHeight
      paraStyle.maximumLineHeight = lineHeight
      paraStyle.alignment = rtl ? .right : .natural
      paraStyle.lineBreakMode = .byWordWrapping
      if isQuote {
        paraStyle.firstLineHeadIndent = 14
        paraStyle.headIndent = 14
      } else if kind == "code" {
        paraStyle.firstLineHeadIndent = 10
        paraStyle.headIndent = 10
        paraStyle.tailIndent = -10
      }

      let attr = NSMutableAttributedString(
        string: text,
        attributes: [
          .font: font,
          .foregroundColor: color,
          .paragraphStyle: paraStyle,
          .baselineOffset: (lineHeight - font.lineHeight) / 2,
        ]
      )
      let fullLen = attr.length
      if let spans {
        for span in spans {
          let from = max(0, span.start)
          let to = min(fullLen, span.end)
          guard to > from else { continue }
          let range = NSRange(location: from, length: to - from)
          switch span.style {
          case "b":
            let f = readerFont(size: size, serif: serif, kind: kind, bold: true, italic: isQuote, cjk: isCJK)
            attr.addAttribute(.font, value: f, range: range)
          case "i":
            let f = readerFont(size: size, serif: serif, kind: kind, bold: isHeading, italic: true, cjk: isCJK)
            attr.addAttribute(.font, value: f, range: range)
          case "code":
            let f = readerFont(size: size, serif: false, kind: "code", bold: false, italic: false, cjk: false)
            attr.addAttributes([.font: f, .backgroundColor: mutedColor.withAlphaComponent(0.12)], range: range)
          case "sup":
            let supSize = max(10, size * 0.72)
            let f = readerFont(size: supSize, serif: serif, kind: kind, bold: isHeading, italic: isQuote, cjk: isCJK)
            attr.addAttributes([.font: f, .baselineOffset: (lineHeight - font.lineHeight) / 2 + size * 0.28], range: range)
          default:
            break
          }
        }
      }
      for mark in highlights {
        let from = max(0, mark.start)
        let to = min(fullLen, mark.end)
        if to > from {
          attr.addAttribute(.backgroundColor, value: highlightColor, range: NSRange(location: from, length: to - from))
        }
      }
      for link in links {
        let from = max(0, link.start)
        let to = min(fullLen, link.end)
        if to > from {
          attr.addAttributes(
            [.foregroundColor: accentColor, .underlineStyle: NSUnderlineStyle.single.rawValue],
            range: NSRange(location: from, length: to - from)
          )
        }
      }
      return attr
    }

    var blocks: [RawBlock] = []
    let chapterHasAnyTranslation = chapter.paragraphs.contains { !($0.translation ?? "").isEmpty }
    let fallbackOriginalWhenUntranslated = style.readingMode == "translation" && style.pendingLabel.isEmpty
    if chapter.showTitle && (style.readingMode != "translation" || (fallbackOriginalWhenUntranslated && !chapterHasAnyTranslation)) && !chapter.title.isEmpty {
      let titleSize = max(25, baseSize + 7)
      let titleLH = ceil(titleSize * 1.32)
      let attr = makeAttributed(
        text: chapter.title,
        size: titleSize,
        lineHeight: titleLH,
        serif: style.serif,
        kind: "heading",
        color: inkColor,
        spans: nil,
        highlights: [],
        links: [],
        rtl: style.rtl
      )
      blocks.append(
        RawBlock(
          paragraphId: nil,
          source: "original",
          kind: "heading",
          text: chapter.title,
          attributed: attr,
          lineHeight: titleLH,
          afterGap: 24,
          placeholder: false,
          image: nil,
          highlights: [],
          links: [],
          isQuote: false,
          isCode: false,
          isInlineTranslation: false
        )
      )
    }

    for p in chapter.paragraphs {
      let beforeImgs = (p.images ?? []).filter { $0.position == "before" }
      let afterImgs = (p.images ?? []).filter { $0.position == "after" }
      for img in beforeImgs {
        blocks.append(
          RawBlock(
            paragraphId: p.id,
            source: "original",
            kind: "image",
            text: "",
            attributed: nil,
            lineHeight: 0,
            afterGap: 18,
            placeholder: false,
            image: img,
            highlights: [],
            links: [],
            isQuote: false,
            isCode: false,
            isInlineTranslation: false
          )
        )
      }

      let origHighlights = (p.highlights ?? []).filter { $0.source == "original" }
      let transHighlights = (p.highlights ?? []).filter { $0.source == "translation" }
      let origLinks = p.links ?? []
      let hasTranslation = !(p.translation ?? "").isEmpty
      let hasInline = style.readingMode == "original" && !(p.inlineTranslation ?? "").isEmpty

      let fallbackOriginal = fallbackOriginalWhenUntranslated && !hasTranslation
      if style.readingMode != "translation" || fallbackOriginal {
        let size = p.kind == "heading" ? baseSize + 3 : baseSize
        let lh = ceil(size * lineMult)
        let attr = makeAttributed(
          text: p.text,
          size: size,
          lineHeight: lh,
          serif: style.serif,
          kind: p.kind,
          color: inkColor,
          spans: p.spans,
          highlights: origHighlights,
          links: origLinks,
          rtl: style.rtl
        )
        let showsFollower = hasInline || (style.readingMode == "bilingual" && (hasTranslation || (!p.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !style.pendingLabel.isEmpty)))
        let pairedGap: CGFloat = showsFollower ? 8 : 19
        blocks.append(
          RawBlock(
            paragraphId: p.id,
            source: "original",
            kind: p.kind,
            text: p.text,
            attributed: attr,
            lineHeight: lh,
            afterGap: pairedGap,
            placeholder: false,
            image: nil,
            highlights: origHighlights,
            links: origLinks,
            isQuote: p.kind == "quote",
            isCode: p.kind == "code",
            isInlineTranslation: false
          )
        )
      }

      if hasInline, let inlineText = p.inlineTranslation {
        let size = max(13, baseSize - 2)
        let lh = ceil(size * max(1.5, lineMult - 0.1))
        let attr = makeAttributed(
          text: inlineText,
          size: size,
          lineHeight: lh,
          serif: false,
          kind: "text",
          color: mutedColor,
          spans: nil,
          highlights: transHighlights,
          links: [],
          rtl: false
        )
        blocks.append(
          RawBlock(
            paragraphId: p.id,
            source: "translation",
            kind: "text",
            text: inlineText,
            attributed: attr,
            lineHeight: lh,
            afterGap: 20,
            placeholder: false,
            image: nil,
            highlights: transHighlights,
            links: [],
            isQuote: false,
            isCode: false,
            isInlineTranslation: true
          )
        )
      }

      if style.readingMode != "original" {
        if let translated = p.translation, !translated.isEmpty {
          let isBilingual = style.readingMode == "bilingual"
          let size = isBilingual ? max(13, baseSize - 2) : baseSize
          let lh = ceil(size * (isBilingual ? max(1.5, lineMult - 0.1) : lineMult))
          let attr = makeAttributed(
            text: translated,
            size: size,
            lineHeight: lh,
            serif: false,
            kind: p.kind == "heading" && !isBilingual ? "heading" : "text",
            color: isBilingual ? mutedColor : inkColor,
            spans: nil,
            highlights: transHighlights,
            links: [],
            rtl: false
          )
          blocks.append(
            RawBlock(
              paragraphId: p.id,
              source: "translation",
              kind: p.kind,
              text: translated,
              attributed: attr,
              lineHeight: lh,
              afterGap: 21,
              placeholder: false,
              image: nil,
              highlights: transHighlights,
              links: [],
              isQuote: false,
              isCode: false,
              isInlineTranslation: false
            )
          )
        } else if !p.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !style.pendingLabel.isEmpty {
          let label = style.pendingLabel
          let lh: CGFloat = 24
          let attr = makeAttributed(
            text: label,
            size: 12.5,
            lineHeight: lh,
            serif: false,
            kind: "text",
            color: mutedColor.withAlphaComponent(0.6),
            spans: nil,
            highlights: [],
            links: [],
            rtl: false
          )
          blocks.append(
            RawBlock(
              paragraphId: p.id,
              source: "original",
              kind: "text",
              text: label,
              attributed: attr,
              lineHeight: lh,
              afterGap: 18,
              placeholder: true,
              image: nil,
              highlights: [],
              links: [],
              isQuote: false,
              isCode: false,
              isInlineTranslation: false
            )
          )
        }
      }

      for img in afterImgs {
        blocks.append(
          RawBlock(
            paragraphId: p.id,
            source: "original",
            kind: "image",
            text: "",
            attributed: nil,
            lineHeight: 0,
            afterGap: 18,
            placeholder: false,
            image: img,
            highlights: [],
            links: [],
            isQuote: false,
            isCode: false,
            isInlineTranslation: false
          )
        )
      }
    }

    // Measure lines synchronously with TextKit and slice into pages.
    var rawPages: [[RenderedFragment]] = []
    var current: [RenderedFragment] = []
    var used: CGFloat = 0

    func commit() {
      if !current.isEmpty {
        rawPages.append(current)
        current = []
        used = 0
      }
    }

    let storage = NSTextStorage()
    let layoutManager = NSLayoutManager()
    let container = NSTextContainer(size: CGSize(width: textWidth, height: .greatestFiniteMagnitude))
    container.lineFragmentPadding = 0
    container.maximumNumberOfLines = 0
    container.lineBreakMode = .byWordWrapping
    layoutManager.addTextContainer(container)
    storage.addLayoutManager(layoutManager)

    for block in blocks {
      if let img = block.image {
        let fitted = fittedImageSize(width: img.width, height: img.height, maxWidth: textWidth, maxHeight: capacity)
        if !current.isEmpty && used + fitted.height > capacity { commit() }
        current.append(
          RenderedFragment(
            paragraphId: block.paragraphId,
            source: "original",
            kind: "image",
            text: "",
            attributed: nil,
            start: 0,
            end: 0,
            height: fitted.height,
            gap: block.afterGap,
            placeholder: false,
            image: img,
            imageWidth: fitted.width,
            highlights: [],
            links: [],
            isQuote: false,
            isCode: false,
            isInlineTranslation: false
          )
        )
        used += fitted.height + block.afterGap
        if used >= capacity { commit() }
        continue
      }

      guard let attributed = block.attributed, attributed.length > 0 else { continue }
      storage.setAttributedString(attributed)
      layoutManager.ensureLayout(for: container)
      let totalGlyphs = layoutManager.numberOfGlyphs

      var lineRanges: [(range: NSRange, height: CGFloat)] = []
      if totalGlyphs > 0 {
        var glyphIdx = 0
        while glyphIdx < totalGlyphs {
          var effectiveGlyphRange = NSRange(location: 0, length: 0)
          let rect = layoutManager.lineFragmentRect(forGlyphAt: glyphIdx, effectiveRange: &effectiveGlyphRange)
          let charRange = layoutManager.characterRange(forGlyphRange: effectiveGlyphRange, actualGlyphRange: nil)
          let lineH = max(block.lineHeight, ceil(rect.height))
          lineRanges.append((charRange, lineH))
          glyphIdx = NSMaxRange(effectiveGlyphRange)
        }
      } else {
        lineRanges.append((NSRange(location: 0, length: attributed.length), block.lineHeight))
      }

      var lineIdx = 0
      while lineIdx < lineRanges.count {
        if !current.isEmpty && used + lineRanges[lineIdx].height > capacity {
          commit()
        }
        let startLine = lineIdx
        var sliceHeight: CGFloat = 0
        while lineIdx < lineRanges.count {
          let nextH = lineRanges[lineIdx].height
          if lineIdx > startLine && used + sliceHeight + nextH > capacity { break }
          sliceHeight += nextH
          lineIdx += 1
        }
        let charStart = lineRanges[startLine].range.location
        let charEnd = min(attributed.length, NSMaxRange(lineRanges[lineIdx - 1].range))
        let sliceRange = NSRange(location: charStart, length: max(0, charEnd - charStart))
        let subAttr = attributed.attributedSubstring(from: sliceRange)
        let subText = subAttr.string
        let isLastSlice = lineIdx == lineRanges.count
        let gap = isLastSlice ? block.afterGap : 0

        let slicedHighlights = block.highlights.compactMap { mark -> NativeHighlight? in
          let from = max(0, mark.start - charStart)
          let to = min(sliceRange.length, mark.end - charStart)
          return to > from ? NativeHighlight(id: mark.id, start: from, end: to, source: mark.source) : nil
        }
        let slicedLinks = block.links.compactMap { link -> NativeReference? in
          let from = max(0, link.start - charStart)
          let to = min(sliceRange.length, link.end - charStart)
          return to > from ? NativeReference(id: link.id, start: from, end: to, label: link.label) : nil
        }

        current.append(
          RenderedFragment(
            paragraphId: block.paragraphId,
            source: block.source,
            kind: block.kind,
            text: subText,
            attributed: subAttr,
            start: charStart,
            end: charEnd,
            height: sliceHeight,
            gap: gap,
            placeholder: block.placeholder,
            image: nil,
            imageWidth: 0,
            highlights: slicedHighlights,
            links: slicedLinks,
            isQuote: block.isQuote,
            isCode: block.isCode,
            isInlineTranslation: block.isInlineTranslation
          )
        )
        used += sliceHeight + gap
        if !isLastSlice { commit() }
      }
    }
    commit()

    if rawPages.isEmpty { rawPages = [[]] }
    let total = rawPages.count
    return rawPages.enumerated().map { idx, fragments in
      PaginatedPage(
        chapterIndex: chapter.chapterIndex,
        pageIndex: idx,
        totalPages: total,
        horizontal: horizontal,
        rtl: style.rtl,
        background: bgColor,
        highlightColor: highlightColor,
        accentColor: accentColor,
        mutedColor: mutedColor,
        fragments: fragments
      )
    }
  }
}

// MARK: - TextKit Fragment Surface (Hit Testing + Inline Selection)

private final class ReadingTextView: UIView {
  private let storage = NSTextStorage()
  private let manager = NSLayoutManager()
  private let container = NSTextContainer(size: .zero)
  private var layoutSize = CGSize.zero
  private(set) var fragment: RenderedFragment?
  private var selectionRange: NSRange?
  private var accentColor: UIColor = .systemBlue
  private var mutedColor: UIColor = .secondaryLabel

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    backgroundColor = .clear
    contentMode = .redraw
    storage.addLayoutManager(manager)
    manager.addTextContainer(container)
    container.lineFragmentPadding = 0
    container.maximumNumberOfLines = 0
    container.lineBreakMode = .byWordWrapping
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) unavailable") }

  func configure(_ fragment: RenderedFragment, accent: UIColor, muted: UIColor, selection: NSRange?) {
    self.fragment = fragment
    self.accentColor = accent
    self.mutedColor = muted
    self.selectionRange = selection
    if let attributed = fragment.attributed {
      storage.setAttributedString(attributed)
    } else {
      storage.setAttributedString(NSAttributedString(string: ""))
    }
    layoutSize = .zero
    isAccessibilityElement = true
    accessibilityLabel = fragment.text
    accessibilityTraits = .staticText
    setNeedsDisplay()
  }

  func setSelection(_ range: NSRange?) {
    if selectionRange != range {
      selectionRange = range
      setNeedsDisplay()
    }
  }

  private func ensureLayout() {
    guard bounds.width > 0, bounds.height > 0 else { return }
    if layoutSize != bounds.size {
      layoutSize = bounds.size
      container.size = CGSize(width: bounds.width, height: max(bounds.height + 64, bounds.height))
      manager.ensureLayout(for: container)
    }
  }

  override func draw(_ rect: CGRect) {
    ensureLayout()
    guard let context = UIGraphicsGetCurrentContext(), let fragment else { return }

    if fragment.isQuote {
      context.saveGState()
      mutedColor.withAlphaComponent(0.32).setFill()
      UIBezierPath(roundedRect: CGRect(x: 0, y: 4, width: 2.5, height: max(8, bounds.height - 8)), cornerRadius: 1.25).fill()
      context.restoreGState()
    } else if fragment.isCode {
      context.saveGState()
      mutedColor.withAlphaComponent(0.08).setFill()
      UIBezierPath(roundedRect: bounds.insetBy(dx: 0, dy: 2), cornerRadius: 8).fill()
      context.restoreGState()
    } else if fragment.isInlineTranslation {
      context.saveGState()
      accentColor.withAlphaComponent(0.28).setFill()
      UIBezierPath(roundedRect: CGRect(x: 0, y: 3, width: 2, height: max(8, bounds.height - 6)), cornerRadius: 1).fill()
      context.restoreGState()
    }

    if let sel = selectionRange, sel.length > 0, storage.length > 0 {
      let clamped = NSRange(
        location: max(0, min(sel.location, storage.length)),
        length: max(0, min(sel.length, storage.length - max(0, min(sel.location, storage.length))))
      )
      if clamped.length > 0 {
        context.saveGState()
        accentColor.withAlphaComponent(0.22).setFill()
        let glyphRange = manager.glyphRange(forCharacterRange: clamped, actualCharacterRange: nil)
        manager.enumerateEnclosingRects(
          forGlyphRange: glyphRange,
          withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0),
          in: container
        ) { enclosing, _ in
          UIBezierPath(roundedRect: enclosing.insetBy(dx: -1, dy: 2), cornerRadius: 3).fill()
        }
        context.restoreGState()
      }
    }

    let range = manager.glyphRange(for: container)
    manager.drawBackground(forGlyphRange: range, at: .zero)
    manager.drawGlyphs(forGlyphRange: range, at: .zero)
  }

  func characterIndex(at point: CGPoint, clamped: Bool = false) -> Int? {
    ensureLayout()
    guard storage.length > 0, manager.numberOfGlyphs > 0 else { return nil }
    if !clamped && !bounds.insetBy(dx: -6, dy: -6).contains(point) { return nil }
    let target = CGPoint(
      x: max(0, min(point.x, bounds.width - 1)),
      y: max(0, min(point.y, max(0, manager.usedRect(for: container).maxY - 1)))
    )
    var fraction: CGFloat = 0
    let glyph = manager.glyphIndex(for: target, in: container, fractionOfDistanceThroughGlyph: &fraction)
    if !clamped {
      let glyphRect = manager.boundingRect(forGlyphRange: NSRange(location: glyph, length: 1), in: container)
      if !glyphRect.insetBy(dx: -12, dy: -10).contains(point) { return nil }
    }
    var charIdx = manager.characterIndexForGlyph(at: glyph)
    if clamped && fraction > 0.65 && charIdx + 1 <= storage.length {
      charIdx += 1
    }
    return clampUTF16(charIdx, in: storage.string as NSString, snapBackward: !clamped)
  }

  func edgeRects(for range: NSRange) -> (start: CGRect, end: CGRect, bounds: CGRect)? {
    ensureLayout()
    guard range.length > 0, storage.length > 0 else { return nil }
    let from = max(0, min(range.location, storage.length - 1))
    let to = max(from + 1, min(NSMaxRange(range), storage.length))
    let glyphRange = manager.glyphRange(forCharacterRange: NSRange(location: from, length: to - from), actualCharacterRange: nil)
    guard glyphRange.length > 0 else { return nil }
    var union = CGRect.null
    var firstRect: CGRect?
    var lastRect: CGRect?
    manager.enumerateEnclosingRects(
      forGlyphRange: glyphRange,
      withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0),
      in: container
    ) { rect, _ in
      if firstRect == nil { firstRect = rect }
      lastRect = rect
      union = union.union(rect)
    }
    guard let start = firstRect, let end = lastRect, !union.isNull else { return nil }
    return (start, end, union)
  }

  func reference(at point: CGPoint) -> NativeReference? {
    guard let fragment, !fragment.links.isEmpty, let idx = characterIndex(at: point) else { return nil }
    return fragment.links.first { $0.start <= idx && idx < $0.end }
  }

  func highlight(at point: CGPoint) -> NativeHighlight? {
    guard let fragment, !fragment.highlights.isEmpty, let idx = characterIndex(at: point) else { return nil }
    return fragment.highlights.first { $0.start <= idx && idx < $0.end }
  }
}

// MARK: - Selection Handle Overlay

private final class SelectionHandleView: UIView {
  let isStart: Bool
  private let accent: UIColor
  init(isStart: Bool, accent: UIColor) {
    self.isStart = isStart
    self.accent = accent
    super.init(frame: CGRect(x: 0, y: 0, width: 28, height: 42))
    isOpaque = false
    backgroundColor = .clear
    isUserInteractionEnabled = false
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) unavailable") }
  override func draw(_ rect: CGRect) {
    accent.setFill()
    let barWidth: CGFloat = 2.2
    let dotRadius: CGFloat = 5.5
    let centerX = bounds.midX
    let barTop: CGFloat = isStart ? dotRadius * 2 : 2
    let barHeight = max(10, bounds.height - dotRadius * 2 - 2)
    UIBezierPath(roundedRect: CGRect(x: centerX - barWidth / 2, y: barTop, width: barWidth, height: barHeight), cornerRadius: 1).fill()
    let dotY: CGFloat = isStart ? 0 : bounds.height - dotRadius * 2
    UIBezierPath(ovalIn: CGRect(x: centerX - dotRadius, y: dotY, width: dotRadius * 2, height: dotRadius * 2)).fill()
  }
}

// MARK: - Image Control

private final class ReadingImageControl: UIControl {
  private static let cache: NSCache<NSString, UIImage> = {
    let cache = NSCache<NSString, UIImage>()
    cache.totalCostLimit = 32 * 1024 * 1024
    return cache
  }()
  private static let queue: OperationQueue = {
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 2
    queue.qualityOfService = .userInitiated
    return queue
  }()
  private let imageView = UIImageView()
  private let spinner = UIActivityIndicatorView(style: .medium)
  private let failure = UILabel()

  init(_ image: NativeImage, pixels: Int, failed: @escaping () -> Void) {
    super.init(frame: .zero)
    backgroundColor = .white
    isAccessibilityElement = true
    accessibilityLabel = image.label
    accessibilityHint = image.hint
    accessibilityTraits = [.image, .button]
    imageView.contentMode = .scaleAspectFit
    addSubview(imageView)
    spinner.color = .darkGray
    spinner.startAnimating()
    addSubview(spinner)
    failure.numberOfLines = 0
    failure.textAlignment = .center
    failure.textColor = .darkGray
    failure.font = .systemFont(ofSize: 14)
    failure.text = image.errorLabel
    failure.isHidden = true
    addSubview(failure)
    let size = max(1, min(8192, pixels))
    let key = "\(image.uri):\(size)" as NSString
    if let cached = Self.cache.object(forKey: key) {
      imageView.image = cached
      spinner.stopAnimating()
      return
    }
    Self.queue.addOperation { [weak self] in
      var decoded: UIImage?
      let directory = FileManager.default
        .urls(for: .cachesDirectory, in: .userDomainMask)
        .first?
        .appendingPathComponent("bypage-book-images", isDirectory: true)
        .standardizedFileURL.path
      if let url = URL(string: image.uri), url.isFileURL, let directory,
        url.standardizedFileURL.path.hasPrefix(directory + "/"),
        let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
        let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
        let width = properties[kCGImagePropertyPixelWidth] as? NSNumber,
        let height = properties[kCGImagePropertyPixelHeight] as? NSNumber,
        width.intValue > 0, height.intValue > 0,
        width.intValue <= 8192, height.intValue <= 8192,
        width.intValue * height.intValue <= 16_000_000,
        let bitmap = CGImageSourceCreateThumbnailAtIndex(
          source,
          0,
          [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: size,
            kCGImageSourceShouldCacheImmediately: true,
          ] as CFDictionary
        )
      {
        let result = UIImage(cgImage: bitmap)
        decoded = result
        Self.cache.setObject(result, forKey: key, cost: bitmap.bytesPerRow * bitmap.height)
      }
      let result = decoded
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.imageView.image = result
        self.spinner.stopAnimating()
        self.failure.isHidden = result != nil
        if result == nil {
          self.accessibilityLabel = image.label + ". " + image.errorLabel
          failed()
        }
      }
    }
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) unavailable") }
  override func layoutSubviews() {
    super.layoutSubviews()
    imageView.frame = bounds
    spinner.center = CGPoint(x: bounds.midX, y: bounds.midY)
    failure.frame = bounds.insetBy(dx: 12, dy: 8)
  }
  override func accessibilityActivate() -> Bool {
    sendActions(for: .touchUpInside)
    return true
  }
}

// MARK: - Single Page Controller

private final class ReadingPageController: UIViewController, UIGestureRecognizerDelegate {
  let chapterIndex: Int
  let pageIndex: Int
  var page: PaginatedPage
  var onOpenImage: ((String) -> Void)?
  var onImageError: ((String) -> Void)?
  var onOpenReference: ((RenderedFragment, NativeReference) -> Void)?
  var onOpenHighlight: ((RenderedFragment, NativeHighlight, CGRect) -> Void)?
  var onSelectionUpdated: ((ActiveSelection?, CGRect?, Bool) -> Void)?

  private var contentViews: [UIView] = []
  private var textViews: [Int: ReadingTextView] = [:]
  private var selection: ActiveSelection?
  private var startHandle: SelectionHandleView?
  private var endHandle: SelectionHandleView?
  private var draggingHandle: String? // "start" | "end"
  private let haptic = UIImpactFeedbackGenerator(style: .light)

  init(page: PaginatedPage) {
    self.chapterIndex = page.chapterIndex
    self.pageIndex = page.pageIndex
    self.page = page
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) unavailable") }

  override func viewDidLoad() {
    super.viewDidLoad()
    let longPress = UILongPressGestureRecognizer(target: self, action: #selector(handleLongPress(_:)))
    longPress.minimumPressDuration = 0.32
    view.addGestureRecognizer(longPress)

    let pan = UIPanGestureRecognizer(target: self, action: #selector(handleDragHandle(_:)))
    pan.delegate = self
    view.addGestureRecognizer(pan)
    render()
  }

  var hasSelection: Bool { selection != nil }

  func update(_ next: PaginatedPage) {
    self.page = next
    clearSelection(notify: false)
    if isViewLoaded { render() }
  }

  func clearSelection(notify: Bool = true) {
    guard let prev = selection else { return }
    textViews[prev.fragmentIndex]?.setSelection(nil)
    selection = nil
    draggingHandle = nil
    startHandle?.removeFromSuperview()
    endHandle?.removeFromSuperview()
    startHandle = nil
    endHandle = nil
    if notify { onSelectionUpdated?(nil, nil, false) }
  }

  private func render() {
    contentViews.forEach { $0.removeFromSuperview() }
    contentViews = []
    textViews = [:]
    startHandle?.removeFromSuperview()
    endHandle?.removeFromSuperview()
    startHandle = nil
    endHandle = nil
    view.backgroundColor = page.background

    for (index, fragment) in page.fragments.enumerated() {
      if let image = fragment.image {
        let pixels = Int(ceil(max(fragment.imageWidth, fragment.height) * (view.window?.screen.scale ?? 3)))
        let control = ReadingImageControl(image, pixels: pixels) { [weak self] in
          self?.onImageError?(image.placementId)
        }
        control.addAction(
          UIAction { [weak self] _ in self?.onOpenImage?(image.placementId) },
          for: .touchUpInside
        )
        contentViews.append(control)
        view.addSubview(control)
        continue
      }

      let tv = ReadingTextView(frame: .zero)
      tv.configure(fragment, accent: page.accentColor, muted: page.mutedColor, selection: nil)
      if fragment.paragraphId != nil && !fragment.placeholder {
        tv.accessibilityCustomActions = [
          UIAccessibilityCustomAction(name: "Select passage / 选文", actionHandler: { [weak self] _ in
            self?.selectWholeFragment(index)
            return true
          }),
        ]
      }
      textViews[index] = tv
      contentViews.append(tv)
      view.addSubview(tv)
    }
    view.setNeedsLayout()
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    var top: CGFloat = 14
    let width = max(1, view.bounds.width - page.horizontal * 2)
    for (content, fragment) in zip(contentViews, page.fragments) {
      if fragment.image != nil {
        let imgW = min(width, max(1, fragment.imageWidth))
        content.frame = CGRect(x: page.horizontal + (width - imgW) / 2, y: top, width: imgW, height: fragment.height)
      } else {
        content.frame = CGRect(x: page.horizontal, y: top, width: width, height: fragment.height)
      }
      top += fragment.height + fragment.gap
    }
    if selection != nil { positionHandles() }
  }

  func hitReference(at point: CGPoint) -> (RenderedFragment, NativeReference)? {
    for (index, tv) in textViews {
      guard page.fragments.indices.contains(index) else { continue }
      let local = tv.convert(point, from: view)
      if let ref = tv.reference(at: local) { return (page.fragments[index], ref) }
    }
    return nil
  }

  func hitHighlight(at point: CGPoint) -> (RenderedFragment, NativeHighlight, CGRect)? {
    for (index, tv) in textViews {
      guard page.fragments.indices.contains(index) else { continue }
      let local = tv.convert(point, from: view)
      if let mark = tv.highlight(at: local) {
        let rects = tv.edgeRects(for: NSRange(location: mark.start, length: max(1, mark.end - mark.start)))
        let boundsInPage = rects.map { tv.convert($0.bounds, to: view) } ?? tv.frame
        return (page.fragments[index], mark, boundsInPage)
      }
    }
    return nil
  }

  private func selectWholeFragment(_ index: Int) {
    guard page.fragments.indices.contains(index) else { return }
    let fragment = page.fragments[index]
    guard let pid = fragment.paragraphId, !fragment.placeholder else { return }
    let len = (fragment.text as NSString).length
    guard len > 0 else { return }
    applySelection(
      ActiveSelection(
        fragmentIndex: index,
        paragraphId: pid,
        source: fragment.source,
        fragmentStart: fragment.start,
        localStart: 0,
        localEnd: len
      ),
      isDragging: false
    )
  }

  @objc private func handleLongPress(_ gesture: UILongPressGestureRecognizer) {
    guard gesture.state == .began else { return }
    let point = gesture.location(in: view)
    for (index, tv) in textViews {
      guard page.fragments.indices.contains(index) else { continue }
      let fragment = page.fragments[index]
      guard let pid = fragment.paragraphId, !fragment.placeholder else { continue }
      let local = tv.convert(point, from: view)
      if let charIdx = tv.characterIndex(at: local) {
        let range = wordRange(around: charIdx, in: fragment.text)
        guard range.length > 0 else { return }
        haptic.impactOccurred()
        applySelection(
          ActiveSelection(
            fragmentIndex: index,
            paragraphId: pid,
            source: fragment.source,
            fragmentStart: fragment.start,
            localStart: range.location,
            localEnd: NSMaxRange(range)
          ),
          isDragging: false
        )
        return
      }
    }
  }

  private func applySelection(_ next: ActiveSelection, isDragging: Bool) {
    if let old = selection, old.fragmentIndex != next.fragmentIndex {
      textViews[old.fragmentIndex]?.setSelection(nil)
    }
    selection = next
    guard let tv = textViews[next.fragmentIndex] else { return }
    let localRange = NSRange(location: next.localStart, length: max(1, next.localEnd - next.localStart))
    tv.setSelection(localRange)
    let pageRect = positionHandles()
    onSelectionUpdated?(next, pageRect, isDragging)
  }

  @discardableResult
  private func positionHandles() -> CGRect? {
    guard let sel = selection, let tv = textViews[sel.fragmentIndex],
      let rects = tv.edgeRects(for: NSRange(location: sel.localStart, length: max(1, sel.localEnd - sel.localStart)))
    else { return nil }
    let startInView = tv.convert(rects.start, to: view)
    let endInView = tv.convert(rects.end, to: view)
    let boundsInView = tv.convert(rects.bounds, to: view)

    if startHandle == nil {
      let sh = SelectionHandleView(isStart: true, accent: page.accentColor)
      view.addSubview(sh)
      startHandle = sh
    }
    if endHandle == nil {
      let eh = SelectionHandleView(isStart: false, accent: page.accentColor)
      view.addSubview(eh)
      endHandle = eh
    }
    let handleHStart = max(28, startInView.height + 12)
    startHandle?.frame = CGRect(
      x: startInView.minX - 14,
      y: startInView.minY - 12,
      width: 28,
      height: handleHStart
    )
    let handleHEnd = max(28, endInView.height + 12)
    endHandle?.frame = CGRect(
      x: endInView.maxX - 14,
      y: endInView.minY,
      width: 28,
      height: handleHEnd
    )
    return boundsInView
  }

  func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    guard selection != nil, let sh = startHandle, let eh = endHandle else { return false }
    let point = gestureRecognizer.location(in: view)
    let startZone = sh.frame.insetBy(dx: -16, dy: -16)
    let endZone = eh.frame.insetBy(dx: -16, dy: -16)
    if startZone.contains(point) {
      draggingHandle = "start"
      return true
    }
    if endZone.contains(point) {
      draggingHandle = "end"
      return true
    }
    return false
  }

  @objc private func handleDragHandle(_ gesture: UIPanGestureRecognizer) {
    guard var sel = selection, let tv = textViews[sel.fragmentIndex],
      let fragment = tv.fragment
    else { return }
    let len = (fragment.text as NSString).length
    let local = tv.convert(gesture.location(in: view), from: view)
    if let charIdx = tv.characterIndex(at: local, clamped: true) {
      if draggingHandle == "start" {
        if charIdx < sel.localEnd {
          sel.localStart = charIdx
        } else if charIdx > sel.localEnd {
          sel.localStart = sel.localEnd
          sel.localEnd = min(len, charIdx)
          draggingHandle = "end"
        }
      } else if draggingHandle == "end" {
        if charIdx > sel.localStart {
          sel.localEnd = min(len, charIdx)
        } else if charIdx < sel.localStart {
          sel.localEnd = sel.localStart
          sel.localStart = max(0, charIdx)
          draggingHandle = "start"
        }
      }
      let dragging = gesture.state == .began || gesture.state == .changed
      applySelection(sel, isDragging: dragging)
    }
    if gesture.state == .ended || gesture.state == .cancelled || gesture.state == .failed {
      draggingHandle = nil
      if let finalSel = selection {
        applySelection(finalSel, isDragging: false)
      }
    }
  }
}

// MARK: - Main Native Reader View

final class ByPageReaderView: ExpoView, UIPageViewControllerDataSource, UIPageViewControllerDelegate, UIGestureRecognizerDelegate {
  let onPageChange = EventDispatcher()
  let onInteractionChange = EventDispatcher()
  let onCenterTap = EventDispatcher()
  let onSelect = EventDispatcher()
  let onHighlightPress = EventDispatcher()
  let onBoundary = EventDispatcher()
  let onImagePress = EventDispatcher()
  let onImageError = EventDispatcher()
  let onReferencePress = EventDispatcher()

  var chapterJSON = ""
  var anchorJSON = ""
  var effect = "curl"
  var clearSelectionNonce = 0

  private var decodedChapterJSON = ""
  private var decodedAnchorJSON = ""
  private var lastClearNonce = 0
  private var payload: NativeReaderPayload?
  private var lastCommandId = -1
  private var pendingCommand: NativeAnchorCommand?

  private var currentChapterIndex = 0
  private var currentPageIndex = 0
  private var currentPages: [PaginatedPage] = []
  private var previousPages: [PaginatedPage] = []
  private var nextPages: [PaginatedPage] = []
  private var lastLayoutSize = CGSize.zero

  private var controller: UIPageViewController?
  private var activeEffect = ""
  private var turning = false
  private var pendingReload = false

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      detach()
    } else {
      update()
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    controller?.view.frame = bounds
    if bounds.width > 10, bounds.height > 10,
      abs(bounds.width - lastLayoutSize.width) > 0.5 || abs(bounds.height - lastLayoutSize.height) > 0.5
    {
      lastLayoutSize = bounds.size
      if payload != nil {
        if controller == nil {
          installPageController()
        }
        let cmd = pendingCommand
        pendingCommand = nil
        rebuildPages(command: cmd)
      }
    }
  }

  private func detach() {
    controller?.willMove(toParent: nil)
    controller?.view.removeFromSuperview()
    controller?.removeFromParent()
    controller = nil
    turning = false
  }

  private func parentController() -> UIViewController? {
    var responder: UIResponder? = self
    while let next = responder?.next {
      if let parent = next as? UIViewController { return parent }
      responder = next
    }
    return nil
  }

  func update() {
    if clearSelectionNonce != lastClearNonce {
      lastClearNonce = clearSelectionNonce
      clearSelection()
    }

    var chapterChanged = false
    if decodedChapterJSON != chapterJSON, let data = chapterJSON.data(using: .utf8),
      let decoded = try? JSONDecoder().decode(NativeReaderPayload.self, from: data)
    {
      decodedChapterJSON = chapterJSON
      payload = decoded
      chapterChanged = true
    }

    if decodedAnchorJSON != anchorJSON, let data = anchorJSON.data(using: .utf8),
      let decoded = try? JSONDecoder().decode(NativeAnchorCommand.self, from: data)
    {
      decodedAnchorJSON = anchorJSON
      if decoded.commandId != lastCommandId {
        lastCommandId = decoded.commandId
        pendingCommand = decoded
      }
    }

    guard window != nil, payload != nil, bounds.width > 10, bounds.height > 10 else { return }
    lastLayoutSize = bounds.size

    if controller == nil || activeEffect != effect {
      installPageController()
      let cmd = pendingCommand
      pendingCommand = nil
      rebuildPages(command: cmd)
      return
    }

    if turning && pendingCommand == nil {
      if chapterChanged { pendingReload = true }
      return
    }

    if chapterChanged || pendingCommand != nil {
      let cmd = pendingCommand
      pendingCommand = nil
      rebuildPages(command: cmd)
    }
  }

  func clearSelection() {
    (controller?.viewControllers?.first as? ReadingPageController)?.clearSelection(notify: false)
    setPageGesturesEnabled(true)
  }

  private func installPageController() {
    detach()
    guard let parent = parentController() else { return }
    let transition: UIPageViewController.TransitionStyle = effect == "curl" ? .pageCurl : .scroll
    let options: [UIPageViewController.OptionsKey: Any]? =
      effect == "curl" ? [.spineLocation: UIPageViewController.SpineLocation.min.rawValue] : nil
    let pvc = UIPageViewController(transitionStyle: transition, navigationOrientation: .horizontal, options: options)
    pvc.dataSource = self
    pvc.delegate = self
    pvc.isDoubleSided = false
    parent.addChild(pvc)
    addSubview(pvc.view)
    pvc.view.frame = bounds
    pvc.didMove(toParent: parent)
    controller = pvc
    activeEffect = effect

    // Disable UIKit's built-in edge tap so our unified tap handler owns page turns, links and highlights.
    pvc.gestureRecognizers.compactMap { $0 as? UITapGestureRecognizer }.forEach { $0.isEnabled = false }
    let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
    tap.cancelsTouchesInView = false
    tap.delegate = self
    pvc.view.addGestureRecognizer(tap)

    if effect == "none" {
      pvc.gestureRecognizers.forEach { $0.isEnabled = false }
      pvc.view.subviews.compactMap { $0 as? UIScrollView }.forEach { $0.isScrollEnabled = false }
      for dir: UISwipeGestureRecognizer.Direction in [.left, .right] {
        let swipe = UISwipeGestureRecognizer(target: self, action: #selector(handleSwipe(_:)))
        swipe.direction = dir
        pvc.view.addGestureRecognizer(swipe)
      }
    }
  }

  private func setPageGesturesEnabled(_ enabled: Bool) {
    guard let pvc = controller else { return }
    if effect == "none" { return }
    for g in pvc.gestureRecognizers where !(g is UITapGestureRecognizer) {
      g.isEnabled = enabled
    }
    for sv in pvc.view.subviews.compactMap({ $0 as? UIScrollView }) {
      sv.isScrollEnabled = enabled
    }
  }

  private func currentVisibleAnchor() -> (paragraphId: String, source: String, offset: Int)? {
    guard currentPages.indices.contains(currentPageIndex) else { return nil }
    let fragments = currentPages[currentPageIndex].fragments
    let target = fragments.first { $0.paragraphId != nil && $0.image == nil && !$0.placeholder }
      ?? fragments.first { $0.paragraphId != nil }
    guard let f = target, let pid = f.paragraphId else { return nil }
    return (pid, f.source, f.start)
  }

  private func locatePage(
    in pages: [PaginatedPage],
    paragraphId: String,
    source: String,
    offset: Int,
    startAtEnd: Bool
  ) -> Int {
    guard !pages.isEmpty else { return 0 }
    if startAtEnd { return pages.count - 1 }
    for (idx, page) in pages.enumerated() {
      for f in page.fragments {
        if f.image == nil, !f.placeholder, f.paragraphId == paragraphId, f.source == source,
          f.start <= offset && offset < max(f.start + 1, f.end)
        {
          return idx
        }
      }
    }
    if let idx = pages.firstIndex(where: { $0.fragments.contains { $0.image == nil && $0.paragraphId == paragraphId } }) {
      return idx
    }
    return 0
  }

  private func rebuildPages(command: NativeAnchorCommand?) {
    guard let payload, let controller else { return }
    let preserved = command == nil && currentChapterIndex == payload.current.chapterIndex ? currentVisibleAnchor() : nil

    currentChapterIndex = payload.current.chapterIndex
    currentPages = NativeChapterPaginator.paginate(chapter: payload.current, style: payload.style, viewport: bounds.size)
    previousPages = payload.previous.map {
      NativeChapterPaginator.paginate(chapter: $0, style: payload.style, viewport: bounds.size)
    } ?? []
    nextPages = payload.next.map {
      NativeChapterPaginator.paginate(chapter: $0, style: payload.style, viewport: bounds.size)
    } ?? []

    let targetIndex: Int
    if let cmd = command {
      targetIndex = locatePage(
        in: currentPages,
        paragraphId: cmd.paragraphId,
        source: cmd.textSource,
        offset: cmd.textOffset,
        startAtEnd: cmd.startAtEnd
      )
    } else if let anchor = preserved {
      targetIndex = locatePage(
        in: currentPages,
        paragraphId: anchor.paragraphId,
        source: anchor.source,
        offset: anchor.offset,
        startAtEnd: false
      )
    } else {
      targetIndex = min(max(0, currentPageIndex), max(0, currentPages.count - 1))
    }

    currentPageIndex = targetIndex
    let page = currentPages[currentPageIndex]
    if let shown = controller.viewControllers?.first as? ReadingPageController,
      shown.chapterIndex == currentChapterIndex && shown.pageIndex == currentPageIndex && command == nil
    {
      shown.update(page)
    } else {
      controller.setViewControllers([makeController(page)], direction: .forward, animated: false)
    }
    emitPageChange(for: page, userTurn: false)
  }

  private func makeController(_ page: PaginatedPage) -> ReadingPageController {
    let vc = ReadingPageController(page: page)
    vc.onOpenImage = { [weak self] placementId in self?.onImagePress(["placementId": placementId]) }
    vc.onImageError = { [weak self] placementId in self?.onImageError(["placementId": placementId]) }
    vc.onOpenReference = { [weak self] fragment, ref in
      guard let pid = fragment.paragraphId else { return }
      self?.onReferencePress(["id": ref.id, "paragraph": pid, "start": fragment.start + ref.start])
    }
    vc.onOpenHighlight = { [weak self] fragment, mark, rect in
      guard let self, let pid = fragment.paragraphId else { return }
      self.onHighlightPress([
        "noteId": mark.id,
        "paragraph": pid,
        "source": mark.source,
        "start": fragment.start + mark.start,
        "end": fragment.start + mark.end,
        "rect": ["x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height],
      ])
    }
    vc.onSelectionUpdated = { [weak self] selection, rect, isDragging in
      guard let self else { return }
      self.setPageGesturesEnabled(selection == nil)
      if isDragging { return }
      if let sel = selection, let rect {
        self.onSelect([
          "active": true,
          "paragraph": sel.paragraphId,
          "source": sel.source,
          "start": sel.fragmentStart + sel.localStart,
          "end": sel.fragmentStart + sel.localEnd,
          "rect": ["x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height],
        ])
      } else {
        self.onSelect(["active": false])
      }
    }
    return vc
  }

  private func emitPageChange(for page: PaginatedPage, userTurn: Bool) {
    let firstText = page.fragments.first { $0.paragraphId != nil && $0.image == nil && !$0.placeholder }
      ?? page.fragments.first { $0.paragraphId != nil }
    var visibleIds: [String] = []
    var seen = Set<String>()
    var refs: [[String: Any]] = []
    var seenRefs = Set<String>()

    for f in page.fragments {
      if let pid = f.paragraphId {
        if !seen.contains(pid) {
          seen.insert(pid)
          visibleIds.append(pid)
        }
        if f.source == "original" && !f.placeholder {
          for link in f.links {
            let key = "\(link.id):\(pid)"
            if !seenRefs.contains(key) {
              seenRefs.insert(key)
              refs.append([
                "id": link.id,
                "label": link.label,
                "paragraph": pid,
                "start": f.start + link.start,
              ])
            }
          }
        }
      }
    }

    onPageChange([
      "chapterIndex": page.chapterIndex,
      "page": page.pageIndex + 1,
      "totalPages": page.totalPages,
      "paragraph": firstText?.paragraphId ?? "",
      "textOffset": firstText?.start ?? 0,
      "textSource": firstText?.source ?? "original",
      "visibleParagraphs": visibleIds,
      "references": refs,
      "userTurn": userTurn,
    ])
  }

  private var isRTL: Bool { payload?.style.rtl == true }

  private func pageFor(chapterIndex: Int, pageIndex: Int) -> PaginatedPage? {
    if chapterIndex == currentChapterIndex, currentPages.indices.contains(pageIndex) {
      return currentPages[pageIndex]
    }
    if chapterIndex == currentChapterIndex - 1, previousPages.indices.contains(pageIndex) {
      return previousPages[pageIndex]
    }
    if chapterIndex == currentChapterIndex + 1, nextPages.indices.contains(pageIndex) {
      return nextPages[pageIndex]
    }
    return nil
  }

  private func neighbor(from vc: ReadingPageController, delta: Int) -> ReadingPageController? {
    let nextIdx = vc.pageIndex + delta
    if vc.chapterIndex == currentChapterIndex {
      if currentPages.indices.contains(nextIdx) {
        return makeController(currentPages[nextIdx])
      }
      if delta > 0, let firstNext = nextPages.first {
        return makeController(firstNext)
      }
      if delta < 0, let lastPrev = previousPages.last {
        return makeController(lastPrev)
      }
    } else if vc.chapterIndex == currentChapterIndex + 1 {
      if nextPages.indices.contains(nextIdx) {
        return makeController(nextPages[nextIdx])
      }
      if delta < 0, let lastCurr = currentPages.last {
        return makeController(lastCurr)
      }
    } else if vc.chapterIndex == currentChapterIndex - 1 {
      if previousPages.indices.contains(nextIdx) {
        return makeController(previousPages[nextIdx])
      }
      if delta > 0, let firstCurr = currentPages.first {
        return makeController(firstCurr)
      }
    }
    return nil
  }

  private func adoptVisibleController(_ shown: ReadingPageController, userTurn: Bool) {
    if shown.chapterIndex == currentChapterIndex + 1 && !nextPages.isEmpty {
      previousPages = currentPages
      currentPages = nextPages
      nextPages = []
      currentChapterIndex = shown.chapterIndex
      currentPageIndex = shown.pageIndex
    } else if shown.chapterIndex == currentChapterIndex - 1 && !previousPages.isEmpty {
      nextPages = currentPages
      currentPages = previousPages
      previousPages = []
      currentChapterIndex = shown.chapterIndex
      currentPageIndex = shown.pageIndex
    } else {
      currentChapterIndex = shown.chapterIndex
      currentPageIndex = shown.pageIndex
    }
    emitPageChange(for: shown.page, userTurn: userTurn)
  }

  private func advance(_ delta: Int) {
    guard !turning, let controller,
      let shown = controller.viewControllers?.first as? ReadingPageController
    else { return }
    guard let target = neighbor(from: shown, delta: delta) else {
      onBoundary(["direction": delta])
      return
    }
    let direction: UIPageViewController.NavigationDirection =
      (delta > 0) != isRTL ? .forward : .reverse
    turning = true
    onInteractionChange(["active": true])
    let animated = effect != "none" && !UIAccessibility.isReduceMotionEnabled
    controller.setViewControllers([target], direction: direction, animated: animated) { [weak self] _ in
      guard let self else { return }
      self.turning = false
      self.onInteractionChange(["active": false])
      self.adoptVisibleController(target, userTurn: true)
      if self.pendingReload {
        self.pendingReload = false
        self.rebuildPages(command: nil)
      }
    }
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    var touched = touch.view
    while let view = touched, view !== self {
      if view is UIControl { return false }
      touched = view.superview
    }
    return true
  }

  @objc private func handleTap(_ gesture: UITapGestureRecognizer) {
    guard !turning, let shown = controller?.viewControllers?.first as? ReadingPageController else { return }
    if shown.hasSelection {
      shown.clearSelection(notify: true)
      return
    }
    let pt = gesture.location(in: shown.view)
    if let (fragment, ref) = shown.hitReference(at: pt), let pid = fragment.paragraphId {
      onReferencePress(["id": ref.id, "paragraph": pid, "start": fragment.start + ref.start])
      return
    }
    if let (fragment, mark, rect) = shown.hitHighlight(at: pt), let pid = fragment.paragraphId {
      onHighlightPress([
        "noteId": mark.id,
        "paragraph": pid,
        "source": mark.source,
        "start": fragment.start + mark.start,
        "end": fragment.start + mark.end,
        "rect": ["x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height],
      ])
      return
    }
    let x = gesture.location(in: self).x
    if x < bounds.width * 0.22 {
      advance(isRTL ? 1 : -1)
    } else if x > bounds.width * 0.78 {
      advance(isRTL ? -1 : 1)
    } else {
      onCenterTap([:])
    }
  }

  @objc private func handleSwipe(_ gesture: UISwipeGestureRecognizer) {
    if (controller?.viewControllers?.first as? ReadingPageController)?.hasSelection == true { return }
    advance((gesture.direction == .left ? 1 : -1) * (isRTL ? -1 : 1))
  }

  // MARK: - UIPageViewControllerDataSource & Delegate

  func pageViewController(_ pageViewController: UIPageViewController, viewControllerBefore viewController: UIViewController) -> UIViewController? {
    guard effect != "none", let vc = viewController as? ReadingPageController else { return nil }
    return neighbor(from: vc, delta: isRTL ? 1 : -1)
  }

  func pageViewController(_ pageViewController: UIPageViewController, viewControllerAfter viewController: UIViewController) -> UIViewController? {
    guard effect != "none", let vc = viewController as? ReadingPageController else { return nil }
    return neighbor(from: vc, delta: isRTL ? -1 : 1)
  }

  func pageViewController(_ pageViewController: UIPageViewController, willTransitionTo pendingViewControllers: [UIViewController]) {
    turning = true
    onInteractionChange(["active": true])
  }

  func pageViewController(
    _ pageViewController: UIPageViewController,
    didFinishAnimating finished: Bool,
    previousViewControllers: [UIViewController],
    transitionCompleted completed: Bool
  ) {
    turning = false
    onInteractionChange(["active": false])
    if completed, let shown = pageViewController.viewControllers?.first as? ReadingPageController {
      adoptVisibleController(shown, userTurn: true)
    }
    if pendingReload {
      pendingReload = false
      rebuildPages(command: nil)
    }
  }
}

// MARK: - Native Progress Slider

private struct ProgressSliderContent: Decodable {
  let id: String
  let commandId: String
  let value: Int
  let maximum: Int
  let label: String
  let valueLabel: String
  let hint: String
  let accent: String
  let track: String
  let enabled: Bool
}

private final class ParagraphProgressSlider: UISlider {
  override func accessibilityIncrement() { step(1) }
  override func accessibilityDecrement() { step(-1) }
  private func step(_ delta: Float) {
    guard isEnabled else { return }
    setValue(max(minimumValue, min(maximumValue, value.rounded() + delta)), animated: false)
    sendActions(for: .valueChanged)
  }
}

final class ByPageProgressSliderView: ExpoView {
  let onValueChange = EventDispatcher()
  var contentJSON = ""
  private let slider = ParagraphProgressSlider()
  private var content: ProgressSliderContent?
  private var decodedJSON = ""
  private var sequence = 0
  private var lastPublished = -1

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    slider.isContinuous = true
    slider.addTarget(self, action: #selector(valueChanged), for: .valueChanged)
    addSubview(slider)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    slider.frame = bounds.insetBy(dx: min(2, bounds.width / 2), dy: 0)
  }

  func update() {
    guard contentJSON != decodedJSON else { return }
    decodedJSON = contentJSON
    guard let data = contentJSON.data(using: .utf8), data.count <= 16384,
      let value = try? JSONDecoder().decode(ProgressSliderContent.self, from: data),
      !value.id.isEmpty, value.id.utf8.count <= 128,
      !value.commandId.isEmpty, value.commandId.utf8.count <= 128,
      value.maximum >= 0, value.maximum <= 16_777_215,
      value.value >= 0, value.value <= value.maximum,
      value.label.utf8.count <= 1000, value.valueLabel.utf8.count <= 4000,
      value.hint.utf8.count <= 4000
    else {
      content = nil
      slider.isEnabled = false
      return
    }
    let changedSource = content?.id != value.id || content?.maximum != value.maximum
    let changedCommand = changedSource || content?.commandId != value.commandId
    content = value
    slider.minimumValue = 0
    slider.maximumValue = Float(max(1, value.maximum))
    slider.isEnabled = value.enabled && value.maximum > 0
    slider.minimumTrackTintColor = parseColor(value.accent)
    slider.maximumTrackTintColor = parseColor(value.track)
    slider.accessibilityLabel = value.label
    slider.accessibilityHint = value.hint
    if changedSource { sequence = 0 }
    if changedCommand {
      slider.setValue(Float(value.value), animated: false)
      lastPublished = value.value
    }
    if Int(slider.value.rounded()) == value.value { slider.accessibilityValue = value.valueLabel }
  }

  func getValue() -> [String: Any]? {
    guard window != nil, let content else { return nil }
    return [
      "id": content.id,
      "commandId": content.commandId,
      "sequence": sequence,
      "value": max(0, min(content.maximum, Int(slider.value.rounded()))),
    ]
  }

  @objc private func valueChanged() {
    guard let content else { return }
    let value = max(0, min(content.maximum, Int(slider.value.rounded())))
    guard value != lastPublished else { return }
    lastPublished = value
    sequence += 1
    slider.accessibilityValue = "\(value + 1) / \(content.maximum + 1)"
    if let snapshot = getValue() { onValueChange(snapshot) }
  }
}

// MARK: - Module Definition

public final class ByPageReaderModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ByPageReader")
    Constants([
      "layoutVersion": 2,
      "inlineSelectionVersion": 1,
      "mediaVersion": 1,
      "referencesVersion": 1,
      "progressSliderVersion": 1,
    ])
    View(ByPageReaderView.self) {
      Events(
        "onPageChange",
        "onInteractionChange",
        "onCenterTap",
        "onSelect",
        "onHighlightPress",
        "onBoundary",
        "onImagePress",
        "onImageError",
        "onReferencePress"
      )
      Prop("chapterJSON") { (view: ByPageReaderView, value: String) in view.chapterJSON = value }
      Prop("anchorJSON") { (view: ByPageReaderView, value: String) in view.anchorJSON = value }
      Prop("effect") { (view: ByPageReaderView, value: String) in
        view.effect = ["curl", "slide", "none"].contains(value) ? value : "slide"
      }
      Prop("clearSelectionNonce") { (view: ByPageReaderView, value: Int) in
        view.clearSelectionNonce = value
      }
      OnViewDidUpdateProps { (view: ByPageReaderView) in view.update() }
    }
    View(ByPageProgressSliderView.self) {
      ViewName("ProgressSlider")
      Events("onValueChange")
      Prop("contentJSON") { (view: ByPageProgressSliderView, value: String) in view.contentJSON = value }
      OnViewDidUpdateProps { (view: ByPageProgressSliderView) in view.update() }
      AsyncFunction("getValue") { (view: ByPageProgressSliderView) -> [String: Any]? in view.getValue() }
    }
  }
}
