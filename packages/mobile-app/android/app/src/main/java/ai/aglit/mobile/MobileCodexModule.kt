package ai.aglit.mobile

import android.content.Intent
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.annotation.Keep
import com.facebook.react.bridge.*
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.common.LifecycleState
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong

/** App-private transport only. The embedded upstream engine owns OAuth, tokens and inference. */
@Keep class MobileCodexModule(private val context: ReactApplicationContext) :
  ReactContextBaseJavaModule(context), LifecycleEventListener {
  companion object {
    private val linked = try { System.loadLibrary("aglit_mobile_codex_jni"); true } catch (error: UnsatisfiedLinkError) {
      android.util.Log.w("MobileCodex", "Native engine library unavailable", error); false
    }
  }
  private val worker = Executors.newSingleThreadExecutor()
  private val generation = AtomicLong(0)
  @Volatile private var invalidated = false
  @Volatile private var observing = 0
  private var signInState: String? = null
  private var signInGeneration = 0L
  private var browserAway = false
  @Volatile private var namespace = ""
  init { context.addLifecycleEventListener(this) }
  override fun getName() = "MobileCodexModule"
  override fun getConstants(): Map<String, Any> = mapOf("available" to linked)
  private external fun nativeStart(root: String, generation: Long): Int
  private external fun nativeSend(message: String): Int
  private external fun nativeStop()

  @Keep fun isCurrent(epoch: Long): Boolean = !invalidated && generation.get() == epoch
  @Keep fun receive(message: String, epoch: Long) {
    if (BuildConfig.DEBUG) {
      try {
        val event = org.json.JSONObject(message)
        if (event.optString("method") == "bridge/failed") android.util.Log.w("MobileCodex", event.optJSONObject("params")?.optString("message")?.take(512) ?: "Native startup failed")
      } catch (_: Exception) {}
    }
    UiThreadUtil.runOnUiThread {
      if (epoch == generation.get() && observing > 0 && context.hasActiveReactInstance())
        context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit("MobileCodexMessage", message)
    }
  }
  @ReactMethod fun addListener(name: String) { observing++ }
  @ReactMethod fun removeListeners(count: Int) { observing = (observing - count).coerceAtLeast(0) }
  @ReactMethod fun start(namespace: String, promise: Promise) {
    if (!linked) { promise.reject("CODEX_UNAVAILABLE", "This build does not include the on-device Codex harness"); return }
    if (!namespace.matches(Regex("[a-f0-9]{64}"))) { promise.reject("CODEX_SCOPE", "Native provider account scope required"); return }
    val epoch = generation.incrementAndGet()
    worker.execute {
      try {
        check(isCurrent(epoch))
        nativeStop()
        this.namespace = namespace
        val root = File(context.noBackupFilesDir, "OnDeviceCodex/$namespace")
        check(root.mkdirs() || root.isDirectory)
        android.system.Os.chmod(root.absolutePath, 448)
        check(nativeStart(root.absolutePath, epoch) == 0)
        promise.resolve(null)
      } catch (error: Exception) {
        if (BuildConfig.DEBUG) android.util.Log.w("MobileCodex", "Native startup failed", error)
        promise.reject("CODEX_START", "Codex could not start")
      }
    }
  }
  @ReactMethod fun send(message: String, promise: Promise) {
    if (!linked || message.toByteArray(Charsets.UTF_8).size > 512 * 1024) { promise.reject("CODEX_INPUT", "Invalid native Codex request"); return }
    val epoch = generation.get()
    worker.execute {
      if (!isCurrent(epoch)) { promise.reject("CODEX_SCOPE", "Native provider account changed"); return@execute }
      try {
        if (nativeSend(MobileProviderProxyModule.prepareCodexMessage(message, namespace)) == 0) promise.resolve(null)
        else promise.reject("CODEX_SEND", "Codex is unavailable or busy")
      } catch (_: Exception) { promise.reject("CODEX_PROVIDER", "The selected native provider is unavailable") }
    }
  }
  @ReactMethod fun openSignIn(address: String, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      try {
        val uri = Uri.parse(address)
        val states = uri.getQueryParameters("state")
        require(address.length <= 16384 && uri.scheme == "https" && uri.host == "auth.openai.com" && uri.port == -1 &&
          uri.userInfo == null && uri.path == "/oauth/authorize" && states.size == 1 && states[0].isNotEmpty() && signInState == null)
        val activity = context.currentActivity ?: error("App is not active")
        require(context.lifecycleState == LifecycleState.RESUMED && !activity.isFinishing && !activity.isDestroyed)
        signInState = states[0]; signInGeneration = generation.get(); browserAway = false
        CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(activity, uri)
        promise.resolve(null)
      } catch (_: Exception) { signInState = null; promise.reject("CODEX_BROWSER", "Unable to open ChatGPT sign-in") }
    }
  }
  @ReactMethod fun finishSignIn(address: String, promise: Promise) {
    try {
      val uri = Uri.parse(address)
      require(uri.scheme == "http" && uri.host == "localhost" && uri.port in listOf(1455, 1457) &&
        uri.path == "/auth/callback" && uri.userInfo == null && uri.fragment == null &&
        uri.getQueryParameters("state") == listOf(signInState) && signInState != null && signInGeneration == generation.get())
    } catch (_: Exception) { promise.reject("CODEX_CALLBACK", "Invalid local OAuth callback"); return }
    worker.execute {
      val connection = URL(address).openConnection() as HttpURLConnection
      try {
        connection.connectTimeout = 15000; connection.readTimeout = 60000; connection.instanceFollowRedirects = false
        check(connection.responseCode in 200..399)
        promise.resolve(null)
      } catch (_: Exception) { promise.reject("CODEX_CALLBACK", "Codex rejected the OAuth callback") }
      finally { connection.disconnect() }
    }
  }
  @ReactMethod fun closeSignIn() {
    UiThreadUtil.runOnUiThread {
      if (signInState == null) return@runOnUiThread
      signInState = null; browserAway = false
      context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP))
    }
  }
  @ReactMethod fun stop() { generation.incrementAndGet(); if (linked) worker.execute { nativeStop() } }
  override fun onHostPause() { if (signInState != null) browserAway = true }
  override fun onHostResume() {
    val state = signInState ?: return
    if (!browserAway) return
    signInState = null; browserAway = false
    if (signInGeneration == generation.get() && observing > 0 && context.hasActiveReactInstance())
      context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit("MobileCodexSignInDismissed", Arguments.createMap().apply { putString("state", state) })
  }
  override fun onHostDestroy() {}
  override fun invalidate() {
    invalidated = true; context.removeLifecycleEventListener(this); signInState = null
    stop(); worker.shutdown(); super.invalidate()
  }
}
