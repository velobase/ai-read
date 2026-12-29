package ai.leafread.app.auth

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

private fun base64url(bytes: ByteArray): String =
  Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

private fun nonce() = base64url(ByteArray(32).also { SecureRandom().nextBytes(it) })

/** A return URI is handled only during the same process's outstanding request. */
internal class BrowserAuthorization(private val provider: String, private val target: Class<out Activity>) {
  private val state = nonce()
  private val verifier = nonce()
  private val result = CompletableDeferred<String>()

  suspend fun start(activity: Activity): JSONObject = withContext(Dispatchers.Main.immediate) {
    require(provider == "apple" || provider == "google") { "invalid_provider" }
    check(pending.compareAndSet(null, this@BrowserAuthorization)) { "auth_busy" }
    try {
      val challenge = base64url(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()))
      val url = Uri.parse("$ORIGIN/android-login").buildUpon()
        .appendQueryParameter("provider", provider)
        .appendQueryParameter("state", state)
        .appendQueryParameter("code_challenge", challenge)
        .build()
      // Resolve a general HTTPS browser, never a handler registered specifically for LeafRead.
      val manager = activity.packageManager
      val https = Intent(Intent.ACTION_VIEW, Uri.parse("https://example.org/"))
        .addCategory(Intent.CATEGORY_BROWSABLE)
      val browsers = manager.queryIntentActivities(https, PackageManager.MATCH_DEFAULT_ONLY)
        .map { it.activityInfo.packageName }
      val browser = CustomTabsClient.getPackageName(activity, browsers)
        ?: https.resolveActivity(manager)?.packageName?.takeIf { it in browsers }
        ?: browsers.firstOrNull()
        ?: error("auth_browser_unavailable")
      val tab = CustomTabsIntent.Builder().setShowTitle(true).build()
      tab.intent.setPackage(browser)
      tab.launchUrl(activity, url)
      val code = result.await()
      JSONObject().put("provider", provider).put("state", state)
        .put("code_verifier", verifier).put("code", code)
    } finally {
      pending.compareAndSet(this@BrowserAuthorization, null)
    }
  }

  fun cancel() {
    if (pending.compareAndSet(this, null)) result.completeExceptionally(IllegalStateException("auth_cancelled"))
  }

  companion object {
    private val pending = AtomicReference<BrowserAuthorization?>()
    private val grant = Regex("[A-Za-z0-9_.-]{1,2048}")

    fun accept(intent: Intent, packageName: String): Class<out Activity>? {
      val request = pending.get() ?: return null
      val uri = intent.data ?: return null
      if (intent.action != Intent.ACTION_VIEW || !uri.isHierarchical ||
        uri.scheme != "$packageName.auth" || uri.encodedAuthority != "signin" ||
        uri.encodedPath != "/complete" || uri.fragment != null ||
        uri.queryParameterNames != setOf("state", "code") ||
        uri.getQueryParameters("state").singleOrNull() != request.state
      ) return null
      val code = uri.getQueryParameters("code").singleOrNull() ?: return null
      if (!grant.matches(code) || !pending.compareAndSet(request, null)) return null
      request.result.complete(code)
      return request.target
    }
  }
}

/** Never forward the browser intent, its URI or extras to React Native. */
class AuthReturnActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val target = BrowserAuthorization.accept(intent, packageName)
    if (target != null) {
      startActivity(Intent(this, target).addFlags(
        Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
      ))
    }
    finish()
  }
}
