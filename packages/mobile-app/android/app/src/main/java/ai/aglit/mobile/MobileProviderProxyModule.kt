package ai.aglit.mobile

import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import androidx.annotation.Keep
import com.facebook.react.bridge.*
import com.facebook.react.common.LifecycleState
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URL
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong

/** Credentials and the loopback bearer stay native; JS receives only the account's model catalog. */
@Keep class MobileProviderProxyModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private val signInBrowser = MobileSignInBrowser()
  private data class Lease(val namespace: String, val provider: String, val nonce: String, val handle: String, val owner: String, val port: Int)
  companion object {
    private val projectWorker = Executors.newSingleThreadExecutor()
    private val worker = Executors.newSingleThreadExecutor()
    private val poolReader = Executors.newSingleThreadExecutor()
    private val poolWriter = Executors.newSingleThreadExecutor()
    private val ownership = Any()
    private var lease: Lease? = null
    private val channels = mapOf("claude" to "claude", "grok" to "xai", "muse" to "meta")
    private val routes = mapOf("claude" to "anthropic-auth-url", "grok" to "xai-auth-url", "muse" to "meta-auth-url")
    private val hosts = mapOf("claude" to setOf("claude.ai", "platform.claude.com", "console.anthropic.com"),
      "grok" to setOf("auth.x.ai", "accounts.x.ai"), "muse" to setOf("auth.meta.com", "www.meta.com", "meta.com"))
    private fun live(current: Lease) = synchronized(ownership) { check(lease?.handle == current.handle && lease!!.port > 0) }
    private fun selected(owner: String): Lease = synchronized(ownership) { lease?.takeIf { it.owner == owner && it.port > 0 } ?: error("Provider unavailable") }
    private fun objects(array: JSONArray): List<JSONObject> { require(array.length() <= 512); return (0 until array.length()).map { array.getJSONObject(it) } }
    private fun validModel(id: String) = id.matches(Regex("[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}"))
    private fun json(current: Lease, route: String, body: JSONObject? = null, management: Boolean = true, callback: Boolean = false, method: String? = null): JSONObject {
      live(current)
      val connection = URL("http://127.0.0.1:${current.port}${if (management) "/v0/management" else ""}$route").openConnection() as HttpURLConnection
      try {
        connection.connectTimeout = 15000; connection.readTimeout = 20000; connection.instanceFollowRedirects = false
        connection.setRequestProperty("Authorization", "Bearer ${current.nonce}")
        if (method != null) connection.requestMethod = method
        if (body != null) {
          if (method == null) connection.requestMethod = "POST"; connection.doOutput = true; connection.setRequestProperty("Content-Type", "application/json")
          connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
        }
        check(connection.responseCode in 200 until if (callback) 400 else 300)
        val bytes = connection.inputStream.use { input ->
          val output = java.io.ByteArrayOutputStream(); val chunk = ByteArray(8192)
          while (true) { val size = input.read(chunk); if (size < 0) break; require(output.size() + size <= 1048576); output.write(chunk, 0, size) }
          output.toByteArray()
        }
        live(current)
        return if (callback) JSONObject() else JSONObject(String(bytes, Charsets.UTF_8))
      } finally { connection.disconnect() }
    }
    private fun accountFiles(current: Lease): List<JSONObject> {
      val array = json(current, "/auth-files").getJSONArray("files"); require(array.length() <= 16)
      val files = objects(array); val names = mutableSetOf<String>()
      for (file in files) {
        val name = file.getString("name")
        require(file.getString("provider") == channels[current.provider] && name.length in 6..255 && name.endsWith(".json") && name.all { it.code >= 32 && it != '/' && it != '\\' } && names.add(name) && file.opt("disabled") is Boolean)
      }
      return files
    }
    // https://help.router-for.me/management/api#auth-file-extensions
    private fun selectSignedInAccount(current: Lease, previous: Set<String>) {
      val active = accountFiles(current).filter { it.opt("disabled") == false }
      val fresh = active.filter { it.getString("name") !in previous }
      val selected = fresh.singleOrNull() ?: active.singleOrNull() ?: error("Fresh provider account unavailable")
      require(selected.opt("unavailable") == false && selected.optString("status") == "active")
      for (file in active.filter { it.getString("name") != selected.getString("name") }) {
        json(current, "/auth-files/status", JSONObject().put("name", file.getString("name")).put("disabled", true), method = "PATCH")
      }
      check(catalog(current).isNotEmpty())
    }
    private fun catalog(current: Lease): List<Pair<String, String>> {
      val files = accountFiles(current).filter { it.opt("disabled") == false }; require(files.size <= 1)
      if (files.isEmpty()) return emptyList()
      val account = files.single(); val name = account.getString("name")
      require(account.getString("provider") == channels[current.provider] && name.length in 6..255 && name.endsWith(".json") && name.all { it.code >= 32 && it != '/' && it != '\\' })
      if (account.opt("disabled") != false || account.opt("unavailable") != false || account.optString("status") != "active") return emptyList()
      val records = objects(json(current, "/auth-files/models?name=${Uri.encode(name)}").getJSONArray("models"))
      val registry = linkedMapOf<String, String>()
      for (record in records) { val id = record.getString("id"); require(validModel(id) && !registry.containsKey(id)); registry[id] = record.optString("display_name", id) }
      val definitions = objects(json(current, "/model-definitions/${channels[current.provider]}").getJSONArray("models"))
      val text = definitions.filter { entry ->
        val inputs = entry.optJSONArray("supportedInputModalities"); val outputs = entry.optJSONArray("supportedOutputModalities")
        inputs != null && outputs != null && (0 until inputs.length()).any { inputs.optString(it).equals("text", true) } &&
          outputs.length() > 0 && (0 until outputs.length()).all { outputs.optString(it).equals("text", true) }
      }.map { it.getString("id") }.toSet()
      var allowed: Set<String>? = null
      if (current.provider == "grok") {
        val index = account.getString("auth_index"); require(index.matches(Regex("[A-Za-z0-9_-]{1,256}")))
        val response = json(current, "/api-call", JSONObject().put("auth_index", index).put("method", "GET")
          .put("url", "https://cli-chat-proxy.grok.com/v1/models").put("header", JSONObject().put("Authorization", "Bearer \$TOKEN\$").put("X-XAI-Token-Auth", "xai-grok-cli")))
        require(response.getInt("status_code") == 200)
        val body = response.getString("body"); require(body.toByteArray(Charsets.UTF_8).size <= 1048576)
        allowed = objects(JSONObject(body).getJSONArray("data")).map { it.optString("model", it.optString("id")) }.also { ids -> require(ids.all(::validModel)) }.toSet()
      }
      val offered = objects(json(current, "/v1/models", management = false).getJSONArray("data")); val seen = mutableSetOf<String>()
      return offered.mapNotNull { entry ->
        val id = entry.getString("id"); require(validModel(id) && seen.add(id))
        if (!registry.containsKey(id) || !text.contains(id) || (allowed != null && !allowed.contains(id))) null
        else id to entry.optString("display_name", entry.optString("name", registry[id])).takeIf { it.isNotEmpty() && it.length <= 200 }.orEmpty().ifEmpty { id }
      }
    }
    fun codexPort(namespace: String): Int = synchronized(ownership) {
      val current = lease ?: return@synchronized 0
      require(current.namespace == namespace && current.port in 1..65535)
      current.port
    }
    fun prepareCodexMessage(message: String, namespace: String): String = synchronized(ownership) {
      val current = lease ?: return@synchronized message
      require(current.namespace == namespace && current.port > 0)
      val request = JSONObject(message)
      if (request.optString("method") !in listOf("thread/start", "thread/resume")) return@synchronized message
      val params = request.optJSONObject("params") ?: JSONObject(); val config = params.optJSONObject("config") ?: JSONObject()
      config.put("model_providers", JSONObject().put("aglit-mobile-proxy", JSONObject().put("name", "On-device OAuth provider")
        .put("base_url", "http://127.0.0.1:${current.port}/v1").put("wire_api", "responses").put("requires_openai_auth", false).put("supports_websockets", false)
        .put("env_http_headers", JSONObject().put("Authorization", "AGLIT_MOBILE_PROXY_AUTHORIZATION"))))
      params.put("config", config).put("modelProvider", "aglit-mobile-proxy"); request.put("params", params).toString()
    }
  }
  private val owner = UUID.randomUUID().toString()
  private val authGeneration = AtomicLong(0)
  private val authWorker = Executors.newSingleThreadExecutor()
  @Volatile private var invalidated = false
  @Volatile private var authorizing = false
  @Volatile private var callback: ServerSocket? = null
  private var prompt: AlertDialog? = null
  @Volatile private var pendingCodeDecision: java.util.concurrent.CompletableFuture<Boolean>? = null
  private var browser = false
  @ReactMethod fun projectIdentity(scope:String, create:Boolean, message:String, promise:Promise) {
    projectWorker.execute {
      try {
        require(scope.matches(Regex("[a-f0-9]{64}")))
        require(message.isEmpty() || (message.length <= 600 && message.startsWith("aglit-project-smb-v1\n")))
        val alias = "aglit-project-" + scope
        val store = java.security.KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (!store.containsAlias(alias)) {
          if (!create) { promise.resolve(null); return@execute }
          require(message.isEmpty())
          val spec = android.security.keystore.KeyGenParameterSpec.Builder(alias,
            android.security.keystore.KeyProperties.PURPOSE_SIGN)
            .setKeySize(2048).setDigests(android.security.keystore.KeyProperties.DIGEST_SHA256)
            .setSignaturePaddings(android.security.keystore.KeyProperties.SIGNATURE_PADDING_RSA_PKCS1).build()
          java.security.KeyPairGenerator.getInstance("RSA","AndroidKeyStore").apply { initialize(spec) }.generateKeyPair()
        }
        fun encode(bytes:ByteArray) = android.util.Base64.encodeToString(bytes,android.util.Base64.NO_WRAP)
        val pub = encode(store.getCertificate(alias).publicKey.encoded)
        val result = Arguments.createMap()
        result.putString("publicKey","-----BEGIN PUBLIC KEY-----\n" + pub + "\n-----END PUBLIC KEY-----")
        if (message.isNotEmpty()) {
          val signer = java.security.Signature.getInstance("SHA256withRSA")
          signer.initSign(store.getKey(alias,null) as java.security.PrivateKey)
          signer.update(message.toByteArray(Charsets.UTF_8))
          result.putString("signature",encode(signer.sign()))
        }
        promise.resolve(result)
      } catch (e: Exception) { promise.reject("PROJECT_IDENTITY","Phone project identity unavailable",e) }
    }
  }
  private external fun nativeProjectFile(request: String): String
  @ReactMethod fun projectFile(request: String, promise: Promise) {
    projectWorker.execute {
      try {
        check(available)
        promise.resolve(nativeProjectFile(request))
      } catch (e: Exception) { promise.reject("SMB_UNAVAILABLE", "Project files unavailable", e) }
    }
  }
  private external fun nativeProxyAvailable(): Boolean
  private external fun nativeProxyStart(directory: String, provider: String, nonce: String): String
  private external fun nativeProxyStop(handle: String): String
  private external fun nativeProxyHeader(nonce: String)
  private external fun nativePoolStart(nonce: String): String
  private external fun nativePoolTake(nonce: String): String
  private external fun nativePoolSend(nonce: String, id: Long, chunk: String, status: Int): Boolean
  private external fun nativePoolStop(nonce: String)
  private val available = try { System.loadLibrary("aglit_mobile_codex_jni"); nativeProxyAvailable() } catch (error: UnsatisfiedLinkError) {
    android.util.Log.w("MobileProviderProxy", "Native OAuth library unavailable", error); false
  }
  override fun getName() = "MobileProviderProxyModule"
  override fun getConstants(): Map<String, Any> = mapOf("available" to available, "poolAvailable" to available)
  private fun stopLease(current: Lease) {
    synchronized(ownership) { lease = current.copy(port = 0); nativeProxyHeader("") }
    if (current.provider == "team-pool") nativePoolStop(current.nonce)
    else check(JSONObject(nativeProxyStop(current.handle)).optBoolean("ok"))
    synchronized(ownership) { if (lease?.handle == current.handle) lease = null }
  }
  private fun stopOwned() {
    val current = synchronized(ownership) { lease?.takeIf { it.owner == owner } } ?: return
    stopLease(current)
  }
  @ReactMethod fun startPool(namespace: String, promise: Promise) {
    if (!available || invalidated || authorizing || !namespace.matches(Regex("[a-f0-9]{64}"))) {
      promise.reject("POOL_SCOPE", "An owned account is required"); return
    }
    val epoch = authGeneration.get()
    worker.execute {
      try {
        check(!invalidated && authGeneration.get() == epoch)
        val old = synchronized(ownership) { lease }
        if (old?.owner == owner && old.namespace == namespace && old.provider == "team-pool" && old.port > 0) {
          promise.resolve(null); return@execute
        }
        old?.let(::stopLease)
        val nonce = ByteArray(32).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it.toInt() and 255) }
        val result = JSONObject(nativePoolStart(nonce))
        val port = result.optInt("port")
        if (!result.optBoolean("ok") || port !in 1..65535 || invalidated || authGeneration.get() != epoch) {
          nativePoolStop(nonce); error("Model Account Pool stopped")
        }
        nativeProxyHeader(nonce)
        synchronized(ownership) { lease = Lease(namespace, "team-pool", nonce, nonce, owner, port) }
        promise.resolve(null)
      } catch (_: Exception) { promise.reject("POOL_START", "Model Account Pool unavailable") }
    }
  }
  @ReactMethod fun takePool(namespace: String, promise: Promise) {
    poolReader.execute {
      try {
        val current = selected(owner)
        check(current.namespace == namespace && current.provider == "team-pool")
        val job = nativePoolTake(current.nonce)
        if (job == "null") promise.resolve(null)
        else {
          val value = JSONObject(job)
          check(value.opt("id") is Number && value.optJSONObject("body") != null)
          promise.resolve(job)
        }
      } catch (_: Exception) { promise.reject("POOL_STOPPED", "Model Account Pool stopped") }
    }
  }
  @ReactMethod fun sendPool(namespace: String, id: Double, chunk: String, status: Int, promise: Promise) {
    if (!id.isFinite() || id <= 0 || id > 9007199254740991.0 || id.toLong().toDouble() != id || status !in 0..2 || chunk.toByteArray().size > (8 shl 20)) {
      promise.resolve(false); return
    }
    poolWriter.execute {
      try {
        val current = selected(owner)
        check(current.namespace == namespace && current.provider == "team-pool")
        promise.resolve(nativePoolSend(current.nonce, id.toLong(), chunk, status))
      } catch (_: Exception) { promise.resolve(false) }
    }
  }
  @ReactMethod fun start(namespace: String, provider: String, promise: Promise) {
    if (!available || invalidated || !namespace.matches(Regex("[a-f0-9]{64}")) || !channels.containsKey(provider) || authorizing) { promise.reject("PROXY_SCOPE", "An owned account and supported OAuth provider are required"); return }
    val epoch = authGeneration.get()
    worker.execute {
      try {
        check(!invalidated && authGeneration.get() == epoch)
        val old = synchronized(ownership) { lease }
        if (old?.owner == owner && old.namespace == namespace && old.provider == provider && old.port > 0) { promise.resolve(null); return@execute }
        old?.let(::stopLease)
        val root = File(context.noBackupFilesDir.canonicalFile, "OnDeviceProviderProxy/$namespace/$provider"); check(root.mkdirs() || root.isDirectory); android.system.Os.chmod(root.absolutePath, 448)
        val bytes = ByteArray(32); SecureRandom().nextBytes(bytes); val nonce = bytes.joinToString("") { "%02x".format(it.toInt() and 255) }
        val result = JSONObject(nativeProxyStart(root.absolutePath, provider, nonce))
        if (!result.optBoolean("ok")) {
          val code = result.optString("error").takeIf { it.matches(Regex("[a-z-]{1,80}")) } ?: "unknown"
          android.util.Log.w("MobileProviderProxy", "Native provider start refused: $code")
        }
        val handle = result.getString("handle")
        require(handle.matches(Regex("[a-f0-9]{64}")))
        val port = if (result.optBoolean("ok")) result.optInt("port") else 0
        synchronized(ownership) { lease = Lease(namespace, provider, nonce, handle, owner, port) }
        if (invalidated || authGeneration.get() != epoch) { stopOwned(); error("Provider account changed") }
        if (port !in 1..65535) { stopOwned(); error("Provider did not start") }
        nativeProxyHeader(nonce); promise.resolve(null)
      } catch (error: Exception) { android.util.Log.w("MobileProviderProxy", "Native provider start failed: ${error.javaClass.simpleName}"); promise.reject("PROXY_START", "OAuth provider could not start or finish stopping. Try again.") }
    }
  }
  @ReactMethod fun models(promise: Promise) {
    authWorker.execute {
      try { promise.resolve(Arguments.createArray().apply { catalog(selected(owner)).forEach { (id, name) -> pushMap(Arguments.createMap().apply { putString("id", id); putString("name", name) }) } }) }
      catch (_: Exception) { promise.reject("PROXY_MODELS", "The connected account model catalog is unavailable") }
    }
  }
  private fun accountId(file: JSONObject) = java.security.MessageDigest.getInstance("SHA-256")
    .digest(file.getString("name").toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it.toInt() and 255) }
  @ReactMethod fun accounts(promise: Promise) {
    authWorker.execute {
      try { promise.resolve(Arguments.createArray().apply {
        accountFiles(selected(owner)).forEach { file ->
          val id = accountId(file)
          val label = file.optString("email").ifBlank { file.optString("label") }.takeIf { it.length in 1..256 } ?: "Account ${id.take(8)}"
          pushMap(Arguments.createMap().apply { putString("id", id); putString("label", label); putBoolean("selected", file.getBoolean("disabled").not()) })
        }
      }) } catch (_: Exception) { promise.reject("PROXY_ACCOUNTS", "Stored provider accounts are unavailable") }
    }
  }
  @ReactMethod fun selectAccount(id: String, promise: Promise) {
    authWorker.execute {
      try {
        require(id.matches(Regex("[a-f0-9]{64}")))
        val current = selected(owner); val files = accountFiles(current)
        val chosen = files.single { accountId(it) == id }
        try {
          for (file in files.filter { accountId(it) != id }) json(current, "/auth-files/status", JSONObject().put("name", file.getString("name")).put("disabled", true), method = "PATCH")
          json(current, "/auth-files/status", JSONObject().put("name", chosen.getString("name")).put("disabled", false), method = "PATCH")
          check(catalog(current).isNotEmpty()); promise.resolve(null)
        } catch (error: Exception) {
          for (file in files) try { json(current, "/auth-files/status", JSONObject().put("name", file.getString("name")).put("disabled", file.getBoolean("disabled")), method = "PATCH") } catch (_: Exception) { /* Keep the native account files for recovery. */ }
          throw error
        }
      } catch (_: Exception) { promise.reject("PROXY_ACCOUNT", "The selected account is unavailable; reconnect it before use") }
    }
  }
  private fun closeBrowser(returnToApp: Boolean = true) {
    callback?.close(); callback = null
    pendingCodeDecision?.complete(false); pendingCodeDecision = null
    UiThreadUtil.runOnUiThread {
      signInBrowser.close()
      prompt?.dismiss(); prompt = null
      if (browser) { browser = false; if (returnToApp) context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)) }
    }
  }
  private fun startCallback(current: Lease, state: String, epoch: Long) {
    val server = ServerSocket(54545, 8, InetAddress.getByName("127.0.0.1")); server.soTimeout = 1000; callback = server
    Thread {
      while (authGeneration.get() == epoch && callback === server && !server.isClosed) {
        try {
          server.accept().use { socket ->
            socket.soTimeout = 10000
            val input = socket.getInputStream(); val line = StringBuilder()
            while (line.length < 8192) { val ch = input.read(); if (ch < 0 || ch == 10) break; line.append(ch.toChar()) }
            require(line.length < 8192)
            val parts = line.toString().trim().split(' '); require(parts.size == 3 && parts[0] == "GET")
            require(parts[1].startsWith("/callback?"))
            val uri = Uri.parse("http://localhost:54545${parts[1]}")
            val keys = uri.queryParameterNames; require(uri.path == "/callback" && uri.getQueryParameters("state") == listOf(state) &&
              keys.all { it in listOf("state", "code", "error", "error_description") } && keys.all { uri.getQueryParameters(it).size == 1 } &&
              ((!uri.getQueryParameter("code").isNullOrEmpty()) xor keys.contains("error")))
            val query = Uri.Builder(); keys.filter { it != "error_description" }.forEach { query.appendQueryParameter(it, uri.getQueryParameter(it)) }
            json(current, "/anthropic/callback?${query.build().encodedQuery}", management = false, callback = true)
            val body = "Sign-in received. Return to Aglit."; socket.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n$body".toByteArray(Charsets.UTF_8))
          }
        } catch (_: Exception) { /* Invalid callbacks cannot leave the native provider lease. */ }
      }
    }.apply { name = "aglit-provider-callback"; isDaemon = true; start() }
  }
  @ReactMethod fun authorize(promise: Promise) = beginAuthorization(false, promise)
  @ReactMethod fun reauthorize(promise: Promise) = beginAuthorization(true, promise)
  private fun beginAuthorization(forceLogin: Boolean, promise: Promise) {
    if (invalidated || authorizing || context.currentActivity == null || context.lifecycleState != LifecycleState.RESUMED) { promise.reject("PROXY_BUSY", "Sign-in requires the foreground app and no other login"); return }
    authorizing = true; val epoch = authGeneration.incrementAndGet()
    authWorker.execute {
      var owned: String? = null
      try {
        val current = selected(owner); owned = current.handle
        if (!forceLogin && catalog(current).isNotEmpty()) { promise.resolve(null); return@execute }
        val previous = accountFiles(current).filter { it.opt("disabled") == false }.map { it.getString("name") }.toSet()
        val result = json(current, "/${routes[current.provider]}?is_webui=${current.provider != "claude"}")
        val state = result.getString("state"); val uri = Uri.parse(result.getString("url"))
        require(state.isNotEmpty() && state.length <= 256 && uri.scheme == "https" && hosts[current.provider]!!.contains(uri.host) && uri.userInfo == null && uri.port == -1)
        check(authGeneration.get() == epoch)
        if (current.provider == "claude") startCallback(current, state, epoch)
        val code = result.optString("user_code")
        if (code.isNotEmpty() && code.length <= 128 && !uri.toString().contains(code)) {
          val decision = java.util.concurrent.CompletableFuture<Boolean>()
          pendingCodeDecision = decision
          UiThreadUtil.runOnUiThread {
            val activity = context.currentActivity
            if (activity == null) decision.complete(false)
            else { prompt = AlertDialog.Builder(activity).setTitle("Provider sign-in code").setMessage("If asked, enter this code: $code")
              .setPositiveButton("Continue") { _, _ -> decision.complete(true) }.setNegativeButton("Cancel") { _, _ -> decision.complete(false) }
              .setOnCancelListener { decision.complete(false) }.show() }
          }
          check(decision.get(120, java.util.concurrent.TimeUnit.SECONDS))
          if (pendingCodeDecision === decision) pendingCodeDecision = null
        }
        UiThreadUtil.runOnUiThread {
          if (authGeneration.get() == epoch) context.currentActivity?.let { activity ->
            browser = true
            signInBrowser.launch(activity, uri, {}, { authGeneration.incrementAndGet(); closeBrowser() })
          }
        }
        var success = false
        repeat(300) {
          if (!success) { Thread.sleep(1000); check(authGeneration.get() == epoch)
            val status = json(current, "/get-auth-status?state=${Uri.encode(state)}").getString("status")
            if (status == "ok") success = true else check(status == "wait")
          }
        }
        check(success && authGeneration.get() == epoch); selectSignedInAccount(current, previous); closeBrowser(); promise.resolve(null)
      } catch (_: Exception) {
        if (authGeneration.get() == epoch) closeBrowser()
        promise.reject("PROXY_SIGN_IN", "OAuth sign-in did not complete. Try again.")
        val failed = owned; worker.execute { if (synchronized(ownership) { lease?.handle == failed }) try { stopOwned() } catch (_: Exception) {} }
      } finally { if (authGeneration.get() == epoch) authorizing = false }
    }
  }
  @ReactMethod fun stop(promise: Promise) {
    authGeneration.incrementAndGet(); authorizing = false; closeBrowser()
    worker.execute { try { stopOwned(); promise.resolve(null) } catch (_: Exception) { promise.reject("PROXY_STOP", "Provider is still stopping. Try again.") } }
  }
  override fun invalidate() {
    invalidated = true
    authGeneration.incrementAndGet(); authorizing = false; closeBrowser(false)
    worker.execute { try { stopOwned() } catch (_: Exception) {} }; authWorker.shutdown(); super.invalidate()
  }
}
