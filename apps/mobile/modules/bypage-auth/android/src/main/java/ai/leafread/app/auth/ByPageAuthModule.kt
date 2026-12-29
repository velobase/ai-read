package ai.leafread.app.auth

import android.util.Log
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.IOException
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.CookieJar
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONException
import org.json.JSONObject

private typealias Metadata = Map<String, String>
private const val AUTH = "$ORIGIN/api/mobile/v1/auth/"
private val json = "application/json".toMediaType()
private val storageLock = Mutex()
private val authErrors = setOf(
  "invalid_code", "code_expired", "too_many_attempts", "account_link_required",
  "auth_unavailable", "signin_retry", "account_changed"
)

class ByPageAuthModule : Module() {
  private val store by lazy {
    SessionStore(appContext.reactContext ?: throw Exceptions.ReactContextLost())
  }
  private val browser = AtomicReference<BrowserAuthorization?>()
  private val signInLock = Mutex()
  private val generation = AtomicLong()
  private val http = OkHttpClient.Builder()
    .followRedirects(false)
    .followSslRedirects(false)
    .retryOnConnectionFailure(false)
    .cookieJar(CookieJar.NO_COOKIES)
    .build()

  override fun definition() = ModuleDefinition {
    Name("ByPageAuth")

    AsyncFunction("requestIdentity") Coroutine { ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      withContext(Dispatchers.IO) { RequestIdentity.read(context) }
    }

    AsyncFunction("signInWithProvider") Coroutine { origin: String, provider: String, metadata: Metadata ->
      signIn(origin, "android/token", metadata) {
        val activity = appContext.throwingActivity
        val flow = BrowserAuthorization(provider, activity.javaClass)
        browser.set(flow)
        try {
          flow.start(activity)
        } finally {
          browser.set(null)
        }
      }
    }
    AsyncFunction("signInEmail") Coroutine { origin: String, challengeId: String, code: String, metadata: Metadata ->
      signIn(origin, "email/verify", metadata) {
        JSONObject().put("challengeId", challengeId).put("code", code).put("platform", "android")
      }
    }

    AsyncFunction("signInLibrary") Coroutine { origin: String, expected: String, metadata: Metadata ->
      updateSession(origin, expected, metadata, library = true)
    }
    AsyncFunction("renewSession") Coroutine { origin: String, expected: String, metadata: Metadata ->
      updateSession(origin, expected, metadata, library = false)
    }
    AsyncFunction("readSession") Coroutine { origin: String ->
      checkOrigin(origin)
      withContext(Dispatchers.IO) { storageLock.withLock { store.read()?.publicData() } }
    }
    AsyncFunction("authorization") Coroutine { origin: String, expected: String ->
      checkOrigin(origin)
      withContext(Dispatchers.IO) {
        storageLock.withLock {
          store.read()?.takeIf { it.id == expected }?.let { "Bearer ${it.token}" }
        }
      }
    }
    AsyncFunction("cancelSignIn") { cancel() }
    AsyncFunction("clearSession") Coroutine { origin: String, expected: String? ->
      checkOrigin(origin)
      withContext(Dispatchers.IO) {
        storageLock.withLock {
          if (expected == null || store.read()?.id == expected) {
            cancel()
            store.clear()
          }
        }
      }
    }
    AsyncFunction("logout") Coroutine { origin: String, metadata: Metadata ->
      checkOrigin(origin)
      cancel()
      withContext(Dispatchers.IO) {
        val current = storageLock.withLock { store.read().also { store.clear() } }
        mapOf("revoked" to (current == null || revoke(current, metadata)))
      }
    }

    // On success the callback consumes its pending request before resuming our activity.
    OnActivityEntersForeground { browser.get()?.cancel() }
    OnDestroy { cancel() }
  }

  private fun cancel() {
    generation.incrementAndGet()
    browser.get()?.cancel()
  }

  private fun checkOrigin(origin: String) {
    require(origin == ORIGIN) { "unsupported_service_origin" }
  }

  private suspend fun signIn(
    origin: String, path: String, metadata: Metadata, prepare: suspend () -> JSONObject
  ): Map<String, Any> {
    checkOrigin(origin)
    val attempt = generation.get()
    check(signInLock.tryLock()) { "auth_busy" }
    try {
      val body = prepare()
      return withContext(Dispatchers.IO) {
        check(attempt == generation.get()) { "auth_cancelled" }
        val session = request(path, body, metadata)
        require(session.permissions == listOf("account_ai")) { "invalid_auth_permissions" }
        storageLock.withLock {
          ensureActive()
          check(attempt == generation.get()) { "auth_cancelled" }
          store.save(session)
        }
        session.publicData()
      }
    } finally {
      signInLock.unlock()
    }
  }

  private fun endpoint(path: String, current: Session?, metadata: Metadata) = Request.Builder()
    .url(AUTH + path)
    .header("Accept", "application/json")
    .header("Origin", ORIGIN)
    .apply {
      RequestIdentity.attach(this, metadata)
      if (current != null) header("Authorization", "Bearer ${current.token}")
    }

  private fun request(path: String, body: JSONObject, metadata: Metadata, current: Session? = null): Session {
    val request = endpoint(path, current, metadata).post(body.toString().toRequestBody(json)).build()
    return http.newCall(request).execute().use { response ->
      if (response.code == 401 && current != null) error("native_session_expired")
      val source = response.body?.source() ?: error("invalid_auth_response")
      check(!source.request(64 * 1024L + 1)) { "invalid_auth_response" }
      val session = try {
        val payload = JSONObject(source.readUtf8())
        if (response.code != 200) {
          val reason = payload.optString("error").takeIf { it in authErrors }
            ?: if (response.code in 400..499) "auth_sign_in_failed" else "auth_unavailable"
          throw CodedException(reason, reason, null)
        }
        Session(payload)
      } catch (_: JSONException) {
        // JSONObject errors can contain the server's raw token response.
        error("invalid_auth_response")
      }
      val ttl = session.expiresAt - System.currentTimeMillis()
      require(ttl in 1L..(31L * 24 * 60 * 60 * 1000)) { "invalid_auth_response" }
      session
    }
  }

  private suspend fun updateSession(origin: String, expected: String, metadata: Metadata, library: Boolean) =
    withContext(Dispatchers.IO) {
      checkOrigin(origin)
      val attempt = generation.get()
      val current = storageLock.withLock { store.read() } ?: error("native_session_expired")
      check(current.id == expected) { "account_changed" }
      val body = JSONObject()
      if (library) body.put("permission", "library_sync").put("confirmation", current.userId)
      val session = request(if (library) "native/library" else "native/refresh", body, metadata, current)
      val permissions = if (library) setOf("account_ai", "library_sync") else current.permissions.toSet()
      require(session.permissions.toSet() == permissions) { "invalid_auth_permissions" }
      require(session.id == expected && session.userId == current.userId &&
        session.token == current.token) { "account_changed" }
      storageLock.withLock {
        ensureActive()
        val latest = store.read()
        check(attempt == generation.get() && latest?.id == expected &&
          latest.token == current.token && latest.permissions == current.permissions) { "account_changed" }
        store.save(session)
      }
      session.publicData()
    }

  private fun revoke(current: Session, metadata: Metadata): Boolean {
    val request = endpoint("native/session", current, metadata).delete().build()
    return try {
      http.newCall(request).execute().use { it.isSuccessful || it.code == 401 }
    } catch (cause: IOException) {
      Log.w("ByPageAuth", "Remote session revocation failed", cause)
      false
    }
  }
}
