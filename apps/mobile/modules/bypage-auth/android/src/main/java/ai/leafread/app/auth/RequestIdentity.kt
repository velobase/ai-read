package ai.leafread.app.auth

import android.content.Context
import android.provider.Settings
import android.util.AtomicFile
import android.util.Log
import java.io.File
import java.util.UUID
import okhttp3.Request

internal object RequestIdentity {
  private val installationFormat = Regex("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
  private val androidIdFormat = Regex("[0-9a-fA-F]{1,16}")

  // Independent of sign-in, notification credentials and Android backup/restore.
  @Synchronized private fun installationId(context: Context): String {
    val file = AtomicFile(File(context.noBackupFilesDir, "request-installation-id"))
    if (file.baseFile.exists()) {
      val saved = file.readFully().toString(Charsets.UTF_8)
      if (installationFormat.matches(saved)) return saved
    }
    val id = UUID.randomUUID().toString()
    val output = file.startWrite()
    try {
      output.write(id.toByteArray(Charsets.UTF_8))
      file.finishWrite(output)
    } catch (cause: Exception) {
      file.failWrite(output)
      throw cause
    }
    return id
  }

  fun read(context: Context): Map<String, String> {
    val result = mutableMapOf<String, String>()
    try {
      val deviceId = Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
      if (deviceId != null && androidIdFormat.matches(deviceId) && deviceId.any { it != '0' }) {
        result["deviceId"] = deviceId
      }
    } catch (cause: Exception) {
      Log.w("ByPageAuth", "Device ID unavailable", cause)
    }
    try {
      result["installationId"] = installationId(context)
    } catch (cause: Exception) {
      Log.w("ByPageAuth", "Request identity storage failed", cause)
    }
    return result
  }

  private val allowed = setOf(
    "X-Bypage-Client", "X-Bypage-Version", "X-Bypage-Build", "X-Bypage-Update-Id",
    "X-Bypage-OS-Version", "X-Bypage-Device-Model", "X-Bypage-Locale", "X-Bypage-Channel",
    "X-Bypage-Environment", "X-Bypage-Device-Id", "X-Bypage-Installation-Id", "X-Bypage-Session-Id"
  )

  fun attach(request: Request.Builder, metadata: Map<String, String>) {
    for ((name, value) in metadata) {
      if (name in allowed && value.all { it.code in 32..126 }) request.header(name, value)
    }
    request.header("X-Bypage-Request-Id", UUID.randomUUID().toString())
  }
}
