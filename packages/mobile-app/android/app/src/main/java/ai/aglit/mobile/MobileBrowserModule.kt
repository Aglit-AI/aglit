package ai.aglit.mobile

import android.annotation.SuppressLint
import android.graphics.Canvas
import android.util.Base64
import java.io.ByteArrayOutputStream
import com.facebook.react.uimanager.UIManagerHelper
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.webkit.*
import android.widget.FrameLayout
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.webkit.ScriptHandler
import androidx.webkit.WebMessageCompat
import androidx.webkit.JavaScriptReplyProxy
import app.aglit.mobile.AglitVitreHost
import com.facebook.react.bridge.*
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewGroupManager
import com.facebook.react.uimanager.annotations.ReactProp
import com.facebook.react.uimanager.events.RCTEventEmitter
import com.facebook.react.views.view.ReactViewGroup
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.UUID

private fun profileOwners(context: android.content.Context): android.content.SharedPreferences =
  context.getSharedPreferences("aglit.browser-profile-owners.v1", android.content.Context.MODE_PRIVATE)

private fun profileUUID(value: String): Boolean = runCatching {
  UUID.fromString(value).toString().equals(value, ignoreCase = true)
}.getOrDefault(false)
private fun securePageNavigation(raw: String): Boolean = runCatching {
  val url = java.net.URI(raw)
  url.scheme.equals("https", true) && url.host != null && url.rawUserInfo == null
}.getOrDefault(false)

private fun browserAccountOrigin(raw: String?): String? = runCatching {
  val uri = java.net.URI(raw ?: return null)
  if (uri.scheme != "https" || uri.rawUserInfo != null || uri.port !in listOf(-1, 443) ||
      uri.host !in listOf("console.aglit.ai", "console.aglit.app")) return null
  "https://" + uri.host
}.getOrNull()

/** Native storage selector only. The app still owns tool admission and live tab refs. */
class MobileBrowserScope(context: ThemedReactContext) : ReactViewGroup(context) {
  var computerId = ""
    set(value) { field = value; bindOwner(); prepareChildren(this) }
  private fun bindOwner() {
    if (!profileUUID(profileId) || !computerId.matches(Regex("^mobile-[a-f0-9-]{36}$"))) return
    val owners = profileOwners(context)
    if (!owners.contains(profileId)) owners.edit().putString(profileId, computerId).commit()
  }
  var profileId = ""
    set(value) { field = value; if (boundProfile == null && profileUUID(value)) boundProfile = value; bindOwner(); prepareChildren(this) }
  private var boundProfile: String? = null
  val profileReady get() = boundProfile != null && profileId == boundProfile && profileOwners(context).getString(profileId, null) == computerId
  var aglitCookies = "{}"
    set(value) { field = value; prepareChildren(this) }
  var aglitOrigin = ""
  var linuxHandle = ""
  private fun linuxModule() = (context as? com.facebook.react.uimanager.ThemedReactContext)
    ?.getNativeModule("MobileLinuxModule") as? MobileLinuxModule
  fun linuxOrigin() = if (profileReady) linuxModule()?.previewOrigin(linuxHandle, computerId) else null
  fun linuxCookie() = if (profileReady) linuxModule()?.previewCookie(linuxHandle, computerId) else null
  fun allowsLinux(raw: String): Boolean = runCatching {
    val uri = java.net.URI(raw)
    val origin = linuxOrigin() ?: return false
    uri.scheme == "http" && uri.host == "127.0.0.1" && uri.rawUserInfo == null &&
      "http://127.0.0.1:${uri.port}" == origin
  }.getOrDefault(false)

  private fun prepareChildren(group: ViewGroup) {
    for (i in 0 until group.childCount) {
      val child = group.getChildAt(i)
      if (child is MobileBrowserView) child.prepareBrowser()
      else if (child is ViewGroup) prepareChildren(child)
    }
  }
  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    super.onLayout(changed, l, t, r, b); prepareChildren(this)
  }
}

