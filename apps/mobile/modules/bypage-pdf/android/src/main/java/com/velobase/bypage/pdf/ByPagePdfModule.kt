package com.velobase.bypage.pdf

import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

class ByPagePdfModule : Module() {
  private val originals = Executors.newSingleThreadExecutor()
  private val parser = Executors.newSingleThreadExecutor()
  private val store by lazy { PdfStore(appContext.reactContext ?: throw Exceptions.ReactContextLost()) }
  private val extraction = PdfExtraction { sendEvent("onProgress", it) }

  private fun work(
    promise: Promise, queue: ExecutorService = originals, block: () -> Any?
  ) {
    queue.execute {
      try {
        val result = block()
        promise.resolve(if (result == Unit) null else result)
      } catch (error: Exception) {
        Log.e(PDF_LOG, "PDF operation failed", error)
        val code = (error as? PdfError)?.code ?: "PDF_INVALID"
        promise.reject(code, code, error)
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("ByPagePdf")
    Events("onProgress")
    Constant("originalViewVersion") { 1 }
    Constant("thumbnailsVersion") { 1 }
    Constant("navigationVersion") { 1 }
    Constant("searchVersion") { 1 }
    Constant("searchEvidenceVersion") { 1 }
    Constant("scopedOriginalVersion") { 1 }
    Constant("resumableExtractionVersion") { 1 }

    AsyncFunction("inspect") { uri: String, password: String?, promise: Promise ->
      work(promise) { store.open(store.local(uri), password, extract = true).use(::metadata) }
    }
    AsyncFunction("retainOriginal") { id: String, uri: String, promise: Promise ->
      work(promise) { store.retain("device", id, uri) }
    }
    AsyncFunction("getOriginal") { id: String, promise: Promise ->
      work(promise) { store.get("device", id) }
    }
    AsyncFunction("removeOriginal") { id: String, promise: Promise ->
      work(promise) { store.remove("device", id) }
    }
    AsyncFunction("retainOriginalInScope") { scope: String, id: String, uri: String, promise: Promise ->
      work(promise) { store.retain(scope, id, uri) }
    }
    AsyncFunction("getOriginalInScope") { scope: String, id: String, promise: Promise ->
      work(promise) { store.get(scope, id) }
    }
    AsyncFunction("removeOriginalInScope") { scope: String, id: String, promise: Promise ->
      work(promise) { store.remove(scope, id) }
    }
    AsyncFunction("removeAccountOriginals") { scope: String, promise: Promise ->
      work(promise) { store.removeAccount(scope) }
    }

    AsyncFunction("extractResumable") { uri: String, password: String?, from: Int, to: Int,
                                        ocr: String?, session: String, job: String, promise: Promise ->
      work(promise, parser) { extraction.extract(store, Plan(session, uri, password, from, to, ocr), job) }
    }
    AsyncFunction("closeExtraction") { session: String, promise: Promise ->
      work(promise, parser) { extraction.close(session) }
    }
    Function("cancel") { job: String -> extraction.cancel(job) }

    View(ByPagePdfView::class) {
      Events("onReady", "onPageChange", "onError", "onSearch")
      Prop("uri") { view: ByPagePdfView, value: String -> view.uri = value }
      Prop("libraryScope") { view: ByPagePdfView, value: String -> view.libraryScope = value }
      Prop("password") { view: ByPagePdfView, value: String -> view.password = value }
      Prop("page") { view: ByPagePdfView, value: Int -> view.targetPage = value }
      Prop("thumbnails") { view: ByPagePdfView, value: Boolean -> view.thumbnails = value }
      Prop("documentId") { view: ByPagePdfView, value: String -> view.documentId = value.take(128) }
      Prop("navigationId") { view: ByPagePdfView, value: String -> view.navigationId = value.take(128) }
      Prop("searchQuery") { view: ByPagePdfView, value: String -> view.searchQuery = value }
      Prop("searchId") { view: ByPagePdfView, value: String -> view.searchId = value.take(128) }
      Prop("searchIndex") { view: ByPagePdfView, value: Int -> view.searchIndex = value }
      OnViewDidUpdateProps { view: ByPagePdfView -> view.update() }
      OnViewDestroys { view: ByPagePdfView -> view.destroy() }
    }

    OnDestroy {
      extraction.stop()
      parser.execute { extraction.close() }
      parser.shutdown()
      originals.shutdown()
    }
  }
}
