package com.velobase.bypage.pdf

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.ViewGroup
import com.tom_roush.pdfbox.pdmodel.PDDocument
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.util.concurrent.CancellationException
import java.util.concurrent.Executors

/** Rendering and searches use independent PDF documents. No parsing takes place on the UI thread. */
class ByPagePdfView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  private val onReady by EventDispatcher()
  private val onPageChange by EventDispatcher()
  private val onError by EventDispatcher()
  private val onSearch by EventDispatcher()
  var uri = ""
  var libraryScope = ""
  var password = ""
  var targetPage = 1
  var thumbnails = false
  var documentId = ""
  var navigationId = ""
  var searchId = ""
  var searchQuery = ""
  var searchIndex = -1

  private val main = Handler(Looper.getMainLooper())
  private val store = PdfStore(context)
  private val surface = PdfSurface(context, ::navigate, { index -> pageChanged(index, null) }, ::render)
  private var loadedId = ""
  private var loadedPath = ""
  private var loadedScope = ""
  private var loadedPassword = ""
  @Volatile private var generation = 0
  @Volatile private var searchTicket = 0
  private var currentSearch = ""
  private var currentQuery = ""
  private var completedId = ""
  private var hits: List<Hit> = emptyList()
  private var total = 0
  private var ready = false
  private var lastNavigation: String? = null
  private var lastRequested = 0
  private var destroyed = false
  private val drawing = Executors.newSingleThreadExecutor()
  private val searching = Executors.newSingleThreadExecutor()
  // Only the drawing executor touches these two fields.
  private var document: PDDocument? = null
  private var renderer: PdfRaster? = null

  init {
    addView(surface, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    update()
  }

  override fun onDetachedFromWindow() {
    reset()
    super.onDetachedFromWindow()
  }

  fun destroy() {
    if (destroyed) return
    reset()
    destroyed = true
    password = ""
    drawing.shutdown()
    searching.shutdown()
  }

  private fun reset() {
    if (destroyed) return
    generation++
    searchTicket++
    currentSearch = ""
    currentQuery = ""
    completedId = ""
    hits = emptyList()
    loadedId = ""
    loadedScope = ""
    loadedPath = ""
    loadedPassword = ""
    ready = false
    total = 0
    lastNavigation = null
    lastRequested = 0
    surface.reset(emptyList())
    drawing.execute {
      try {
        try { renderer?.close() } finally { document?.close() }
      } catch (error: Exception) {
        Log.e(PDF_LOG, "Close PDF viewer", error)
      } finally {
        renderer = null
        document = null
      }
    }
  }

  private fun failure(code: String) {
    onError(mapOf("documentId" to documentId, "navigationId" to navigationId, "code" to code))
  }

  fun update() {
    if (!isAttachedToWindow || destroyed) return
    if (uri.isEmpty() || documentId.isEmpty()) {
      reset()
      return
    }
    if (uri != loadedPath || documentId != loadedId || libraryScope != loadedScope || password != loadedPassword) {
      reset()
      loadedPath = uri
      loadedId = documentId
      loadedScope = libraryScope
      loadedPassword = password
      val ticket = generation
      val path = loadedPath
      val scope = loadedScope
      val secret = loadedPassword
      val id = loadedId
      drawing.execute {
        if (generation != ticket) return@execute
        try {
          val file = store.viewFile(scope, path)
          val pdf = store.open(file, secret, extract = false)
          document = pdf
          val sizes = pdf.pages.map { it.dimensions() }
          checkPdf(sizes.size == pdf.numberOfPages, "PDF_INVALID")
          renderer = PdfRaster(pdf, file)
          main.post {
            if (ticket != generation) return@post
            total = sizes.size
            surface.reset(sizes)
            update()
          }
        } catch (error: Exception) {
          Log.e(PDF_LOG, "Open original documentId=$id", error)
          main.post {
            if (ticket == generation) failure((error as? PdfError)?.code ?: "PDF_INVALID")
          }
        }
      }
    }
    surface.showStrip(thumbnails)
    if (total > 0) {
      updateSearch()
      navigate()
    }
  }

  private fun render(key: PageRequest) {
    val ticket = generation
    val id = loadedId
    if (destroyed) return
    drawing.execute {
      if (generation != ticket || !surface.requested(key)) return@execute
      try {
        val pdf = document ?: return@execute
        val image = renderer?.render(key.index, key.width, if (key.thumbnail) 320 else 2400)
          ?: return@execute
        val links = try {
          if (key.thumbnail) emptyList() else pdf.links(key.index)
        } catch (error: Exception) {
          // A malformed annotation must not hide a successfully rendered book page.
          Log.e(PDF_LOG, "Read internal PDF links documentId=$id page=" + (key.index + 1), error)
          emptyList()
        }
        main.post {
          if (generation == ticket) surface.receive(key, PagePixels(image, links))
        }
      } catch (error: Exception) {
        Log.e(PDF_LOG, "Render documentId=$id page=" + (key.index + 1), error)
        main.post {
          if (generation == ticket && surface.requested(key)) failure("PDF_PAGE_FAILED")
        }
      }
    }
  }

  private fun pageChanged(index: Int, hit: Hit?) {
    if (total <= 0 || lastNavigation != navigationId) return
    val payload = mutableMapOf<String, Any>(
      "documentId" to documentId, "navigationId" to navigationId, "page" to index + 1,
      "searchId" to searchId, "searchIndex" to searchIndex
    )
    hit?.evidence?.let { payload["evidence"] = it }
    if (!ready) {
      ready = true
      onReady(payload + ("totalPages" to total))
    }
    onPageChange(payload)
  }

  private fun navigate() {
    if (total <= 0 || surface.width <= 0 || surface.height <= 0 || loadedId != documentId) return
    val page = targetPage.coerceIn(1, total)
    if (lastNavigation == navigationId && lastRequested == page) return
    val selected = if (searchIndex < 0) null else {
      if (searchId.isEmpty() || completedId != searchId) return
      val result = hits.getOrNull(searchIndex)
      if (result == null || result.page != page) {
        failure("PDF_SEARCH_RESULT_INVALID")
        return
      }
      result
    }
    lastNavigation = navigationId
    lastRequested = page
    surface.go(page - 1, selected)
    pageChanged(page - 1, selected)
  }

  private fun updateSearch() {
    if (searchId == currentSearch && currentQuery == searchQuery) return
    val ticket = ++searchTicket
    currentSearch = searchId
    currentQuery = searchQuery
    completedId = ""
    hits = emptyList()
    surface.clearHit()
    if (searchId.isEmpty()) return
    val token = loadedId
    val id = searchId
    val path = loadedPath
    val scope = loadedScope
    val secret = loadedPassword
    val query = currentQuery
    val count = total
    fun emit(status: String, scanned: Int, hasText: Boolean, found: List<Hit> = emptyList(),
             limited: Boolean = false) {
      main.post {
        if (searchTicket != ticket || currentSearch != id || loadedId != token) return@post
        if (status == "complete") {
          hits = found
          completedId = id
        }
        onSearch(mapOf(
          "documentId" to token, "searchId" to id, "status" to status,
          "scannedPages" to scanned, "totalPages" to count, "limited" to limited,
          "hasText" to hasText, "matches" to found.map { mapOf("page" to it.page) }
        ))
        if (status == "complete") navigate()
      }
    }
    if (query.isBlank()) {
      emit("complete", 0, false)
      return
    }
    searching.execute {
      if (searchTicket != ticket) return@execute
      try {
        checkPdf(query.length <= 640, "PDF_SEARCH_QUERY_LIMIT")
        val parts = query.trim().split(Regex("\\s+"))
        checkPdf(parts.joinToString(" ").length <= 160, "PDF_SEARCH_QUERY_LIMIT")
        val pattern = Regex(parts.joinToString("\\s+") { Regex.escape(it) }, RegexOption.IGNORE_CASE)
        var hasText = false
        var characters = 0
        val found = mutableListOf<Hit>()
        emit("searching", 0, false)
        store.open(store.viewFile(scope, path), secret, extract = true).use { pdf ->
          for (i in 0 until count) {
            if (ticket != searchTicket) return@execute
            val text = PdfText(i, true) { ticket != searchTicket }.read(pdf)
            characters += text.length
            checkPdf(characters <= MAX_TEXT, "PDF_SEARCH_TEXT_LIMIT")
            hasText = hasText || text.hasText
            if (text.find(pattern, found)) {
              emit("complete", i + 1, hasText, found, true)
              return@execute
            }
            if ((i + 1) % 16 == 0) emit("searching", i + 1, hasText)
          }
        }
        emit("complete", count, hasText, found)
      } catch (error: Exception) {
        if (error !is CancellationException) Log.e(PDF_LOG, "Search documentId=$token searchId=$id", error)
        if (ticket == searchTicket) emit("error", 0, false)
      }
    }
  }
}
