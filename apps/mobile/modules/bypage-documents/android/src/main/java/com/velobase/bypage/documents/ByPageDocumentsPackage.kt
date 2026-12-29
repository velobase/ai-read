package com.velobase.bypage.documents

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Log
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

// Receive grants before the JS bridge starts, including singleTask warm launches.
class ByPageDocumentsPackage : Package {
  override fun createReactActivityLifecycleListeners(activityContext: Context) =
    listOf<ReactActivityLifecycleListener>(OpenDocuments())
}

private class OpenDocuments : ReactActivityLifecycleListener {
  // Expo constructs the listeners before Android attaches the Activity's base context.
  private lateinit var context: Context

  override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
    context = activity.applicationContext
    if (savedInstanceState == null) activity.intent?.let { receive(it) }
  }

  override fun onNewIntent(intent: Intent) = receive(intent)

  @Suppress("DEPRECATION")
  private fun receive(intent: Intent): Boolean {
    val action = intent.action
    if (action == Intent.ACTION_VIEW && intent.data?.scheme != "content") return false
    if (action != Intent.ACTION_VIEW && action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return false
    return try {
      val documents = linkedSetOf<Uri>()
      when (action) {
        Intent.ACTION_VIEW -> intent.data?.let { documents.add(it) }
        Intent.ACTION_SEND -> intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)?.let { documents.add(it) }
        Intent.ACTION_SEND_MULTIPLE -> intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
          ?.take(Inbox.maxItems + 1)?.let { documents.addAll(it) }
      }
      if (action != Intent.ACTION_VIEW) intent.clipData?.let { clip ->
        for (i in 0 until minOf(clip.itemCount, Inbox.maxItems + 1)) {
          clip.getItemAt(i).uri?.let { documents.add(it) }
        }
      }
      if (documents.isEmpty()) Inbox.error("unsupported")
      documents.forEach { Inbox.receive(context, it, intent.type) }
      true
    } catch (cause: Exception) {
      Log.e("ByPageDocuments", "Invalid incoming document intent", cause)
      Inbox.error("read")
      true
    }
  }
}
