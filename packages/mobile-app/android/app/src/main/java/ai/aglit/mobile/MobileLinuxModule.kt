package ai.aglit.mobile

import android.net.LocalSocket
import android.net.LocalSocketAddress
import com.facebook.react.bridge.*
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.BufferedInputStream
import java.io.File
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.Executors

/** Private app-owned virtio transport; no HTTP command listener or provider home mount. */
class MobileLinuxModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private data class Computer(val scope: String, val id: String, val handle: String, val slot: Int,
    val secret: String = UUID.randomUUID().toString().replace("-", "") + UUID.randomUUID().toString().replace("-", "")) {
    val origin get() = "http://127.0.0.1:${18976 + slot}"
    @Volatile var deleted = false
  }
  private val queue = Executors.newSingleThreadExecutor()
  private val owners = Executors.newSingleThreadExecutor()
  private val previews = Executors.newSingleThreadExecutor()
  private val computers = linkedMapOf<String, Computer>()
  private val runtime = File(context.noBackupFilesDir, "OnDeviceLinux/container-engine-v2")
  private val executable = File(context.applicationInfo.nativeLibraryDir, "libaglit_linux_qemu.so")
  @Volatile private var process: Process? = null
  private var channel: LocalSocket? = null
  private var channelInput: BufferedInputStream? = null
  @Volatile private var closed = false
  override fun getName() = "MobileLinuxModule"
  override fun getConstants(): Map<String, Any> = mapOf(
    "available" to (BuildConfig.AGLIT_LINUX_ENABLED && android.os.Build.VERSION.SDK_INT >= 26 && executable.isFile), "containerEngineVersion" to 2)

  private val diagnosticCount = java.util.concurrent.atomic.AtomicInteger()
  @ReactMethod fun recordDiagnostic(stage: String) {
    if (BuildConfig.AGLIT_LINUX_ENABLED && stage.length <= 160 &&
      stage.matches(Regex("[a-z0-9=;_-]+")) && diagnosticCount.getAndIncrement() < 80)
      android.util.Log.i("AglitLinux", stage)
  }

  private fun submit(promise: Promise, worker: java.util.concurrent.ExecutorService = queue, action: () -> Any?) {
    if (closed) { promise.reject("linux", "Linux runtime closed"); return }
    try { worker.execute {
      try { check(!closed) { "Linux runtime closed" }; promise.resolve(action()) }
      catch (error: Exception) { promise.reject("linux", error.message, error) }
    } } catch (error: Exception) { promise.reject("linux", "Linux runtime closed", error) }
  }
  private fun scope(namespace: String, computer: String): String {
    require(namespace.matches(Regex("[a-f0-9]{64}")) &&
      computer.matches(Regex("mobile-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}"))) {
      "Original native computer storage binding required"
    }
    return "$namespace/$computer"
  }
  private fun owned(handle: String): Computer = synchronized(computers) {
    computers.values.firstOrNull { it.handle == handle && !it.deleted }
      ?: error("Invalid or expired Linux computer capability")
  }
  fun previewOrigin(handle: String, computer: String): String? = runCatching {
    owned(handle).takeIf { it.id == computer && process?.isAlive == true }?.origin
  }.getOrNull()
  fun previewCookie(handle: String, computer: String): Pair<String, String>? = runCatching {
    owned(handle).takeIf { it.id == computer && process?.isAlive == true }
      ?.let { "aglit_container_${it.slot}" to it.secret }
  }.getOrNull()

  @ReactMethod fun open(namespace: String, computer: String, promise: Promise) = submit(promise, owners) {
    check(BuildConfig.AGLIT_LINUX_ENABLED && executable.isFile) { "Install a Linux-enabled native build" }
    val key = scope(namespace, computer)
    val entry = synchronized(computers) {
      computers[key]?.also { check(!it.deleted) { "This employee was permanently deleted" } }
        ?: run {
          val used = computers.values.map { it.slot }.toSet()
          val slot = (0..31).firstOrNull { it !in used } ?: error("Linux employee limit reached")
          Computer(key, computer, UUID.randomUUID().toString(), slot).also { computers[key] = it }
        }
    }
    boot()
    Arguments.createMap().apply { putString("handle", entry.handle); putString("origin", entry.origin) }
  }

  private fun verifyAsset(file: File, expected: String?) {
    if (expected == null) return
    val digest = java.security.MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
      val buffer = ByteArray(8192)
      while (true) { val count = input.read(buffer); if (count < 0) break; digest.update(buffer, 0, count) }
    }
    check(digest.digest().joinToString("") { "%02x".format(it.toInt() and 255) } == expected) { "Linux boot input integrity mismatch" }
  }
  private fun copyAsset(name: String, destination: File, expected: String? = null) {
    if (destination.isFile) { verifyAsset(destination, expected); return }
    val temporary = File(destination.parentFile, destination.name + ".pending")
    try {
      context.assets.open("LinuxBootstrap/$name").use { input -> temporary.outputStream().use { input.copyTo(it) } }
      verifyAsset(temporary, expected)
      check(temporary.renameTo(destination)) { "Linux asset installation failed" }
    } finally { temporary.delete() }
  }
  private fun boot() {
    process?.let { check(it.isAlive) { "Linux stopped; reopen the app to recover" }; return }
    check(runtime.mkdirs() || runtime.isDirectory)
    val disk = File(runtime, "debian.qcow2")
    copyAsset("debian-containers-v2.qcow2", disk)
    // Seed validation precedes QEMU; never follow an external/backing disk into app storage.
    RandomAccessFile(disk, "r").use { input ->
      val h = ByteArray(104); input.readFully(h)
      check(h.sliceArray(0..7).contentEquals(byteArrayOf(0x51,0x46,0x49,0xfb.toByte(),0,0,0,3)) &&
        h.sliceArray(8..19).all { it == 0.toByte() } && h.sliceArray(32..35).all { it == 0.toByte() } &&
        (h[79].toInt() and 4) == 0) { "Standalone unencrypted QCOW2 v3 image required" }
    }
    val boot = JSONObject(context.assets.open("LinuxBootstrap/boot.json").bufferedReader().use { it.readText() })
    require(boot.keys().asSequence().toSet() == setOf("version", "kernelSha256", "initrdSha256") && boot.getInt("version") == 1)
    val kernelSha = boot.getString("kernelSha256"); val initrdSha = boot.getString("initrdSha256")
    require(kernelSha.matches(Regex("[a-f0-9]{64}")) && initrdSha.matches(Regex("[a-f0-9]{64}")))
    val kernel = File(runtime, "kernel-$kernelSha"); val initrd = File(runtime, "initrd-$initrdSha")
    copyAsset("linux-kernel", kernel, kernelSha); copyAsset("linux-initrd", initrd, initrdSha)
    val socket = File(context.cacheDir, "aglit-linux-control.sock")
    check(socket.absolutePath.toByteArray().size < 104) { "Linux socket path exceeds native limit" }
    socket.delete()
    val network = "user,id=net0" + (0..31).joinToString("") { ",hostfwd=tcp:127.0.0.1:${18976 + it}-:${8000 + it}" }
    val memory = android.app.ActivityManager.MemoryInfo()
    context.getSystemService(android.app.ActivityManager::class.java).getMemoryInfo(memory)
    val constrained = memory.totalMem < 6L * 1024 * 1024 * 1024
    val arguments = listOf(executable.absolutePath, "-nodefaults", "-machine", "virt", "-cpu", "cortex-a72",
      "-accel", "tcg,thread=multi,tb-size=64", "-m", if (constrained) "512" else "768", "-smp", if (Runtime.getRuntime().availableProcessors() > 2) "2" else "1", "-kernel", kernel.absolutePath, "-initrd", initrd.absolutePath,
      "-append", "root=/dev/vda1 rw console=ttyAMA0,115200n8 loglevel=4",
      "-drive", "file=${disk.absolutePath},format=qcow2,if=virtio", "-display", "none", "-serial", "stdio",
      "-monitor", "none", "-netdev", network, "-device", "virtio-net-pci,netdev=net0,romfile=",
      "-device", "virtio-rng-pci", "-device", "virtio-serial-pci", "-chardev",
      "socket,id=control,path=${socket.absolutePath},server=on,wait=off",
      "-device", "virtserialport,chardev=control,name=ai.aglit.control")
    val runtimeId = context.assets.open("LinuxBootstrap/runtime-id.txt").bufferedReader().use { it.readText().trim() }
    require(runtimeId.matches(Regex("[a-f0-9]{64}")))
    val libraries = File(runtime, "libraries-$runtimeId")
    check(libraries.mkdirs() || libraries.isDirectory)
    for (name in context.assets.list("LinuxLibraries").orEmpty()) {
      require(name.matches(Regex("lib[A-Za-z0-9_.+-]+")))
      val target = File(libraries, name)
      if (!target.isFile) {
        val pending = File(libraries, name + ".pending")
        context.assets.open("LinuxLibraries/$name").use { input -> pending.outputStream().use { input.copyTo(it) } }
        check(pending.renameTo(target)); target.setReadOnly()
      }
    }
    val builder = ProcessBuilder(arguments).directory(runtime).redirectErrorStream(true)
    builder.environment()["LD_LIBRARY_PATH"] = libraries.absolutePath + ":" + context.applicationInfo.nativeLibraryDir
    check(!closed) { "Linux runtime closed" }
    val guest = builder.start(); process = guest
    if (closed) { guest.destroy(); error("Linux runtime closed") }
    guest.outputStream.close()
    // Drain output without unbounded logs, detached shells, or inherited app/provider stdio.
    Thread({ try { guest.inputStream.use { input ->
      val buffer = ByteArray(4096); var diagnostic = ByteArray(0)
      while (true) {
        val count = input.read(buffer)
        if (count < 0 || closed) break
        diagnostic = (diagnostic + buffer.copyOf(count)).takeLast(32768).toByteArray()
        File(context.cacheDir, "LinuxBoot.log").writeBytes(diagnostic)
      }
    } } catch (_: java.io.IOException) { if (!closed) android.util.Log.w("AglitLinux", "Linux output stream closed") } }, "AglitLinuxOutput").apply { isDaemon = true; start() }
  }

  private fun connected(): LocalSocket {
    channel?.let { return it }
    val deadline = System.nanoTime() + 180_000_000_000L
    while (!closed && System.nanoTime() < deadline) {
      check(process?.isAlive == true) { "Linux exited before opening its control channel" }
      val candidate = LocalSocket()
      try {
        candidate.connect(LocalSocketAddress(File(context.cacheDir, "aglit-linux-control.sock").absolutePath,
          LocalSocketAddress.Namespace.FILESYSTEM))
        candidate.soTimeout = 900000; channelInput = BufferedInputStream(candidate.inputStream); channel = candidate; return candidate
      } catch (error: Exception) { candidate.close(); Thread.sleep(200) }
    }
    error("Linux did not open its private control channel")
  }
  @ReactMethod fun exchange(handle: String, message: String, promise: Promise) = submit(promise) {
    recordDiagnostic("exchange-start")
    val computer = owned(handle)
    require(message.length <= 8 * 1024 * 1024 && !message.contains('\n')) { "Bounded Linux frame required" }
    val request = JSONObject(message)
    val id = request.getString("id")
    require(id.matches(Regex("[a-zA-Z0-9-]{1,64}")) && request.getInt("version") == 1)
    val frame = JSONObject().put("version", 2).put("id", id).put("scope", computer.scope)
      .put("slot", computer.slot).put("secret", computer.secret).put("request", request)
    val socket = connected()
    recordDiagnostic("control-connected")
    try {
      // LocalSocket writes are unbuffered. Its flush polls TIOCOUTQ until the
      // peer consumes every byte, bypassing the response timeout during boot.
      socket.outputStream.write((frame.toString() + "\n").toByteArray(Charsets.UTF_8))
      recordDiagnostic("control-sent")
      val response = ByteArrayOutputStream()
      while (true) {
        val byte = channelInput!!.read()
        check(byte >= 0) { "Linux control channel closed" }
        if (byte == 10) break
        check(response.size() < 8 * 1024 * 1024) { "Linux response exceeded its limit" }
        response.write(byte)
      }
      recordDiagnostic("control-received")
      val text = response.toString("UTF-8"); val reply = JSONObject(text)
      check(reply.getInt("version") == 1 && reply.getString("id") == id) { "Foreign Linux response" }
      // Cold software-emulated boots need a longer first reply; established commands stay bounded.
      socket.soTimeout = 240000
      if (request.optString("action") == "delete" && reply.optJSONObject("result")?.optBoolean("deleted") == true)
        synchronized(computers) { computer.deleted = true }
      text
    } catch (error: Exception) {
      channel = null; channelInput = null; socket.close()
      // Never retry an ambiguous mutation after a disconnected response.
      throw error
    }
  }
  @ReactMethod fun waitForPreview(handle: String, promise: Promise) = submit(promise, previews) {
    val computer = owned(handle)
    val deadline = System.nanoTime() + 360_000_000_000L
    var ready = false
    while (!closed && System.nanoTime() < deadline) {
      check(!computer.deleted && process?.isAlive == true) { "Linux computer stopped" }
      val connection = URL(computer.origin).openConnection() as HttpURLConnection
      try {
        connection.connectTimeout = 1000; connection.readTimeout = 1000; connection.instanceFollowRedirects = false
        connection.requestMethod = "HEAD"
        connection.setRequestProperty("Cookie", "aglit_container_${computer.slot}=${computer.secret}")
        ready = connection.responseCode in 200..299
      } catch (_: Exception) { } finally { connection.disconnect() }
      if (ready) break
      Thread.sleep(250)
    }
    check(ready) { "Start a web server on guest port 8000, then press Go" }
    null
  }
  @ReactMethod fun deleteComputerAssets(namespace: String, computer: String, promise: Promise) = submit(promise) {
    val entry = synchronized(computers) { computers[scope(namespace, computer)] }
    check(entry == null || entry.deleted) { "Delete the guest computer before removing its native assets" }
    // The shared disk is retained; the guest broker owns exact per-employee deletion.
    null
  }
  override fun invalidate() {
    closed = true
    runCatching { channel?.close() }; channel = null
    process?.destroy(); process = null
    owners.shutdownNow(); queue.shutdownNow(); previews.shutdownNow()
    synchronized(computers) { computers.clear() }
    super.invalidate()
  }
}