@SuppressLint("SetJavaScriptEnabled", "RequiresFeature")
class MobileBrowserView(private val react: ThemedReactContext) : FrameLayout(react) {
  companion object {
    private val tabs = mutableMapOf<String, WeakReference<MobileBrowserView>>()
    fun tab(id: String): MobileBrowserView {
      val view = tabs[id]?.get() ?: error("Browser tab is closed")
      check(view.web != null && view.scope()?.profileReady == true && view.scope() === view.boundScope) { "Browser tab belongs to another computer" }
      return view
    }
    fun accountBridgeSupported() = supported() && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
    private val deletedProfiles = mutableSetOf<String>()
    fun deleteProfiles(ids: Set<String>) {
      deletedProfiles.addAll(ids)
      tabs.values.mapNotNull { it.get() }.filter { it.boundScope?.profileId in ids }.forEach { it.dispose() }
    }
    fun supported() = Build.VERSION.SDK_INT >= 26 && WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE) && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
  }
  var tabId = ""
    set(value) { if (tabs[field]?.get() === this) tabs.remove(field); field = value; register() }
  private val accountViewId = UUID.randomUUID().toString()
  private var accountBridgeRaw = ""
  private var installedAccountBridge = ""
  private var accountScopeId = ""
  private var accountOrigin = ""
  private var accountDocument = ""
  private var accountPageGeneration = 0L
  private var accountScript: ScriptHandler? = null
  private var accountListener = false
  fun configureAccountBridge(value: String?) {
    accountBridgeRaw = value.orEmpty()
    installAccountBridge()
  }
  private fun removeAccountBridge(view: WebView) {
    accountScript?.remove(); accountScript = null
    if (accountListener) WebViewCompat.removeWebMessageListener(view, "aglitNativeAccount")
    accountListener = false; accountDocument = ""; accountPageGeneration++
    accountScopeId = ""; accountOrigin = ""; installedAccountBridge = ""
  }
  private fun installAccountBridge() {
    val view = web ?: return
    val owner = scope()?.takeIf { it.profileReady && it === boundScope } ?: return
    if (accountBridgeRaw == installedAccountBridge) return
    removeAccountBridge(view)
    if (accountBridgeRaw.isEmpty() || !accountBridgeSupported()) return
    runCatching {
      check(accountBridgeRaw.length <= 400000)
      val config = JSONObject(accountBridgeRaw)
      check(config.keys().asSequence().toSet() == setOf("origin", "scope_id", "script"))
      val origin = browserAccountOrigin(config.getString("origin"))
      check(origin != null && origin == browserAccountOrigin(owner.aglitOrigin))
      val scopeId = config.getString("scope_id")
      check(scopeId.matches(Regex("[A-Za-z0-9-]{1,128}")))
      val script = config.getString("script")
      check(script.length <= 300000)
      accountOrigin = origin; accountScopeId = scopeId
      WebViewCompat.addWebMessageListener(view, "aglitNativeAccount", setOf(origin),
        object : WebViewCompat.WebMessageListener {
          override fun onPostMessage(v: WebView, message: WebMessageCompat, sourceOrigin: Uri,
            isMainFrame: Boolean, replyProxy: JavaScriptReplyProxy) {
            if (disposed || !isMainFrame || web !== v || scope() !== owner || !owner.profileReady ||
                browserAccountOrigin(sourceOrigin.toString()) != accountOrigin ||
                browserAccountOrigin(v.url) != accountOrigin) return
            val raw = runCatching { message.data }.getOrNull() ?: return
            if (raw.length > 13 * 1024 * 1024) return
            val envelope = runCatching { JSONObject(raw) }.getOrNull() ?: return
            if (envelope.optInt("version") != 1 || envelope.optString("scope_id") != accountScopeId) return
            val document = envelope.optString("document_id")
            if (!document.matches(Regex("[a-f0-9]{32}"))) return
            val hello = envelope.optJSONObject("message")?.optString("type") == "browserAccountHello"
            if (accountDocument.isEmpty() && hello) accountDocument = document
            if (accountDocument != document) return
            val data = Arguments.createMap().apply {
              putString("tab_id", tabId); putString("view_id", accountViewId)
              putDouble("page_generation", accountPageGeneration.toDouble())
              putString("origin", accountOrigin); putString("url", v.url.orEmpty()); putString("data", raw)
            }
            react.getJSModule(RCTEventEmitter::class.java).receiveEvent(id, "topAccountMessage", data)
          }
        })
      accountListener = true
      accountScript = WebViewCompat.addDocumentStartJavaScript(view, script, setOf(origin))
      installedAccountBridge = accountBridgeRaw
      if (browserAccountOrigin(view.url) == origin) view.evaluateJavascript(script, null)
    }.onFailure { removeAccountBridge(view) }
  }
  fun replyAccount(scopeId: String, viewId: String, generation: Double, document: String, script: String, promise: Promise) {
    val view = web ?: error("Browser tab closed")
    check(!disposed && scope() === boundScope && boundScope?.profileReady == true &&
      accountScopeId == scopeId && accountViewId == viewId && accountPageGeneration.toDouble() == generation &&
      accountDocument == document && document.matches(Regex("[a-f0-9]{32}")) &&
      browserAccountOrigin(view.url) == accountOrigin &&
      browserAccountOrigin(boundScope?.aglitOrigin) == accountOrigin && script.length <= 13 * 1024 * 1024) { "Native browser document changed" }
    val guarded = "if(location.origin===" + JSONObject.quote(accountOrigin) +
      "&&window.__AGLIT_BROWSER_NATIVE_DOCUMENT__===" + JSONObject.quote(document) + "){" + script + "}"
    view.evaluateJavascript(guarded) { promise.resolve(null) }
  }
  private var boundScope: MobileBrowserScope? = null
  private var web: WebView? = null
  private var host: AglitVitreHost? = null
  private var error = ""
  private var failedURL: String? = null
  private var loading = false
  private var progress = 0.0
  private var disposed = false
  private val calls = mutableMapOf<String, Long>()
  private val queued = mutableSetOf<String>()
  private val callLeases = mutableMapOf<String, String>()
  private val leaseSubscriptions = mutableMapOf<String, () -> Unit>()
  private fun clearCallLease(id: String) { callLeases.remove(id); leaseSubscriptions.remove(id)?.invoke() }
  private fun activeLease(id: String): Boolean =
    (react.getNativeModule("MobileComputerExecutionModule") as? MobileComputerExecutionModule)?.isLeaseActive(id) == true
  private var seededCookies: String? = null
  private fun scope(): MobileBrowserScope? {
    var ancestor = parent
    while (ancestor is View) { if (ancestor is MobileBrowserScope) return ancestor; ancestor = ancestor.parent }
    return null
  }
  private fun register() {
    if (web == null || disposed) return
    tabs.entries.removeAll { it.value.get() == null }
    if (tabs[tabId]?.get() === this) { changed(); return }
    if (!tabId.startsWith("tab-") || !profileUUID(tabId.removePrefix("tab-")) || tabs.containsKey(tabId) || tabs.size >= 8) {
      error = "Browser tab registration unavailable"; changed(); return
    }
    tabs[tabId] = WeakReference(this); changed()
  }
  fun prepareBrowser() {
    val owner = scope()?.takeIf { it.profileReady && it.profileId !in deletedProfiles } ?: return
    if (disposed) return
    if (web != null) {
      if (boundScope !== owner) { if (tabs[tabId]?.get() === this) tabs.remove(tabId); error = "Browser tab scope changed"; changed() }
      installAccountBridge(); return
    }
    if (!supported()) { error = "Update Android System WebView to open this browser with separate profiles."; changed(); return }
    var candidate: WebView? = null
    try {
      val view = WebView(react); candidate = view
      // Must precede settings, clients, cookie access and page loads.
      WebViewCompat.setProfile(view, "aglit-" + owner.profileId)
      view.settings.apply {
        javaScriptEnabled = true; domStorageEnabled = true
        allowFileAccess = false; allowContentAccess = false
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        javaScriptCanOpenWindowsAutomatically = false; setSupportMultipleWindows(false)
        mediaPlaybackRequiresUserGesture = true
      }
      boundScope = owner; web = view
      installAccountBridge()
      host = AglitVitreHost(view) { raw ->
        val payload = JSONObject(raw).put("tabId", tabId).put("website", Uri.parse(view.url ?: "").host ?: "this website")
        react.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit("MobileVitreApproval", payload.toString())
      }
      // Preserve Vitre's load callbacks: its navigate RPC waits on this client.
      val delegate = view.webViewClient
      view.webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean {
          val url = request.url.toString()
          val inline = !request.isForMainFrame && (url == "about:blank" || url == "about:srcdoc" || request.url.scheme in listOf("data", "blob"))
          if (owner.allowsLinux(url)) return false
          if (!securePageNavigation(url) && !inline) return true
          return if (inline) false else delegate.shouldOverrideUrlLoading(v, request)
        }
        override fun shouldInterceptRequest(v: WebView, request: WebResourceRequest): WebResourceResponse? = delegate.shouldInterceptRequest(v, request)
        override fun onPageStarted(v: WebView, url: String?, favicon: Bitmap?) {
          accountPageGeneration++; accountDocument = ""
          error = ""; failedURL = null; loading = true
          delegate.onPageStarted(v, url, favicon); changed()
        }
        override fun onPageFinished(v: WebView, url: String?) {
          loading = false; delegate.onPageFinished(v, url)
          WebViewCompat.getProfile(v).cookieManager.flush(); changed(finished = error.isEmpty())
        }
        override fun onReceivedError(v: WebView, request: WebResourceRequest, failure: WebResourceError) {
          delegate.onReceivedError(v, request, failure)
          if (request.isForMainFrame) { error = failure.description.toString(); failedURL = request.url.toString(); loading = false; changed() }
        }
        override fun onReceivedSslError(v: WebView, handler: SslErrorHandler, failure: SslError) {
          handler.cancel(); error = "A secure connection to this website could not be established."; loading = false; changed()
        }
        override fun onRenderProcessGone(v: WebView, detail: RenderProcessGoneDetail): Boolean {
          dispose(); error = "This browser tab stopped. Close it and open a new tab."; changed(); return true
        }
      }
      view.webChromeClient = object : WebChromeClient() {
        override fun onProgressChanged(v: WebView, value: Int) { progress = value / 100.0; changed() }
        override fun onReceivedTitle(v: WebView, title: String?) { changed() }
      }
      addView(view, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)); register()
    } catch (failure: Exception) {
      host?.close(); host = null; web = null; candidate?.destroy()
      error = failure.message ?: "Browser unavailable"; changed()
    }
  }
  override fun onAttachedToWindow() { super.onAttachedToWindow(); prepareBrowser() }
  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) { super.onSizeChanged(w, h, oldw, oldh); prepareBrowser() }
  private fun changed(finished: Boolean = false) {
    if (id == View.NO_ID) return
    val v = web
    val data = Arguments.createMap().apply {
      putString("tabId", tabId); putBoolean("ready", tabs[tabId]?.get() === this@MobileBrowserView && scope() === boundScope && boundScope?.profileReady == true && v != null)
      putString("url", failedURL ?: v?.url?.takeUnless { it == "about:blank" } ?: ""); putString("title", v?.title ?: ""); putString("error", error)
      putBoolean("loading", loading); putDouble("progress", progress); putBoolean("canGoBack", v?.canGoBack() ?: false); putBoolean("canGoForward", v?.canGoForward() ?: false); putBoolean("finished", finished)
    }
    react.getJSModule(RCTEventEmitter::class.java).receiveEvent(id, "topChange", data)
  }
  private fun afterCookies(promise: Promise, onFailure: () -> Unit = {}, action: () -> Unit) {
    val v = web ?: error("Browser unavailable"); val owner = boundScope ?: error("Browser unavailable")
    check(scope() === owner && owner.profileReady)
    val raw = owner.aglitCookies
    val origin = owner.aglitOrigin
    if (origin !in listOf("https://console.aglit.ai", "https://console.aglit.app")) { action(); return }
    val seedKey = origin + raw
    if (seededCookies == seedKey) { action(); return }
    val values = runCatching { JSONObject(raw) }.getOrElse { JSONObject() }
    val manager = WebViewCompat.getProfile(v).cookieManager
    val names = listOf("aglit_access_token", "aglit_session_id", "aglit_public_chat_session", "aglit_csrf_token")
    var pending = names.size
    names.forEach { name ->
      val value = Uri.encode(values.optString(name, ""))
      manager.setCookie("$origin/", "$name=$value; Path=/; Secure; SameSite=Lax" + if (value.isEmpty()) "; Max-Age=0" else "") {
        pending--
        if (pending == 0) {
          manager.flush()
          if (!disposed && web === v && scope() === owner && owner.profileReady && owner.aglitCookies == raw && owner.aglitOrigin == origin) { seededCookies = seedKey; action() }
          else { onFailure(); promise.reject("browser", "Browser profile changed or tab closed") }
        }
      }
    }
  }
  fun navigate(address: String, promise: Promise) {
    require(securePageNavigation(address)) { "Enter an HTTPS website address" }
    afterCookies(promise) { runCatching { tab(tabId); web!!.loadUrl(address); promise.resolve(null) }.onFailure { promise.reject("browser", it.message, it) } }
  }
  fun loopback(address: String, promise: Promise) {
    val owner = scope() ?: error("Browser unavailable")
    check(owner === boundScope && owner.allowsLinux(address)) { "Owned Linux preview required" }
    val cookie = owner.linuxCookie() ?: error("Linux computer closed")
    val view = web ?: error("Browser unavailable")
    WebViewCompat.getProfile(view).cookieManager.setCookie(owner.linuxOrigin()!!,
      "${cookie.first}=${cookie.second}; Path=/; HttpOnly; SameSite=Strict") { accepted ->
      if (!accepted || scope() !== owner || !owner.allowsLinux(address) || disposed) {
        promise.reject("browser", "Linux preview capability changed")
      } else { view.loadUrl(address); promise.resolve(null) }
    }
  }
  fun navigation(operation: String) {
    val v = web ?: error("Browser unavailable")
    when (operation) {
      "back" -> if (v.canGoBack()) v.goBack()
      "forward" -> if (v.canGoForward()) v.goForward()
      "reload" -> v.reload()
      "stop" -> { v.stopLoading(); loading = false; changed() }
      else -> error("Unknown browser control")
    }
  }
  fun exchange(id: String, message: String, promise: Promise, lease: String? = null) {
    require(id.length in 1..128 && message.length <= 512000 && calls.size + queued.size < 16 && !calls.containsKey(id) && queued.add(id))
    try {
      if (lease != null) {
        callLeases[id] = lease
        leaseSubscriptions[id] = (react.getNativeModule("MobileComputerExecutionModule") as? MobileComputerExecutionModule)!!.observeLeaseEnd(lease) { cancel(id) }
      }
      afterCookies(promise, { queued.remove(id); clearCallLease(id) }) {
      if (!queued.remove(id)) { clearCallLease(id); promise.reject("browser", "Browser action cancelled"); return@afterCookies }
      val current = host
      if (disposed || current == null || runCatching { tab(tabId) === this }.getOrDefault(false).not()) { clearCallLease(id); promise.reject("browser", "Browser tab closed"); return@afterCookies }
      if (lease != null && !activeLease(lease)) { clearCallLease(id); promise.reject("browser", "Computer work lease ended"); return@afterCookies }
      if (lease == null && react.lifecycleState != com.facebook.react.common.LifecycleState.RESUMED) { promise.reject("browser", "Return to Aglit to continue browser work"); return@afterCookies }
      var completed = false
      val call = current.exchange(message, id, {
        !disposed && (if (lease != null) activeLease(lease) else react.lifecycleState == com.facebook.react.common.LifecycleState.RESUMED)
      }) { result, failure ->
        completed = true; calls.remove(id); clearCallLease(id)
        if (failure != null) promise.reject("browser", failure) else promise.resolve(result)
      }
      if (!completed) calls[id] = call
    } } catch (failure: Exception) { queued.remove(id); clearCallLease(id); throw failure }
  }
  fun cancel(id: String) { queued.remove(id); clearCallLease(id); calls.remove(id)?.let { host?.cancel(it) } }
  fun approve(id: Long, allow: Boolean) {
    val nativeCall = host?.approvalCall(id)
    val call = calls.entries.firstOrNull { it.value == nativeCall }?.key
    val liveCall = call != null && !disposed
    val foreground = react.lifecycleState == com.facebook.react.common.LifecycleState.RESUMED
    val leased = call?.let { callLeases[it] }?.let { activeLease(it) } == true
    host?.answerApproval(id, allow && liveCall && (foreground || leased))
  }
  fun dispose() {
    disposed = true
    if (tabs[tabId]?.get() === this) tabs.remove(tabId)
    host?.close(); host = null; calls.clear(); queued.clear()
    leaseSubscriptions.keys.toList().forEach { clearCallLease(it) }; callLeases.clear()
    web?.let { view -> removeAccountBridge(view); view.stopLoading(); WebViewCompat.getProfile(view).cookieManager.flush(); removeView(view); view.destroy() }; web = null
  }
}

