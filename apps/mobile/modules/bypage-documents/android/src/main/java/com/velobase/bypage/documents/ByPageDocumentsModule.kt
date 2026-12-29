package com.velobase.bypage.documents

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.provider.OpenableColumns
import android.content.Intent
import android.content.pm.PackageManager
import android.util.Base64
import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

class ByPageDocumentsModule : Module() {
  private val context: Context get() =
    appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()
  private val changed: () -> Unit = { sendEvent("inboxChanged") }

  override fun definition() = ModuleDefinition {
    Name("ByPageDocuments")
    Constant("version") { 1 }
    Events("inboxChanged")
    OnStartObserving { Inbox.listeners.add(changed) }
    OnStopObserving { Inbox.listeners.remove(changed) }
    OnDestroy { Inbox.listeners.remove(changed) }
    AsyncFunction("listPending") { promise: Promise -> Inbox.query(promise) { Inbox.list(context) } }
    AsyncFunction("dismiss") { id: String, promise: Promise ->
      Inbox.query(promise) {
        Inbox.dismiss(context, id)
        null
      }
    }
    AsyncFunction("takeError") { Inbox.lastError.getAndSet(null) }
  }
}

private class CaptureFailure(val reason: String) : IOException(reason)

private data class Item(val id: String, val name: String, val file: File, val size: Long, val created: Long) {
  fun export() = mapOf(
    "id" to id, "name" to name, "uri" to Uri.fromFile(file).toString(),
    "size" to size.toDouble(), "createdAt" to created.toDouble()
  )
}

internal object Inbox {
  const val maxItems = 5
  private const val totalLimit = 150L * 1024 * 1024
  private const val duplicateWindow = 3000L
  private val mime = mapOf(
    "application/epub+zip" to "epub", "application/pdf" to "pdf",
    "text/plain" to "txt", "application/json" to "json"
  )
  private val validId = Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
  private val io = Executors.newSingleThreadExecutor()
  private val ui = Handler(Looper.getMainLooper())
  val listeners = CopyOnWriteArraySet<() -> Unit>()
  val lastError = AtomicReference<String?>(null)
  private val pending = mutableSetOf<Uri>()
  private val recent = mutableMapOf<String, Long>()
  private fun notifyChanged() { ui.post { listeners.forEach { it() } } }
  private fun limit(ext: String) = (if (ext == "json") 50L else 30L) * 1024 * 1024

  fun error(code: String) {
    lastError.set(code)
    notifyChanged()
  }

  fun query(promise: Promise, block: () -> Any?) {
    io.execute {
      try {
        promise.resolve(block())
      } catch (cause: Exception) {
        Log.e("ByPageDocuments", "Document inbox operation failed", cause)
        promise.reject("ERR_DOCUMENT_INBOX", "document_inbox_read", cause)
      }
    }
  }

  fun receive(context: Context, uri: Uri, type: String?) {
    // Only accept temporary grants from the provider. Never open paths from
    // a caller, or expose our own private providers as a confused deputy.
    if (uri.scheme != "content" || uri.authority.isNullOrEmpty() ||
        uri.authority?.substringAfterLast('@')?.startsWith(context.packageName + ".") == true ||
        context.checkUriPermission(uri, Process.myPid(), Process.myUid(),
          Intent.FLAG_GRANT_READ_URI_PERMISSION) != PackageManager.PERMISSION_GRANTED) {
      error("unsupported")
      return
    }
    synchronized(pending) {
      if (uri in pending) return
      if (pending.size >= maxItems) {
        error("limit")
        return
      }
      pending.add(uri)
    }
    io.execute {
      try {
        if (capture(context, uri, type)) notifyChanged()
      } catch (cause: Exception) {
        Log.e("ByPageDocuments", "Could not copy incoming document", cause)
        error((cause as? CaptureFailure)?.reason ?: "read")
      } finally {
        synchronized(pending) { pending.remove(uri) }
      }
    }
  }

  // All disk operations run serially. The app disables backup, and the file
  // picker and Expo File can both read files inside this private directory.
  private fun root(context: Context): File {
    val dir = File(context.filesDir, "document-inbox-v1")
    check(dir.isDirectory || dir.mkdirs())
    for (staging in dir.listFiles() ?: throw IOException("Cannot list inbox")) {
      val id = staging.name.removeSuffix(".pending")
      if (id == staging.name || !validId.matches(id)) continue
      val final = File(dir, id)
      if (!File(staging, "metadata.json").isFile) {
        check(staging.deleteRecursively())
      } else {
        read(staging, id)
        check(!final.exists() && staging.renameTo(final))
      }
    }
    return dir
  }

