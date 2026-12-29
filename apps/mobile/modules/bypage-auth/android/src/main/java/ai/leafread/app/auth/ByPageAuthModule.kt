package ai.leafread.app.auth

import android.util.Log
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
import org.json.JSONObject

private typealias Metadata = Map<String, String>
private const val AUTH = "$ORIGIN/api/mobile/v1/auth/"
private val json = "application/json".toMediaType()
private val storageLock = Mutex()

class ByPageAuthModule : Module() {
  private val store by lazy {
    SessionStore(appContext.reactContext ?: throw Exceptions.ReactContextLost())
  }
  private val browser = AtomicReference<BrowserAuthorization?>()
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
      checkOrigin(origin)
      val attempt = generation.get()
      val activity = appContext.throwingActivity
      val flow = BrowserAuthorization(provider, activity.javaClass)
      check(browser.compareAndSet(null, flow)) { "auth_busy" }
      try {
        val body = flow.start(activity)
        withContext(Dispatchers.IO) {
          check(attempt == generation.get()) { "auth_cancelled" }
          val session = request("android/token", body, metadata)
          require(session.permissions == listOf("account_ai")) { "invalid_auth_permissions" }
          storageLock.withLock {
            ensureActive()
            check(attempt == generation.get()) { "auth_cancelled" }
            store.save(session)
          }
          session.publicData()
        }
      } finally {
        browser.compareAndSet(flow, null)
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
      check(response.code == 200) { "auth_exchange_failed_${response.code}" }
      val source = response.body?.source() ?: error("invalid_auth_response")
      check(!source.request(64 * 1024L + 1)) { "invalid_auth_response" }
      val session = Session(JSONObject(source.readUtf8()))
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
