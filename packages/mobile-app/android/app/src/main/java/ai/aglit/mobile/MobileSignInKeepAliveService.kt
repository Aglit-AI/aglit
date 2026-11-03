package ai.aglit.mobile

import android.app.Service
import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Binder
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.browser.customtabs.CustomTabsCallback
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import androidx.browser.customtabs.CustomTabsServiceConnection

/** Chrome binds only while its sign-in tab is open, keeping the local OAuth callback responsive. */
class MobileSignInKeepAliveService : Service() {
  private val binder = Binder()
  override fun onBind(intent: Intent?): IBinder = binder
}

/** The browser only honors keep-alive for a verified Custom Tabs session belonging to this app. */
internal class MobileSignInBrowser {
  private var release: (() -> Unit)? = null

  fun close() { val owned = release; release = null; owned?.invoke() }

  fun launch(activity: Activity, uri: Uri, ready: () -> Unit, failed: () -> Unit) {
    close()
    val main = Handler(Looper.getMainLooper())
    var active = true
    var launched = false
    var bound = false
    lateinit var connection: CustomTabsServiceConnection
    val fail = {
      if (active && !launched) { close(); failed() }
    }
    connection = object : CustomTabsServiceConnection() {
      override fun onCustomTabsServiceConnected(name: ComponentName, client: CustomTabsClient) {
        if (active) try {
          check(!activity.isFinishing && !activity.isDestroyed)
          val session = client.newSession(CustomTabsCallback()) ?: error("Browser session unavailable")
          val tab = CustomTabsIntent.Builder(session).setShowTitle(true).build()
          tab.intent.setPackage(name.packageName)
          tab.intent.putExtra("android.support.customtabs.extra.KEEP_ALIVE",
            Intent(activity, MobileSignInKeepAliveService::class.java))
          tab.launchUrl(activity, uri)
          launched = true
          ready()
        } catch (_: Exception) { fail() }
      }
      override fun onServiceDisconnected(name: ComponentName) { fail() }
    }
    release = {
      active = false
      if (bound) { bound = false; try { activity.unbindService(connection) } catch (_: IllegalArgumentException) {} }
    }
    try {
      val browser = CustomTabsClient.getPackageName(activity, null) ?: error("Browser unavailable")
      bound = CustomTabsClient.bindCustomTabsService(activity, browser, connection)
      if (!bound) fail() else main.postDelayed({ fail() }, 5000)
    } catch (_: Exception) { fail() }
  }
}
