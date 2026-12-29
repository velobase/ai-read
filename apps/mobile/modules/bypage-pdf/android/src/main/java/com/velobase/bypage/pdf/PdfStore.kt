package com.velobase.bypage.pdf

import android.content.Context
import android.net.Uri
import android.system.Os
import android.util.Log
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.io.MemoryUsageSetting
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.encryption.InvalidPasswordException
import java.io.File
import java.io.IOException
import java.security.MessageDigest

internal const val MAX_PAGES = 1000
internal const val MAX_TEXT = 20 * 1024 * 1024
private const val MAX_FILE = 30 * 1024 * 1024L
internal const val PDF_LOG = "ByPagePdf"
internal typealias Payload = Map<String, Any>

internal class PdfError(val code: String, cause: Throwable? = null) : IOException(code, cause)
internal fun checkPdf(condition: Boolean, code: String) {
  if (!condition) throw PdfError(code)
}

private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }

/** File picker copies and original attachments never leave the app's own storage. */
internal class PdfStore(context: Context) {
  private val cache = context.cacheDir.canonicalFile
  private val files = context.filesDir.canonicalFile
  private val originals = File(context.noBackupFilesDir.canonicalFile, "pdf-originals")
  private val account = Regex("account-[0-9a-f]{64}")
  private val book = Regex("^[a-fA-F0-9]{64}\\.pdf(?:kit|js)-")
  private val filename = Regex("[a-f0-9]{64}\\.pdf")

  init {
    PDFBoxResourceLoader.init(context.applicationContext)
  }

  fun local(uri: String): File {
    val url = Uri.parse(uri)
    checkPdf(url.scheme == "file" && url.authority.isNullOrEmpty(), "PDF_INVALID")
    val file = File(url.path ?: throw PdfError("PDF_INVALID")).canonicalFile
    checkPdf(listOf(cache, files, originals).any { file.path.startsWith(it.path + "/") }, "PDF_INVALID")
    checkPdf(file.isFile && file.length() in 1..MAX_FILE, "PDF_FILE_LIMIT")
    return file
  }

  private fun directory(scope: String): File {
    checkPdf(scope == "device" || account.matches(scope), "PDF_LIBRARY_SCOPE")
    val folder = File(originals, scope)
    checkPdf(folder == folder.canonicalFile, "PDF_LIBRARY_SCOPE")
    return folder
  }

  fun viewFile(scope: String, uri: String): File {
    val file = local(uri)
    checkPdf(file.parentFile == directory(scope) && filename.matches(file.name), "PDF_LIBRARY_SCOPE")
    return file
  }

  private fun path(scope: String, id: String): File {
    checkPdf(id.toByteArray().size <= 256 && book.containsMatchIn(id), "PDF_ORIGINAL_ID")
    val name = MessageDigest.getInstance("SHA-256").digest(id.toByteArray()).hex() + ".pdf"
    val file = File(directory(scope), name)
    checkPdf(file == file.canonicalFile, "PDF_LIBRARY_SCOPE")
    return file
  }

  private fun info(file: File, created: Boolean = false): Payload {
    val uri = Uri.fromFile(file).toString()
    return mapOf("uri" to uri, "size" to local(uri).length(), "created" to created)
  }

  fun get(scope: String, id: String): Payload? = path(scope, id).takeIf { it.exists() }?.let { info(it) }

  fun remove(scope: String, id: String) {
    val file = path(scope, id)
    if (file.exists()) Os.remove(file.path)
  }

  fun removeAccount(scope: String) {
    checkPdf(account.matches(scope), "PDF_LIBRARY_SCOPE")
    val folder = directory(scope)
    if (!folder.exists()) return
    val files = folder.listFiles() ?: throw PdfError("PDF_LIBRARY_SCOPE")
    for (file in files) {
      checkPdf(file == file.canonicalFile && file.isFile, "PDF_LIBRARY_SCOPE")
      Os.remove(file.path)
    }
    Os.remove(folder.path)
  }

  /** Make an atomic, fingerprint-checked copy. Rollback must never delete a repaired original. */
  fun retain(scope: String, id: String, uri: String): Payload {
    val source = local(uri)
    val dest = path(scope, id)
    val folder = requireNotNull(dest.parentFile)
    checkPdf(folder.isDirectory || folder.mkdirs(), "PDF_LIBRARY_SCOPE")
    val temp = File.createTempFile("original-", ".tmp", folder)
    try {
      val hash = MessageDigest.getInstance("SHA-256")
      temp.outputStream().use { sink ->
        source.inputStream().use { input ->
          val bytes = ByteArray(65536)
          var total = 0L
          while (true) {
            val count = input.read(bytes)
            if (count < 0) break
            total += count
            checkPdf(total <= MAX_FILE, "PDF_FILE_LIMIT")
            hash.update(bytes, 0, count)
            sink.write(bytes, 0, count)
          }
          sink.fd.sync()
        }
      }
      checkPdf(hash.digest().hex().equals(id.take(64), true), "PDF_ORIGINAL_MISMATCH")
      try {
        open(temp, "", extract = false).close()
      } catch (error: PdfError) {
        // A password-protected original is retained unchanged; the viewer prompts again.
        if (error.code != "PDF_PASSWORD") throw error
      }
      val created = !dest.exists()
      Os.rename(temp.path, dest.path)
      return info(dest, created)
    } finally {
      if (temp.exists() && !temp.delete()) Log.e(PDF_LOG, "Could not remove PDF staging file " + temp.path)
    }
  }

  fun open(file: File, password: String?, extract: Boolean): PDDocument {
    val memory = MemoryUsageSetting.setupMixed(8L * 1024 * 1024).setTempDir(cache)
    val document = try {
      PDDocument.load(file, password.orEmpty(), memory)
    } catch (error: InvalidPasswordException) {
      throw PdfError("PDF_PASSWORD", error)
    }
    try {
      checkPdf(document.numberOfPages in 1..MAX_PAGES, "PDF_PAGE_LIMIT")
      if (extract) checkPdf(document.currentAccessPermission.canExtractContent(), "PDF_COPY_RESTRICTED")
      return document
    } catch (error: Throwable) {
      document.close()
      throw error
    }
  }
}

internal fun metadata(document: PDDocument): Payload = mapOf(
  "totalPages" to document.numberOfPages,
  "title" to document.documentInformation.title.orEmpty().take(2000),
  "author" to document.documentInformation.author.orEmpty().take(2000)
)
