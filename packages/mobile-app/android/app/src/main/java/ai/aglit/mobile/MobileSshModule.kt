package ai.aglit.mobile

import androidx.annotation.Keep
import com.facebook.react.bridge.*
import com.jcraft.jsch.*
import okhttp3.*
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.io.*
import java.net.Socket
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import java.util.concurrent.*

/** SSH runs on the phone. Only SSH ciphertext crosses the existing paired tunnel.
 * Private keys never leave this module and are destroyed after one command. */
@Keep class MobileSshModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "MobileSsh"
  private class Entry(val key: KeyPair) {
    @Volatile var session: Session? = null
    @Volatile var wire: Wire? = null
    @Volatile var closed = false
    fun close() { closed = true; wire?.close(); session?.disconnect(); key.dispose() }
  }
  private val entries = ConcurrentHashMap<String, Entry>()
  private val workers = Executors.newFixedThreadPool(2)
  private val timers = Executors.newSingleThreadScheduledExecutor()

  @ReactMethod fun createIdentity(promise: Promise) {
    workers.execute {
      try {
        synchronized(entries) {
          check(entries.size < 2) { "SSH capacity reached" }
          val key = KeyPair.genKeyPair(JSch(), KeyPair.ED25519)
          val id = UUID.randomUUID().toString(); val entry = Entry(key); entries[id] = entry
          timers.schedule({ entries.remove(id)?.close() }, 150, TimeUnit.SECONDS)
          promise.resolve(Arguments.createMap().apply {
            putString("id", id)
            putString("public_key", "ssh-ed25519 " + Base64.getEncoder().encodeToString(key.publicKeyBlob))
          })
        }
      } catch (_: Throwable) { promise.reject("SSH_KEY", "Could not create phone SSH identity") }
    }
  }
  @ReactMethod fun close(id: String, promise: Promise) { entries.remove(id)?.close(); promise.resolve(null) }

  @ReactMethod fun execute(id: String, username: String, hostKey: String, url: String, headers: ReadableMap,
                           command: String, timeoutMs: Double, promise: Promise) {
    runCommand(id, username, hostKey, url, headers, command, timeoutMs, null, promise)
  }

  @ReactMethod fun executePeer(id: String, username: String, hostKey: String, url: String,
      headers: ReadableMap, command: String, timeoutMs: Double, offer: ReadableMap, promise: Promise) {
    runCommand(id, username, hostKey, url, headers, command, timeoutMs, offer, promise)
  }

  private fun runCommand(id: String, username: String, hostKey: String, url: String, headers: ReadableMap,
      command: String, timeoutMs: Double, offer: ReadableMap?, promise: Promise) {
    val entry = entries[id]
    if (entry == null) { promise.reject("SSH_IDENTITY", "Phone SSH identity expired"); return }
    workers.execute {
      var stage = "validation"
      var deadline: ScheduledFuture<*>? = null
      try {
        require(username.matches(Regex("[A-Za-z0-9._-]{1,64}")))
        require(hostKey.matches(Regex("ssh-ed25519 [A-Za-z0-9+/]{68}")))
        require(command.isNotBlank() && command.length <= 16000 && !command.contains('\u0000'))
        require(timeoutMs >= 1000 && timeoutMs <= 120000 && timeoutMs % 1 == 0.0)
        val uri = java.net.URI(url)
        require(uri.scheme == "wss" && uri.rawUserInfo == null && uri.fragment == null && uri.path == "/remote-access/api/ssh/stream")
        check(!entry.closed && entry.session == null)
        deadline = timers.schedule({ entry.close() }, timeoutMs.toLong(), TimeUnit.MILLISECONDS)
        val peer = offer?.let { PrivateSshPeer.select(it) }
        check(!entry.closed)
        val wire = Wire(url, headers, peer); entry.wire = wire; stage = "transport"
        wire.awaitOpen()
        check(!entry.closed)
        val jsch = JSch()
        val pinned = Base64.getDecoder().decode(hostKey.substringAfter(' '))
        jsch.hostKeyRepository = object : HostKeyRepository {
          override fun check(host: String?, key: ByteArray?) = if (host == "paired-device" && key != null && MessageDigest.isEqual(pinned, key)) HostKeyRepository.OK else HostKeyRepository.CHANGED
          override fun add(hostkey: HostKey?, ui: UserInfo?) { error("SSH host key is pinned") }
          override fun remove(host: String?, type: String?) {}
          override fun remove(host: String?, type: String?, key: ByteArray?) {}
          override fun getKnownHostsRepositoryID() = "verified-paired-device"
          override fun getHostKey(): Array<HostKey> = emptyArray()
          override fun getHostKey(host: String?, type: String?): Array<HostKey> = emptyArray()
        }
        jsch.addIdentity(object : Identity {
          override fun getName() = id
          override fun getAlgName() = "ssh-ed25519"
          override fun getPublicKeyBlob() = entry.key.publicKeyBlob
          override fun getSignature(data: ByteArray) = entry.key.getSignature(data)
          override fun isEncrypted() = false
          override fun setPassphrase(bytes: ByteArray?) = false
          override fun clear() { entry.key.dispose() }
        }, null)
        val session = jsch.getSession(username, "paired-device", 22); entry.session = session
        session.setConfig("StrictHostKeyChecking", "yes")
        session.setConfig("PreferredAuthentications", "publickey")
        session.setConfig("server_host_key", "ssh-ed25519")
        session.setSocketFactory(object : SocketFactory {
          override fun createSocket(host: String?, port: Int) = object : Socket() {
            override fun getInputStream(): InputStream = wire.input
            override fun getOutputStream(): OutputStream = wire.output
            override fun setTcpNoDelay(on: Boolean) {}
            override fun setSoTimeout(timeout: Int) {}
            override fun close() { wire.close() }
          }
          override fun getInputStream(socket: Socket) = wire.input
          override fun getOutputStream(socket: Socket) = wire.output
        })
        stage = "handshake"
        session.connect(15000)
        check(!entry.closed)
        stage = "command"
        val output = LimitedOutput()
        val channel = session.openChannel("exec") as ChannelExec
        channel.setCommand(command); channel.setInputStream(null)
        channel.setOutputStream(output, true); channel.setErrStream(output, true)
        try {
          channel.connect(10000)
          while (!channel.isClosed) { check(!entry.closed && session.isConnected); Thread.sleep(20) }
          check(!output.overflow) { "SSH output limit exceeded" }
          check(channel.exitStatus >= 0) { "SSH command outcome unknown" }
          promise.resolve(Arguments.createMap().apply {
            putString("output", output.text()); putInt("exit_code", channel.exitStatus)
            putString("protocol", "SSH-2.0"); putBoolean("host_key_verified", true)
          })
        } finally { channel.disconnect() }
      } catch (error: Throwable) {
        if (error is PrivateSshPeer.Unreachable) {
          promise.reject("SSH_UNREACHABLE", "No verified route. Check the trusted Wi-Fi network and allow Aglit through the computer's firewall.")
          return@execute
        }
        val reason = if (stage == "transport") entry.wire?.failure ?: error.javaClass.simpleName else error.javaClass.simpleName
        promise.reject("SSH_FAILED", "Phone SSH $stage failed ($reason); command outcome may be unknown")
      } finally { deadline?.cancel(false); entries.remove(id, entry); entry.close() }
    }
  }
  override fun invalidate() { entries.values.forEach { it.close() }; entries.clear(); workers.shutdownNow(); timers.shutdownNow(); super.invalidate() }

  private class LimitedOutput : OutputStream() {
    private val bytes = ByteArrayOutputStream()
    @Volatile var overflow = false
    @Synchronized override fun write(value: Int) { write(byteArrayOf(value.toByte()), 0, 1) }
    @Synchronized override fun write(data: ByteArray, offset: Int, length: Int) {
      if (bytes.size() + length > 1048576) { overflow = true; throw IOException("SSH output limit") }
      bytes.write(data, offset, length)
    }
    @Synchronized fun text() = bytes.toString("UTF-8")
  }
  /** Bounded stream adapter; OkHttp authenticates transport, JSch authenticates SSH. */
  private class Wire(url: String, headers: ReadableMap, peer: PrivateSshPeer?) : Closeable {
    private val queue = ArrayBlockingQueue<ByteArray>(16)
    private val opened = CountDownLatch(1)
    @Volatile private var ended = false
    @Volatile private var ready = false
    @Volatile var failure: String? = null
    private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
      .proxy(java.net.Proxy.NO_PROXY).retryOnConnectionFailure(false)
      .apply { if (peer != null) peer.configure(this) }
      .connectTimeout(15, TimeUnit.SECONDS).pingInterval(10, TimeUnit.SECONDS).build()
    private val socket: WebSocket
    val input = object : InputStream() {
      private var chunk = ByteArray(0); private var position = 0
      override fun read(): Int { val byte = ByteArray(1); return if (read(byte, 0, 1) < 0) -1 else byte[0].toInt() and 255 }
      override fun read(bytes: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        while (position == chunk.size) {
          if (ended && queue.isEmpty()) return -1
          chunk = queue.poll(1, TimeUnit.SECONDS) ?: continue; position = 0
        }
        val size = minOf(length, chunk.size - position); chunk.copyInto(bytes, offset, position, position + size); position += size; return size
      }
    }
    val output = object : OutputStream() {
      override fun write(value: Int) = write(byteArrayOf(value.toByte()))
      override fun write(bytes: ByteArray, offset: Int, length: Int) {
        var at = offset
        while (at < offset + length) {
          val size = minOf(16384, offset + length - at)
          if (ended || socket.queueSize() > 262144 || !socket.send(bytes.toByteString(at, size))) throw IOException("SSH stream closed")
          at += size
        }
      }
    }
    init {
      val uri = java.net.URI(url)
      val target = if (peer != null) {
        require(uri.rawAuthority == "peer.invalid")
        "wss://" + peer.authority + uri.rawPath + "?" + uri.rawQuery
      } else {
        require(uri.rawAuthority.matches(Regex("[a-z0-9-]{1,63}\\.[a-z0-9-]{1,63}\\.ts\\.net:(8446|9443)")))
        url
      }
      val token = requireNotNull(headers.getString("X-Aglit-Remote-Session"))
      require(token.isNotBlank())
      val request = Request.Builder().url(target).header("X-Aglit-Remote-Session", token)
      socket = client.newWebSocket(request.build(), object : WebSocketListener() {
        override fun onOpen(ws: WebSocket, response: Response) { ready = true; opened.countDown() }
        override fun onMessage(ws: WebSocket, bytes: ByteString) { if (bytes.size > 65536 || !queue.offer(bytes.toByteArray())) close() }
        override fun onMessage(ws: WebSocket, text: String) { close() }
        override fun onClosed(ws: WebSocket, code: Int, reason: String) { ended = true; opened.countDown() }
        override fun onFailure(ws: WebSocket, error: Throwable, response: Response?) { failure = response?.let { "HTTP ${it.code}" } ?: error.javaClass.simpleName; ended = true; opened.countDown() }
      })
    }
    fun awaitOpen() { check(opened.await(15, TimeUnit.SECONDS) && ready && !ended) }
    override fun close() { ended = true; socket.cancel(); opened.countDown(); client.connectionPool.evictAll(); client.dispatcher.executorService.shutdown() }
  }
}