  private fun read(folder: File, id: String): Item {
    val meta = File(folder, "metadata.json")
    check(validId.matches(id) && folder.isDirectory && meta.isFile && meta.length() in 1..4096)
    val data = JSONObject(meta.readText())
    val name = data.getString("name")
    val ext = data.getString("ext")
    val size = data.getLong("size")
    val created = data.getLong("createdAt")
    val file = File(folder, "document." + ext)
    check(data.getInt("version") == 1 && data.getString("id") == id && ext in mime.values)
    check(name.endsWith("." + ext) && name.length <= 180 && created > 0)
    check(size in 1..limit(ext) && file.isFile && file.length() == size && file.canonicalFile.parentFile == folder.canonicalFile)
    return Item(id, name, file, size, created)
  }

  private fun items(dir: File) = (dir.listFiles() ?: throw IOException("Cannot list inbox"))
    .filter { validId.matches(it.name) }.map { read(it, it.name) }
    .sortedWith(compareBy<Item> { it.created }.thenBy { it.id })

  fun list(context: Context) = items(root(context)).map { it.export() }

  fun dismiss(context: Context, id: String) {
    require(validId.matches(id))
    val folder = File(root(context), id)
    if (folder.exists()) {
      check(folder.isDirectory && folder.deleteRecursively())
      notifyChanged()
    }
  }

  private fun capture(context: Context, uri: Uri, type: String?): Boolean {
    val dir = root(context)
    val resolver = context.contentResolver
    var display: String? = null
    var length: Long? = null
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
      if (cursor.moveToFirst()) {
        val nameColumn = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        val sizeColumn = cursor.getColumnIndex(OpenableColumns.SIZE)
        if (nameColumn >= 0) display = cursor.getString(nameColumn)
        if (sizeColumn >= 0 && !cursor.isNull(sizeColumn)) length = cursor.getLong(sizeColumn)
      }
    }
    val raw = display ?: uri.lastPathSegment ?: "Document"
    val ext = raw.substringAfterLast('.', "").lowercase().takeIf { it in mime.values }
      ?: mime[resolver.getType(uri)] ?: mime[type] ?: throw CaptureFailure("unsupported")
    val base = raw.substringBeforeLast('.').filterNot { it.isISOControl() || it == '/' || it == '\\' }
      .trim().take(160).dropLastWhile { it.isHighSurrogate() }.ifBlank { "Document" }
    val name = "$base.$ext"
    val existing = items(dir)
    if (existing.size >= maxItems) throw CaptureFailure("limit")
    val maximum = minOf(totalLimit - existing.sumOf { it.size }, limit(ext))
    if (maximum <= 0 || (length ?: 0) > maximum) throw CaptureFailure("limit")
    val id = UUID.randomUUID().toString()
    val staging = File(dir, "$id.pending")
    check(staging.mkdir())
    try {
      val digest = MessageDigest.getInstance("SHA-256")
      var count = 0L
      (resolver.openInputStream(uri) ?: throw IOException("Missing content stream")).use { input ->
        File(staging, "document.$ext").outputStream().use { output ->
          val buffer = ByteArray(65536)
          while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            if (n == 0) throw IOException("Empty read")
            count += n
            if (count > maximum) throw CaptureFailure("limit")
            output.write(buffer, 0, n)
            digest.update(buffer, 0, n)
          }
          output.fd.sync()
        }
      }
      if (count == 0L || (length?.takeIf { it > 0 } ?: count) != count) throw IOException("Incomplete document")
      val signature = name + ":" + Base64.encodeToString(digest.digest(), Base64.NO_WRAP)
      val now = SystemClock.elapsedRealtime()
      recent.entries.removeAll { now - it.value >= duplicateWindow }
      if (recent.containsKey(signature)) return false
      val metadata = JSONObject().put("version", 1).put("id", id).put("name", name)
        .put("ext", ext).put("size", count).put("createdAt", System.currentTimeMillis())
      val temporary = File(staging, "metadata.tmp")
      temporary.outputStream().use { out ->
        out.write(metadata.toString().toByteArray())
        out.fd.sync()
      }
      check(temporary.renameTo(File(staging, "metadata.json")))
      check(staging.renameTo(File(dir, id)))
      recent[signature] = now
      return true
    } finally {
      if (staging.exists() && !File(staging, "metadata.json").exists()) check(staging.deleteRecursively())
    }
  }
}
