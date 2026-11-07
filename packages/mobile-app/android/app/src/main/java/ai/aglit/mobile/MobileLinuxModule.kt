package ai.aglit.mobile

import android.system.Os
import android.system.OsConstants
import com.facebook.react.bridge.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.SimpleFileVisitor
import java.nio.file.FileVisitResult
import java.nio.file.attribute.BasicFileAttributes
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

/** Native Android processes. Workspace separation is organizational, not an OS sandbox.
 * The historical module name keeps the canonical computer tools/browser bridge stable. */
class MobileLinuxModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private val queue = Executors.newSingleThreadExecutor()
  private val readers = Executors.newCachedThreadPool()
  private val previews = Executors.newCachedThreadPool()
  private val previewCapacity = Semaphore(8)
  private val computers = linkedMapOf<String, Computer>()
  private val runtime = File(context.noBackupFilesDir, "OnDeviceNative").canonicalFile
  private val nativeDirectory = File(context.applicationInfo.nativeLibraryDir)
  @Volatile private var closed = false
  private var tools: File? = null

  private inner class Computer(val scope: String, val id: String, val slot: Int) {
    val handle = UUID.randomUUID().toString()
    val secret = UUID.randomUUID().toString() + UUID.randomUUID().toString()
    val root = File(runtime, "computers/$scope")
    val home = File(root, "home")
    val temporary = File(root, "tmp")
    val jobs = linkedMapOf<String, Job>()
    val groups = linkedMapOf<String, Int>()
    val server = run {
      check(root.mkdirs() || root.isDirectory)
      val savedPort = File(root, "preview-port")
      val preferred = if (savedPort.isFile) savedPort.readText().trim().toIntOrNull()?.takeIf { it in 1024..65535 } else null
      fun bind(port: Int): ServerSocket = ServerSocket().apply {
        try { reuseAddress = true; bind(java.net.InetSocketAddress("127.0.0.1", port), 8) }
        catch (error: Exception) { close(); throw error }
      }
      val listener = if (preferred != null) runCatching { bind(preferred) }.getOrElse { bind(0) } else bind(0)
      savedPort.writeText(listener.localPort.toString())
      listener
    }
    val origin get() = "http://127.0.0.1:${server.localPort}"
    val port = 20000 + slot
    @Volatile var deleted = false
  }
  private class Job(val process: Process, val group: Int, val cwd: String, val cwdFile: File, val exitFile: File) {
    val started = android.os.SystemClock.elapsedRealtime()
    var output = ""
    var truncated = false
    @Volatile var drained = false
    @Volatile var exit: Int? = null
    var shellFinishedAt: Long? = null
    @Synchronized fun append(text: String) {
      truncated = truncated || output.length + text.length > 32768
      output = (output + text).takeLast(32768)
    }
  }
  override fun getName() = "MobileLinuxModule"
  override fun getConstants(): Map<String, Any> = mapOf(
    "available" to (BuildConfig.AGLIT_NATIVE_COMPUTER_ENABLED && android.os.Build.VERSION.SDK_INT >= 26 &&
      File(nativeDirectory, "libaglit_tool_bin_node.so").isFile),
    "containerEngineVersion" to 2, "runtimeKind" to "android-native")
  @ReactMethod fun recordDiagnostic(stage: String) {}
  private fun submit(promise: Promise, action: () -> Any?) {
    if (closed) { promise.reject("computer", "Native computer closed"); return }
    try { queue.execute {
      try { check(!closed) { "Native computer closed" }; promise.resolve(action()) }
      catch (error: Exception) { promise.reject("computer", error.message, error) }
    } } catch (error: Exception) { promise.reject("computer", "Native computer closed", error) }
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
      ?: error("Invalid or expired computer capability")
  }
  fun previewOrigin(handle: String, computer: String): String? = runCatching {
    owned(handle).takeIf { it.id == computer && !it.server.isClosed }?.origin
  }.getOrNull()
  fun previewCookie(handle: String, computer: String): Pair<String, String>? = runCatching {
    owned(handle).takeIf { it.id == computer && !it.server.isClosed }
      ?.let { "aglit_container_${it.slot}" to it.secret }
  }.getOrNull()

  private fun installTools(): File {
    tools?.let { return it }
    val manifest = JSONObject(context.assets.open("NativeComputer/runtime.json").bufferedReader().use { it.readText() })
    val id = manifest.getString("id")
    require(id.matches(Regex("[a-f0-9]{64}")) && manifest.getInt("version") == 1)
    val directory = File(runtime, "tools/$id")
    val ready = File(directory, ".ready")
    check(directory.mkdirs() || directory.isDirectory)
    if (!ready.isFile) {
      fun copy(asset: String, target: File) {
        val children = context.assets.list(asset).orEmpty()
        if (children.isNotEmpty()) {
          check(target.mkdirs() || target.isDirectory)
          children.forEach { copy("$asset/$it", File(target, it)) }
        } else {
          check(target.parentFile!!.mkdirs() || target.parentFile!!.isDirectory)
          val pending = File(target.parentFile, target.name + ".aglit-pending")
          try {
            context.assets.open(asset).use { input -> pending.outputStream().use { input.copyTo(it) } }
            if (target.parentFile?.name == "bin") pending.setExecutable(true, true)
            pending.setReadOnly()
            Os.rename(pending.path, target.path)
          } finally { pending.delete() }
        }
      }
      copy("NativeComputer/usr", directory)
    }
    for (name in manifest.getJSONArray("scripts").let { values -> (0 until values.length()).map { values.getString(it) } }) {
      require(!name.startsWith("/") && name.split('/').none { it == ".." })
      File(directory, name).setExecutable(true, true)
    }
    val dataLinks = manifest.getJSONObject("links")
    for (name in dataLinks.keys()) {
      val destination = dataLinks.getString(name)
      require(listOf(name, destination).all { !it.startsWith("/") && it.split('/').none { part -> part == ".." } })
      val target = File(directory, name)
      target.parentFile!!.mkdirs()
      Files.deleteIfExists(target.toPath())
      Os.symlink(File(directory, destination).path, target.path)
    }
    // APK installation may move nativeLibraryDir; always refresh these links.
    val executables = manifest.getJSONObject("executables")
    for (name in executables.keys()) {
      require(!name.startsWith("/") && name.split('/').none { it == ".." })
      val filename = executables.getString(name)
      require(filename.matches(Regex("libaglit_tool_[a-zA-Z0-9_]+\\.so")))
      val source = File(nativeDirectory, filename)
      check(source.isFile) { "Packaged native executable missing" }
      val target = File(directory, name)
      target.parentFile!!.mkdirs()
      Files.deleteIfExists(target.toPath())
      Os.symlink(source.path, target.path)
    }
    for ((name, source) in mapOf("env" to "/system/bin/env", "sh" to File(nativeDirectory, "libaglit_tool_bin_bash.so").path)) {
      val target = File(directory, "bin/$name")
      Files.deleteIfExists(target.toPath())
      Os.symlink(source, target.path)
    }
    ready.writeText(id)
    tools = directory
    return directory
  }
  @ReactMethod fun open(namespace: String, computer: String, promise: Promise) = submit(promise) {
    check(BuildConfig.AGLIT_NATIVE_COMPUTER_ENABLED) { "Install a native-computer Android build" }
    installTools()
    val key = scope(namespace, computer)
    val entry = synchronized(computers) {
      computers[key]?.also { check(!it.deleted) { "This employee was permanently deleted" } }
        ?: run {
          val used = computers.values.filter { !it.deleted }.map { it.slot }.toSet()
          val slot = (0..31).firstOrNull { it !in used } ?: error("Native computer limit reached")
          Computer(key, computer, slot).also { entry ->
            check(entry.home.mkdirs() || entry.home.isDirectory)
            check(entry.temporary.mkdirs() || entry.temporary.isDirectory)
            computers[key] = entry
            previews.execute { acceptPreviews(entry) }
          }
        }
    }
    Arguments.createMap().apply { putString("handle", entry.handle); putString("origin", entry.origin) }
  }
  private fun workspace(computer: Computer, value: String): File {
    require(value.length <= 512 && value.none { it.code < 32 } && value.startsWith('/')) { "Absolute workspace path required" }
    val prefix = when {
      value == "/home/mobile" || value.startsWith("/home/mobile/") -> "/home/mobile"
      value == "/tmp" || value.startsWith("/tmp/") -> "/tmp"
      else -> error("Use /home/mobile or /tmp")
    }
    val root = if (prefix == "/tmp") computer.temporary else computer.home
    val result = File(root, value.removePrefix(prefix).trimStart('/')).canonicalFile
    require(result == root.canonicalFile || result.path.startsWith(root.canonicalPath + "/")) { "Path is outside this workspace" }
    return result
  }
  private fun read(file: File): String {
    check(file.exists()) { "No such file or directory" }
    check(file.isFile && file.length() <= 1024 * 1024) { "Open a regular text file of at most 256K characters" }
    val text = file.readText()
    require(text.length <= 262144) { "Open a file of at most 256K characters" }
    return text
  }
  private fun groupAlive(group: Int, token: String): Boolean {
    // Check the retained group still has one of our tagged, same-UID children.
    // Never send a signal to an arbitrary caller-supplied or recycled PID.
    return File("/proc").listFiles().orEmpty().any { directory ->
      directory.name.toIntOrNull() != null && runCatching {
        if (Os.stat(directory.path).st_uid != Os.getuid()) false else {
          val stat = File(directory, "stat").readText().substringAfterLast(") ").split(' ')
          stat[2].toInt() == group && File(directory, "environ").readText().split('\u0000').contains("AGLIT_COMPUTER_JOB=$token")
        }
      }.getOrDefault(false)
    }
  }
  private fun stop(computer: Computer, token: String) {
    val group = computer.groups[token] ?: return
    if (groupAlive(group, token)) runCatching { Os.kill(-group, OsConstants.SIGKILL) }
    computer.jobs[token]?.process?.destroy()
    computer.groups.remove(token)
  }
  private fun execute(computer: Computer, request: JSONObject): JSONObject {
    computer.groups.entries.removeAll { (token, group) -> !computer.jobs.containsKey(token) && !groupAlive(group, token) }
    require(computer.jobs.size < 8 && computer.groups.size < 64) { "Finish existing commands before starting more" }
    val command = request.getString("command")
    require(command.isNotBlank() && command.length <= 16000 && !command.contains('\u0000')) { "Bounded command required" }
    val cwd = request.getString("cwd")
    require(cwd.startsWith("/") && cwd.length <= 512 && cwd.none { it.code < 32 }) { "Absolute working directory required" }
    val token = UUID.randomUUID().toString().replace("-", "")
    val cwdFile = File(computer.temporary, ".cwd-$token")
    val exitFile = File(computer.temporary, ".exit-$token")
    val usr = installTools()
    val wrapper = "trap 'status=$?; pwd -P > \"$2\"; printf \"%s\" \"\$status\" > \"$3\"' EXIT\neval -- \"$1\""
    val args = listOf(File(nativeDirectory, "libaglit_computer_launcher.so").path,
      File(nativeDirectory, "libaglit_tool_bin_proot.so").path,
      "-b", "${usr.path}:/usr", "-b", "${usr.path}:/data/data/com.termux/files/usr",
      "-b", "${computer.home.path}:/home/mobile", "-b", "${computer.temporary.path}:/tmp",
      "-w", cwd, "/usr/bin/bash", "--noprofile", "--norc", "-c", wrapper, "aglit", command, "/tmp/${cwdFile.name}", "/tmp/${exitFile.name}")
    val builder = ProcessBuilder(args).directory(computer.home).redirectErrorStream(true)
    builder.environment().apply {
      clear()
      putAll(mapOf("HOME" to "/home/mobile", "USER" to "mobile", "LOGNAME" to "mobile",
        "PATH" to "/home/mobile/.local/bin:/usr/bin:/system/bin",
        "NPM_CONFIG_PREFIX" to "/home/mobile/.local", "NPM_CONFIG_CACHE" to "/home/mobile/.npm", "LANG" to "C.UTF-8", "TERM" to "dumb", "TMPDIR" to "/tmp",
        "ANDROID_ROOT" to "/system", "ANDROID_DATA" to "/data",
        "LD_LIBRARY_PATH" to "${usr.path}/lib:${nativeDirectory.path}",
        "LD_PRELOAD" to File(nativeDirectory, "libaglit_computer_ports.so").path,
        "PROOT_LOADER" to File(nativeDirectory, "libaglit_tool_libexec_proot_loader.so").path,
        "PROOT_TMP_DIR" to computer.temporary.path, "PROOT_NO_SECCOMP" to "1",
        "AGLIT_COMPUTER_PORT" to computer.port.toString(), "PORT" to "8000",
        "AGLIT_COMPUTER_JOB" to token))
    }
    val process = builder.start()
    process.outputStream.close()
    val input = process.inputStream.bufferedReader()
    val receipt = input.readLine().orEmpty()
    val group = receipt.removePrefix("AGLIT_PROCESS_GROUP=").toIntOrNull()
    if (!receipt.startsWith("AGLIT_PROCESS_GROUP=") || group == null || group <= 1) {
      process.destroy(); error("Native command did not return its process receipt")
    }
    val job = Job(process, group, cwd, cwdFile, exitFile)
    computer.jobs[token] = job; computer.groups[token] = group
    readers.execute {
      try {
        val buffer = CharArray(4096)
        input.use { while (true) { val count = it.read(buffer); if (count < 0) break; job.append(String(buffer, 0, count)) } }
      } catch (_: java.io.IOException) { } finally { job.drained = true }
    }
    readers.execute { job.exit = process.waitFor() }
    return JSONObject().put("job", token)
  }
  private fun result(computer: Computer, request: JSONObject): JSONObject {
    val token = request.getString("job")
    require(token.matches(Regex("[a-f0-9]{32}")))
    val job = computer.jobs[token] ?: error("Command expired or belongs to another computer")
    if (request.getString("action") == "cancel" || android.os.SystemClock.elapsedRealtime() - job.started > 600000) stop(computer, token)
    // PRoot must remain alive to trace background children after Bash exits.
    // Complete the command from Bash's own receipt while retaining its group
    // for later agent deletion. Give the output reader one poll to drain.
    val shellExit = if (job.exitFile.isFile && job.exitFile.length() <= 16) job.exitFile.readText().trim().toIntOrNull() else null
    if (shellExit != null && job.shellFinishedAt == null) job.shellFinishedAt = android.os.SystemClock.elapsedRealtime()
    val code = if (job.drained && job.exit != null) job.exit else
      if (shellExit != null && android.os.SystemClock.elapsedRealtime() - job.shellFinishedAt!! >= 200) shellExit else null
    val cwd = if (code != null && job.cwdFile.isFile) runCatching {
      job.cwdFile.readText().trim().also { require(it.startsWith("/") && it.length <= 512 && it.none { c -> c.code < 32 }) }
    }.getOrDefault(job.cwd) else job.cwd
    val result = synchronized(job) {
      JSONObject().put("text", job.output).put("exit_code", code ?: JSONObject.NULL)
        .put("cwd", cwd).put("truncated", job.truncated).also { job.output = ""; job.truncated = false }
    }
    if (code != null) { computer.jobs.remove(token); job.cwdFile.delete(); job.exitFile.delete() }
    return result
  }
  private fun removeTree(root: File) {
    // Files.walkFileTree does not follow symbolic links into another workspace.
    if (!Files.exists(root.toPath(), java.nio.file.LinkOption.NOFOLLOW_LINKS)) return
    Files.walkFileTree(root.toPath(), object : SimpleFileVisitor<Path>() {
      override fun visitFile(file: Path, attrs: BasicFileAttributes): FileVisitResult { Files.delete(file); return FileVisitResult.CONTINUE }
      override fun postVisitDirectory(dir: Path, error: java.io.IOException?): FileVisitResult {
        if (error != null) throw error
        Files.delete(dir); return FileVisitResult.CONTINUE
      }
    })
  }
  private fun delete(computer: Computer): JSONObject {
    val groups = computer.groups.toMap()
    groups.keys.forEach { stop(computer, it) }
    val deadline = android.os.SystemClock.elapsedRealtime() + 5000
    while (groups.any { (token, group) -> groupAlive(group, token) } && android.os.SystemClock.elapsedRealtime() < deadline) Thread.sleep(20)
    check(groups.none { (token, group) -> groupAlive(group, token) }) { "Computer background process did not stop" }
    computer.jobs.values.forEach { check(it.process.waitFor(5, TimeUnit.SECONDS)) { "Computer command did not stop" } }
    require(computer.root.canonicalPath == File(runtime, "computers/${computer.scope}").absolutePath) { "Unsafe computer deletion path" }
    removeTree(computer.root)
    computer.deleted = true; computer.server.close(); computer.jobs.clear()
    return JSONObject().put("deleted", true)
  }
  private fun handle(computer: Computer, request: JSONObject): JSONObject {
    val action = request.getString("action")
    if (action == "execute") return execute(computer, request)
    if (action == "poll" || action == "cancel") return result(computer, request)
    if (action == "delete") return delete(computer)
    val path = request.getString("path")
    val target = workspace(computer, path)
    when (action) {
      "read" -> return JSONObject().put("text", read(target))
      "list" -> {
        check(target.isDirectory) { "No such file or directory" }
        val entries = target.listFiles() ?: error("Could not list directory")
        require(entries.size <= 1000) { "Directory has more than 1000 entries" }
        return JSONObject().put("entries", JSONArray(entries.sortedWith(compareBy<File> { !it.isDirectory }.thenBy { it.name }).map {
          JSONObject().put("name", it.name).put("path", path.trimEnd('/') + "/" + it.name).put("kind", if (it.isDirectory) "directory" else "file")
        }))
      }
      "write" -> {
        val content = request.getString("content"); require(content.length <= 262144)
        if (request.has("expected_content")) check(read(target) == request.getString("expected_content")) { "This file changed. Reopen it before saving." }
        val temporary = File.createTempFile(".aglit-", ".pending", target.parentFile)
        try {
          temporary.outputStream().use { output -> output.write(content.toByteArray()); output.fd.sync() }
          Os.rename(temporary.path, target.path)
        } finally { temporary.delete() }
      }
      "mkdir" -> check(target.mkdir()) { "Could not create directory" }
      "remove" -> {
        require(target != computer.home && target != computer.temporary) { "Cannot remove a workspace root" }
        check(target.delete()) { "Could not remove file or nonempty directory" }
      }
      else -> error("Unknown native computer action")
    }
    return JSONObject()
  }
  @ReactMethod fun exchange(handle: String, message: String, promise: Promise) = submit(promise) {
    val computer = owned(handle)
    require(message.length <= 8 * 1024 * 1024 && !message.contains('\n')) { "Bounded computer frame required" }
    val request = JSONObject(message)
    val id = request.getString("id")
    require(id.matches(Regex("[a-zA-Z0-9-]{1,64}")) && request.getInt("version") == 1)
    val response = JSONObject().put("version", 1).put("id", id)
    try { response.put("result", this.handle(computer, request)) }
    catch (error: Exception) { response.put("error", (error.message ?: "Native computer operation failed").take(1024)) }
    response.toString()
  }
  private fun connectProject(computer: Computer): Socket {
    var failure: java.io.IOException? = null
    for (host in listOf("127.0.0.1", "::1")) {
      val socket = Socket()
      try { socket.connect(java.net.InetSocketAddress(host, computer.port), 1000); return socket }
      catch (error: java.io.IOException) { failure = error; socket.close() }
    }
    throw failure ?: java.io.IOException("Start a web server on port 8000")
  }
  @ReactMethod fun waitForPreview(handle: String, promise: Promise) = submit(promise) {
    connectProject(owned(handle)).close()
    null
  }
  @ReactMethod fun deleteComputerAssets(namespace: String, computer: String, promise: Promise) = submit(promise) {
    val key = scope(namespace, computer)
    val entry = synchronized(computers) { computers[key] }
    check(entry == null || entry.deleted) { "Stop and delete this computer first" }
    if (android.os.Build.VERSION.SDK_INT >= 26) {
      val root = File(runtime, "computers/$key")
      require(root.canonicalPath == root.absolutePath) { "Unsafe computer deletion path" }
      removeTree(root)
    }
    null
  }
  private fun acceptPreviews(computer: Computer) {
    while (!closed && !computer.deleted) {
      val socket = try { computer.server.accept() } catch (_: java.io.IOException) { break }
      if (!previewCapacity.tryAcquire()) { socket.close(); continue }
      previews.execute { try { proxy(computer, socket) } finally { socket.close(); previewCapacity.release() } }
    }
  }
  private fun proxy(computer: Computer, client: Socket) {
    client.soTimeout = 30000
    val input = client.getInputStream()
    val header = ByteArrayOutputStream()
    var ending = 0
    while (header.size() < 65536) {
      val byte = input.read(); if (byte < 0) return
      header.write(byte)
      ending = (ending shl 8) or byte
      if (ending == 0x0d0a0d0a) break
    }
    if (ending != 0x0d0a0d0a) return
    val lines = header.toString("ISO-8859-1").split("\r\n")
    val cookieName = "aglit_container_${computer.slot}"
    val cookies = lines.filter { it.startsWith("Cookie:", true) }.flatMap { it.substringAfter(':').split(';') }.map { it.trim() }
    val authenticated = cookies.any { it.startsWith("$cookieName=") && MessageDigest.isEqual(it.substringAfter('=').toByteArray(), computer.secret.toByteArray()) }
    if (!authenticated || computer.deleted) {
      client.getOutputStream().write("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray()); return
    }
    var responseStarted = false
    try {
      connectProject(computer).use { upstream ->
        upstream.soTimeout = 30000
        val upgrade = lines.any { it.startsWith("Upgrade:", true) }
        val sanitized = lines.filterNot { it.startsWith("Cookie:", true) ||
          (!upgrade && (it.startsWith("Connection:", true) || it.startsWith("Proxy-Connection:", true))) }.toMutableList()
        if (!upgrade) sanitized.add(1, "Connection: close")
        val projectCookies = cookies.filterNot { it.substringBefore('=').startsWith("aglit_container_") }.joinToString("; ")
        if (projectCookies.isNotEmpty()) sanitized.add(1, "Cookie: $projectCookies")
        upstream.getOutputStream().write(sanitized.joinToString("\r\n").toByteArray(Charsets.ISO_8859_1))
        val sender = readers.submit { runCatching { input.copyTo(upstream.getOutputStream()); upstream.shutdownOutput() } }
        try {
          val response = upstream.getInputStream()
          val first = response.read()
          if (first >= 0) {
            client.getOutputStream().write(first); responseStarted = true
            response.copyTo(client.getOutputStream())
          }
        } finally { client.close(); upstream.close(); sender.cancel(true) }
      }
    } catch (_: java.io.IOException) {
      if (!responseStarted) runCatching { client.getOutputStream().write("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray()) }
    }
  }
  override fun invalidate() {
    closed = true
    synchronized(computers) { computers.values.forEach { computer ->
      computer.groups.keys.toList().forEach { stop(computer, it) }
      computer.server.close()
    } }
    queue.shutdownNow(); readers.shutdownNow(); previews.shutdownNow()
    super.invalidate()
  }
}
