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

// The JNI library links the Go provider runtime. On an x86 Android native
// bridge its ARM initializer can raise SIGILL before loadLibrary returns.
// Decide once, before either React module can load it. Other modules, including
// AndroidKeyStore identity and the remote WebView, remain available.
internal object MobileNativeEngine {
  private const val library = "aglit_mobile_codex_jni"
  private val x86 = setOf("x86_64", "x86", "i686", "amd64")
  private fun translated(): Boolean {
    val preferred = android.os.Build.SUPPORTED_ABIS.firstOrNull()
    val host = android.system.Os.uname().machine
    if (preferred !in x86 && host !in x86) return false
    // Both APK-contained and extracted libraries have an ABI directory.
    // On x86, only load when the selected library is also native x86.
    val loader = MobileNativeEngine::class.java.classLoader as? dalvik.system.BaseDexClassLoader
    val selected = loader?.findLibrary(library)?.let { File(it).parentFile?.name }
    return selected !in x86
  }

  val linked = try {
    if (translated()) {
      android.util.Log.w("MobileCodex", "On-device engine requires a native ABI build")
      false
    } else {
      System.loadLibrary(library)
      true
    }
  } catch (error: UnsatisfiedLinkError) {
    android.util.Log.w("MobileCodex", "Native engine library unavailable", error)
    false
  }
}