class MobileBrowserScopeManager : ViewGroupManager<MobileBrowserScope>() {
  override fun getName() = "MobileBrowserScope"
  override fun createViewInstance(context: ThemedReactContext) = MobileBrowserScope(context)
  @ReactProp(name = "computerId") fun computer(view: MobileBrowserScope, value: String?) { view.computerId = value.orEmpty() }
  @ReactProp(name = "profileId") fun profile(view: MobileBrowserScope, value: String?) { view.profileId = value.orEmpty() }
  @ReactProp(name = "aglitCookies") fun cookies(view: MobileBrowserScope, value: String?) { view.aglitCookies = value ?: "{}" }
  @ReactProp(name = "aglitOrigin") fun origin(view: MobileBrowserScope, value: String?) { view.aglitOrigin = value.orEmpty() }
  @ReactProp(name = "linuxHandle") fun linux(view: MobileBrowserScope, value: String?) { view.linuxHandle = value.orEmpty() }
}
class MobileBrowserViewManager : SimpleViewManager<MobileBrowserView>() {
  override fun getName() = "MobileBrowserView"
  override fun createViewInstance(context: ThemedReactContext) = MobileBrowserView(context)
  @ReactProp(name = "tabId") fun tab(view: MobileBrowserView, value: String?) { view.tabId = value.orEmpty() }
  @ReactProp(name = "accountBridge") fun account(view: MobileBrowserView, value: String?) { view.configureAccountBridge(value) }
  override fun onDropViewInstance(view: MobileBrowserView) { view.dispose(); super.onDropViewInstance(view) }
  override fun getExportedCustomBubblingEventTypeConstants(): MutableMap<String, Any> = mutableMapOf("topChange" to mapOf("phasedRegistrationNames" to mapOf("bubbled" to "onChange", "captured" to "onChangeCapture")), "topAccountMessage" to mapOf("phasedRegistrationNames" to mapOf("bubbled" to "onAccountMessage", "captured" to "onAccountMessageCapture")))
}
class MobileBrowserModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "MobileBrowserModule"
  override fun getConstants(): MutableMap<String, Any> = mutableMapOf("available" to true, "renderAvailable" to true, "mcpAvailable" to true, "persistentProfiles" to true, "accountSessionBridgeAvailable" to MobileBrowserView.accountBridgeSupported())
  private fun action(id: String, promise: Promise, block: (MobileBrowserView) -> Unit) {
    UiThreadUtil.runOnUiThread {
      try { block(MobileBrowserView.tab(id)) } catch (failure: Exception) { promise.reject("browser", failure.message, failure) }
    }
  }
  @ReactMethod fun replyAccountForTab(id: String, scopeId: String, viewId: String, generation: Double,
    document: String, script: String, promise: Promise) = action(id, promise) { it.replyAccount(scopeId, viewId, generation, document, script, promise) }
  @ReactMethod fun snapshotDesktopThumbnail(viewTag: Int, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      var bitmap: Bitmap? = null
      try {
        check(reactApplicationContext.lifecycleState == com.facebook.react.common.LifecycleState.RESUMED) { "Return to Aglit to capture this desktop" }
        val view = UIManagerHelper.getUIManagerForReactTag(reactApplicationContext, viewTag)?.resolveView(viewTag)
        check(view != null && view.isAttachedToWindow && view.width > 1 && view.height > 1) { "A laid-out native desktop is required" }
        val scale = minOf(1f, 256f / maxOf(view.width, view.height))
        val width = maxOf(1, (view.width * scale).toInt())
        val height = maxOf(1, (view.height * scale).toInt())
        val image = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888); bitmap = image
        val canvas = Canvas(image); canvas.scale(scale, scale); view.draw(canvas)
        val bytes = ByteArrayOutputStream()
        image.compress(Bitmap.CompressFormat.JPEG, 70, bytes)
        if (bytes.size() > 24576) { bytes.reset(); image.compress(Bitmap.CompressFormat.JPEG, 40, bytes) }
        check(bytes.size() in 1..24576) { "Employee thumbnail exceeded its bounds" }
        promise.resolve(Arguments.createMap().apply {
          putString("base64", Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP))
          putString("mimeType", "image/jpeg"); putInt("width", width); putInt("height", height)
        })
      } catch (failure: Exception) { promise.reject("snapshot", failure.message, failure) }
      finally { bitmap?.recycle() }
    }
  }
  @ReactMethod fun deleteProfiles(computer: String, identifiers: ReadableArray, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      try {
        check(identifiers.size() <= 64) { "Owned browser profiles required" }
        val ids = (0 until identifiers.size()).map { identifiers.getString(it) ?: "" }.toSet()
        check(computer.matches(Regex("^mobile-[a-f0-9-]{36}$")) && ids.all { profileUUID(it) && (profileOwners(reactApplicationContext).getString(it, null) == null || profileOwners(reactApplicationContext).getString(it, null) == computer) } && MobileBrowserView.supported()) { "Owned browser profiles required" }
        MobileBrowserView.deleteProfiles(ids)
        val store = ProfileStore.getInstance()
        ids.forEach { id ->
          val name = "aglit-" + id
          if (store.allProfileNames.contains(name)) {
            check(profileOwners(reactApplicationContext).getString(id, null) == computer) { "Open this employee's browser once to verify its profile before deletion" }
            check(store.deleteProfile(name)) { "Browser profile deletion did not finish" }
          }
          profileOwners(reactApplicationContext).edit().remove(id).commit()
        }
        promise.resolve(null)
      } catch (failure: Exception) { promise.reject("browser", failure.message, failure) }
    }
  }
  @ReactMethod fun navigateForTab(id: String, address: String, promise: Promise) = action(id, promise) { it.navigate(address, promise) }
  @ReactMethod fun navigationForTab(id: String, operation: String, promise: Promise) = action(id, promise) { it.navigation(operation); promise.resolve(null) }
  @ReactMethod fun backForTab(id: String, promise: Promise) = action(id, promise) { it.navigation("back"); promise.resolve(null) }
  @ReactMethod fun exchangeForTab(id: String, call: String, message: String, promise: Promise) = action(id, promise) { it.exchange(call, message, promise) }
  @ReactMethod fun exchangeForTabWithLease(id: String, call: String, message: String, lease: String, promise: Promise) = action(id, promise) {
    check((reactApplicationContext.getNativeModule("MobileComputerExecutionModule") as? MobileComputerExecutionModule)?.isLeaseActive(lease) == true) { "Computer work lease ended" }
    it.exchange(call, message, promise, lease)
  }
  @ReactMethod fun cancelForTab(id: String, call: String) { UiThreadUtil.runOnUiThread { runCatching { MobileBrowserView.tab(id).cancel(call) } } }
  @ReactMethod fun approveForTab(id: String, request: Double, allow: Boolean) { UiThreadUtil.runOnUiThread { runCatching { MobileBrowserView.tab(id).approve(request.toLong(), allow) } } }
  @ReactMethod fun loopbackForTab(id: String, address: String, promise: Promise) = action(id, promise) { it.loopback(address, promise) }
  @ReactMethod fun previewForTab(id: String, message: String, promise: Promise) { promise.reject("unavailable", "Workspace website previews are not available in this Android build") }
  @ReactMethod fun addListener(name: String) {}
  @ReactMethod fun removeListeners(count: Double) {}
}
