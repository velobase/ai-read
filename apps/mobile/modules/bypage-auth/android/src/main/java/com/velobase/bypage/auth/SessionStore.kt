package com.velobase.bypage.auth

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.io.FileNotFoundException
import java.security.KeyStore
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

internal const val ORIGIN = "https://leafread.ai"
private const val KEY_ALIAS = "com.velobase.bypage.auth.session"
private const val KEYSTORE = "AndroidKeyStore"
private const val IV_BYTES = 12
private const val MAX_DATA = 16 * 1024
private const val ALGORITHM = "AES/GCM/NoPadding"
private val identity = Regex("[A-Za-z0-9_.:-]{1,200}")
private val forbidden = setOf("__proto__", "constructor", "prototype")
private val tokenFormat = Regex("[A-Za-z0-9_-]{43}")
private val timestamp = Regex("""\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z""")

internal class Session(private val raw: JSONObject) {
  val token = raw.getString("token")
  val id = raw.getString("sessionId")
  private val user = raw.getJSONObject("user")
  val userId = user.getString("id")
  private val expires = raw.getString("expires")
  val expiresAt: Long
  val permissions: List<String>

  init {
    require(tokenFormat.matches(token) && identity.matches(id) && id !in forbidden &&
      identity.matches(userId) && userId !in forbidden && user.getString("email").length in 1..320 &&
      timestamp.matches(expires)) { "invalid_auth_response" }
    expiresAt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
      timeZone = TimeZone.getTimeZone("UTC")
      isLenient = false
    }.parse(expires)?.time ?: error("invalid_auth_response")
    val scopes = raw.getJSONArray("permissions")
    permissions = List(scopes.length()) { scopes.getString(it) }
    require(permissions == listOf("account_ai") ||
      (permissions.size == 2 && permissions.toSet() == setOf("account_ai", "library_sync"))
    ) { "invalid_auth_permissions" }
  }

  fun encode() = raw.toString().toByteArray()

  fun publicData(): Map<String, Any> {
    val email = user.getString("email")
    val profile = mutableMapOf<String, String?>(
      "id" to userId,
      "email" to email,
      "name" to if (user.isNull("name")) email else user.getString("name"),
      "image" to if (user.isNull("image")) null else user.getString("image")
    )
    for (field in listOf("bio", "color", "createdAt")) {
      if (!user.isNull(field)) profile[field] = user.getString(field)
    }
    return mapOf(
      "user" to profile,
      "sessionId" to id,
      "expiresAt" to expires,
      "permissions" to permissions,
      "origin" to ORIGIN
    )
  }
}

/** Encrypted, atomic, app-private, excluded from backup. The AES key never leaves Android Keystore. */
internal class SessionStore(context: Context) {
  private val file = AtomicFile(File(context.noBackupFilesDir, "leafread-session"))
  private val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
  private val aad = "$KEY_ALIAS:$ORIGIN".toByteArray()

  private fun key(create: Boolean): SecretKey {
    (keyStore.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
    check(create) { "auth_storage_unavailable" }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
    generator.init(
      KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build()
    )
    return generator.generateKey()
  }

  fun read(): Session? {
    val bytes = try {
      file.readFully()
    } catch (missing: FileNotFoundException) {
      if (file.baseFile.exists()) throw missing
      return null
    }
    check(bytes.size in (IV_BYTES + 16)..(MAX_DATA + IV_BYTES + 16)) { "auth_storage_unavailable" }
    val cipher = Cipher.getInstance(ALGORITHM)
    cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, bytes, 0, IV_BYTES))
    cipher.updateAAD(aad)
    val plaintext = cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES)
    val session = Session(JSONObject(String(plaintext, Charsets.UTF_8)))
    if (session.expiresAt > System.currentTimeMillis()) return session
    clear()
    return null
  }

  fun save(session: Session) {
    val plaintext = session.encode()
    check(plaintext.size <= MAX_DATA) { "invalid_auth_response" }
    val cipher = Cipher.getInstance(ALGORITHM)
    cipher.init(Cipher.ENCRYPT_MODE, key(true))
    cipher.updateAAD(aad)
    val encrypted = cipher.doFinal(plaintext)
    check(cipher.iv.size == IV_BYTES) { "auth_storage_unavailable" }
    val stream = file.startWrite()
    try {
      stream.write(cipher.iv)
      stream.write(encrypted)
      file.finishWrite(stream)
    } catch (cause: Throwable) {
      file.failWrite(stream)
      throw cause
    }
  }

  fun clear() {
    file.delete()
    check(!file.baseFile.exists()) { "auth_storage_unavailable" }
    if (keyStore.containsAlias(KEY_ALIAS)) keyStore.deleteEntry(KEY_ALIAS)
  }
}