/** App-private transport only. The embedded upstream engine owns OAuth, tokens and inference. */
@Keep class MobileCodexModule(private val context: ReactApplicationContext) :
  ReactContextBaseJavaModule(context), LifecycleEventListener {
  private val linked = MobileNativeEngine.linked
  private val worker = Executors.newSingleThreadExecutor()
  private val signInBrowser = MobileSignInBrowser()
  private val generation = AtomicLong(0)
  @Volatile private var invalidated = false
  @Volatile private var observing = 0
  private var signInState: String? = null
  private var signInGeneration = 0L
  private var browserAway = false
  @Volatile private var namespace = ""
  init { context.addLifecycleEventListener(this) }
  override fun getName() = "MobileCodexModule"
  override fun getConstants(): Map<String, Any> = if (linked) {
    mapOf("available" to true, "nativeMemoryWorkflow" to 2)
  } else {
    mapOf("available" to false)
  }
  private external fun nativeStart(root: String, generation: Long, proxyPort: Int): Int
  private external fun nativeSend(message: String): Int
  private external fun nativeMemoryRequest(root: String, request: String): String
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
        check(nativeStart(root.absolutePath, epoch, MobileProviderProxyModule.codexPort(namespace)) == 0)
        promise.resolve(null)
      } catch (error: Exception) {
        if (BuildConfig.DEBUG) android.util.Log.w("MobileCodex", "Native startup failed", error)
        promise.reject("CODEX_START", "Codex could not start")
      }
    }
  }
  private fun accountHome(namespace: String): File {
    require(namespace.matches(Regex("[a-f0-9]{64}")) && namespace == this.namespace)
    return File(context.noBackupFilesDir.canonicalFile, "OnDeviceCodex/$namespace/codex")
  }
  private fun privateAccountBytes(file: File): ByteArray {
    require(file.canonicalFile == file.absoluteFile && file.length() in 1..65536)
    val stat = android.system.Os.lstat(file.absolutePath)
    require(android.system.OsConstants.S_ISREG(stat.st_mode) && stat.st_uid == android.os.Process.myUid() && (stat.st_mode and 63) == 0)
    return file.readBytes()
  }
  private fun accountIdentity(bytes: ByteArray): Pair<String, String> {
    val tokens = org.json.JSONObject(String(bytes, Charsets.UTF_8)).getJSONObject("tokens")
    val account = tokens.getString("account_id"); require(account.length in 1..256)
    val id = java.security.MessageDigest.getInstance("SHA-256").digest(account.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it.toInt() and 255) }
    var label = "ChatGPT account ${id.take(8)}"
    try {
      val parts = tokens.getString("id_token").split('.'); require(parts.size == 3 && parts[1].length <= 32768)
      val claims = org.json.JSONObject(String(android.util.Base64.decode(parts[1], android.util.Base64.URL_SAFE), Charsets.UTF_8))
      claims.optString("email").takeIf { it.length in 1..256 }?.let { label = it }
    } catch (_: Exception) { /* Account labels never authorize access. */ }
    return id to label
  }
  private fun saveAccountBytes(bytes: ByteArray, file: File) {
    if (file.exists()) privateAccountBytes(file)
    val temporary = File.createTempFile("account-", ".incoming", file.parentFile)
    try {
      android.system.Os.chmod(temporary.absolutePath, 384)
      java.io.FileOutputStream(temporary).use { it.write(bytes); it.fd.sync() }
      check(temporary.renameTo(file))
    } finally { temporary.delete() }
  }
  private fun rememberCurrentAccount(home: File): String? {
    val auth = File(home, "auth.json"); if (!auth.exists()) return null
    val bytes = privateAccountBytes(auth); val identity = accountIdentity(bytes)
    val directory = File(home, "saved-accounts"); require(directory.mkdirs() || directory.isDirectory)
    require(directory.canonicalFile == directory.absoluteFile)
    android.system.Os.chmod(directory.absolutePath, 448)
    saveAccountBytes(bytes, File(directory, "${identity.first}.json")); return identity.first
  }
  @ReactMethod fun accounts(namespace: String, promise: Promise) {
    worker.execute {
      try {
        val home = accountHome(namespace); val selected = rememberCurrentAccount(home)
        val files = File(home, "saved-accounts").listFiles() ?: emptyArray(); require(files.size <= 32)
        promise.resolve(Arguments.createArray().apply {
          files.forEach { file ->
            val identity = accountIdentity(privateAccountBytes(file)); require(file.name == "${identity.first}.json")
            pushMap(Arguments.createMap().apply { putString("id", identity.first); putString("label", identity.second); putBoolean("selected", identity.first == selected) })
          }
        })
      } catch (_: Exception) { promise.reject("CODEX_ACCOUNTS", "Stored ChatGPT accounts are unavailable") }
    }
  }
  @ReactMethod fun selectAccount(namespace: String, id: String, promise: Promise) {
    if (!linked) { promise.reject("CODEX_UNAVAILABLE", "On-device Codex is unavailable"); return }
    worker.execute {
      try {
        val home = accountHome(namespace); require(id.matches(Regex("[a-f0-9]{64}")))
        rememberCurrentAccount(home)
        val bytes = privateAccountBytes(File(home, "saved-accounts/$id.json")); require(accountIdentity(bytes).first == id)
        nativeStop(); saveAccountBytes(bytes, File(home, "auth.json")); promise.resolve(null)
      } catch (_: Exception) { promise.reject("CODEX_ACCOUNT", "The selected ChatGPT account is unavailable") }
    }
  }
  @ReactMethod fun memoryRequest(namespace: String, request: String, promise: Promise) {
    if (!linked || !namespace.matches(Regex("[a-f0-9]{64}")) || namespace != this.namespace ||
      request.toByteArray(Charsets.UTF_8).size > 131072) {
      promise.reject("CODEX_SCOPE", "Original native memory scope required"); return
    }
    val epoch = generation.get()
    worker.execute {
      try {
        val home = accountHome(namespace)
        check(isCurrent(epoch) && home.canonicalFile == home.absoluteFile)
        val response = nativeMemoryRequest(home.absolutePath, request)
        check(response.toByteArray(Charsets.UTF_8).size <= 16777216 &&
          org.json.JSONObject(response).getInt("version") == 1 &&
          isCurrent(epoch) && namespace == this.namespace)
        promise.resolve(response)
      } catch (_: Exception) { promise.reject("CODEX_MEMORIES", "Native memories are unavailable") }
    }
  }

  @ReactMethod fun writeMemory(namespace: String, name: String, text: String, expectedText: String, promise: Promise) {
    val names = setOf("memories/memory_summary.md", "memories/MEMORY.md", "memories_v2/memory_summary.md", "memories_v2/MEMORY.md")
    if (!namespace.matches(Regex("[a-f0-9]{64}")) || namespace != this.namespace || name !in names ||
      text.toByteArray(Charsets.UTF_8).size > 131072 || expectedText.toByteArray(Charsets.UTF_8).size > 131072) {
      promise.reject("CODEX_SCOPE", "Original native memory required"); return
    }
    val epoch = generation.get()
    worker.execute {
      try {
        val home = File(context.noBackupFilesDir, "OnDeviceCodex/$namespace/codex")
        val file = File(home, name)
        check(home.canonicalFile == home.absoluteFile && file.canonicalFile == file.absoluteFile && file.isFile && file.length() <= 131072)
        val bytes = file.inputStream().use { input ->
          val buffer = ByteArray(131073)
          var count = 0
          while (count < buffer.size) {
            val read = input.read(buffer, count, buffer.size - count)
            if (read < 0) break
            check(read > 0); count += read
          }
          buffer.copyOf(count)
        }; check(bytes.size <= 131072)
        val before = Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes)).toString()
        check(before == expectedText && epoch == generation.get() && namespace == this.namespace)
        val atomic = android.util.AtomicFile(file)
        val output = atomic.startWrite()
        try { output.write(text.toByteArray(Charsets.UTF_8)); atomic.finishWrite(output) }
        catch (error: Exception) { atomic.failWrite(output); throw error }
        check(epoch == generation.get() && namespace == this.namespace)
        promise.resolve(null)
      } catch (_: Exception) { promise.reject("CODEX_MEMORIES", "Memory changed or could not be saved. Refresh before retrying.") }
    }
  }

  @ReactMethod fun readMemories(namespace: String, promise: Promise) {
    if (!namespace.matches(Regex("[a-f0-9]{64}")) || namespace != this.namespace) { promise.reject("CODEX_SCOPE", "Original native account required"); return }
    val epoch = generation.get()
    worker.execute {
      try {
        val home = File(context.noBackupFilesDir, "OnDeviceCodex/$namespace/codex")
        check(home.canonicalFile == home.absoluteFile)
        val documents = Arguments.createArray()
        for (directory in listOf("memories", "memories_v2")) for (name in listOf("memory_summary.md", "MEMORY.md")) {
          val relative = "$directory/$name"; val file = File(home, relative)
          if (!file.exists()) continue
          check(file.canonicalFile == file.absoluteFile && file.isFile && file.length() <= 131072)
          val bytes = file.inputStream().use { input ->
            val output = java.io.ByteArrayOutputStream(); val chunk = ByteArray(8192)
            while (true) { val count = input.read(chunk); if (count < 0) break; check(output.size() + count <= 131072); output.write(chunk, 0, count) }
            output.toByteArray()
          }
          val text = Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes)).toString()
          if (text.isNotBlank()) documents.pushMap(Arguments.createMap().apply { putString("name", relative); putString("text", text) })
        }
        check(epoch == generation.get() && namespace == this.namespace)
        promise.resolve(Arguments.createMap().apply { putString("status", if (documents.size() == 0) "empty" else "available"); putArray("documents", documents) })
      } catch (_: Exception) { promise.reject("CODEX_MEMORIES", "Native memories could not be read") }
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
        signInBrowser.launch(activity, uri, { promise.resolve(null) }, {
          signInState = null
          promise.reject("CODEX_BROWSER", "Unable to open ChatGPT sign-in")
        })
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
      signInBrowser.close()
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
    signInBrowser.close()
    signInState = null; browserAway = false
    if (signInGeneration == generation.get() && observing > 0 && context.hasActiveReactInstance())
      context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit("MobileCodexSignInDismissed", Arguments.createMap().apply { putString("state", state) })
  }
  override fun onHostDestroy() {}
  override fun invalidate() {
    UiThreadUtil.runOnUiThread { signInBrowser.close() }
    invalidated = true; context.removeLifecycleEventListener(this); signInState = null
    stop(); worker.shutdown(); super.invalidate()
  }
}
