package ai.aglit.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.os.Build
import android.util.Log
import android.util.Base64
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.common.LifecycleState
import com.facebook.react.modules.core.DeviceEventManagerModule
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject
import org.json.JSONTokener
import java.io.File
import java.lang.ref.WeakReference
import java.security.SecureRandom
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

class MobileVoiceSessionModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext), LifecycleEventListener {
  private var activeSession: ReadableMap? = null
  private val okHttpClient = OkHttpClient.Builder()
    .pingInterval(20, TimeUnit.SECONDS)
    .build()
  @Volatile private var webSocket: WebSocket? = null
  @Volatile private var audioRecord: AudioRecord? = null
  @Volatile private var captureThread: Thread? = null
  @Volatile private var aesKey: ByteArray? = null
  private var voiceChannelNonce: String? = null
  private var voiceSendSequence = 0L
  private var voiceSendClosed = false
  private var voiceReceiveSequence = 0L
  private var voiceReceiveClosed = false
  private var voiceChannelFailed = false
  private val voiceWriteLock = Any()
  @Volatile private var lastAudioLevelEventAtMs: Long = 0
  @Volatile private var sentAudioFrameCount: Long = 0
  @Volatile private var lastNativeLogAtMs: Long = 0
  @Volatile private var lastTransportOptions: ReadableMap? = null
  @Volatile private var transportStoppedExplicitly: Boolean = false
  @Volatile private var reconnectAttemptCount: Int = 0
  @Volatile private var reconnectScheduled: Boolean = false
  private val secureRandom = SecureRandom()
  private val mediaPlayers = mutableSetOf<MediaPlayer>()

  companion object {
    private const val MAX_WEBSOCKET_QUEUE_BYTES = 256 * 1024L
    private const val AUDIO_LEVEL_EVENT_INTERVAL_MS = 100L
    private const val MAX_RECONNECT_ATTEMPTS = 4
    private const val TAG = "MobileVoiceSession"
    @Volatile private var activeModuleRef: WeakReference<MobileVoiceSessionModule>? = null

    fun stopActiveSessionFromNotification() {
      activeModuleRef?.get()?.stopFromForegroundNotification()
    }
  }

  init {
    activeModuleRef = WeakReference(this)
    reactContext.addLifecycleEventListener(this)
  }

  override fun onHostResume() {}

  override fun onHostPause() {
    if (!BuildConfig.AGLIT_FOREGROUND_SERVICES_ENABLED && (activeSession != null || lastTransportOptions != null)) {
      stopFromForegroundNotification("app_backgrounded")
    }
  }

  override fun onHostDestroy() { onHostPause() }

  override fun invalidate() {
    reactContext.removeLifecycleEventListener(this)
    if (activeModuleRef?.get() === this) {
      activeModuleRef = null
    }
    super.invalidate()
  }

  override fun getName(): String = "MobileVoiceSessionModule"

  @ReactMethod
  fun addListener(eventName: String) {
    // Required by NativeEventEmitter.
  }

  @ReactMethod
  fun removeListeners(count: Int) {
    // Required by NativeEventEmitter.
  }

  @ReactMethod
  fun startVoiceSession(options: ReadableMap, promise: Promise) {
    val employeeId = options.getStringOrNull("employeeId")
    val sessionId = options.getStringOrNull("sessionId")
    if (employeeId.isNullOrBlank() || sessionId.isNullOrBlank()) {
      promise.reject("INVALID_ARGUMENTS", "employeeId and sessionId are required")
      return
    }

    try {
      activeSession = options
      startForegroundSession(employeeId, sessionId, options.getStringOrNull("title"))
      promise.resolve(
        Arguments.createMap().apply {
          putBoolean("active", true)
          putString("platform", "android")
          putString("sessionId", sessionId)
        }
      )
    } catch (error: Exception) {
      promise.reject("VOICE_SESSION_ERROR", "Failed to start native voice session", error)
    }
  }

  @ReactMethod
  fun updateVoiceSessionState(options: ReadableMap, promise: Promise) {
    if (!BuildConfig.AGLIT_FOREGROUND_SERVICES_ENABLED) {
      promise.resolve(false)
      return
    }
    val session = activeSession
    val sessionId = options.getStringOrNull("sessionId")
    if (session == null || sessionId != session.getStringOrNull("sessionId")) {
      promise.resolve(false)
      return
    }
    val intent = Intent(reactContext, MobileVoiceForegroundService::class.java).apply {
      putExtra(MobileVoiceForegroundService.EXTRA_TITLE, session.getStringOrNull("title"))
      putExtra(MobileVoiceForegroundService.EXTRA_SESSION_ID, sessionId)
      putExtra(MobileVoiceForegroundService.EXTRA_MICROPHONE_ACTIVE, true)
      putExtra(MobileVoiceForegroundService.EXTRA_SPEAKING, options.hasKey("speaking") && options.getBoolean("speaking"))
      options.getStringOrNull("previewJpeg")?.takeIf { it.length <= 150000 }?.let {
        putExtra(MobileVoiceForegroundService.EXTRA_PREVIEW_JPEG, it)
      }
    }
    try {
      reactContext.startService(intent)
      promise.resolve(true)
    } catch (error: Exception) {
      // A display update can race with teardown or Android background limits.
      // Never let a notification failure crash the active voice controller.
      promise.reject("VOICE_INDICATOR_ERROR", "Failed to update voice indicator", error)
    }
  }

  @ReactMethod
  fun stopVoiceSession(promise: Promise) {
    try {
      transportStoppedExplicitly = true
      stopVoiceTransportInternal()
      activeSession = null
      stopForegroundSession()
      promise.resolve(true)
    } catch (error: Exception) {
      promise.reject("VOICE_SESSION_ERROR", "Failed to stop voice session", error)
    }
  }

  @ReactMethod
  fun getCurrentVoiceSession(promise: Promise) {
    val session = activeSession
    if (session == null) {
      promise.resolve(Arguments.createMap().apply { putBoolean("active", false) })
      return
    }
    promise.resolve(
      Arguments.createMap().apply {
        putBoolean("active", true)
        putString("employeeId", session.getStringOrNull("employeeId"))
        putString("sessionId", session.getStringOrNull("sessionId"))
        putString("title", session.getStringOrNull("title"))
      }
    )
  }

  @ReactMethod
  fun startVoiceTransport(options: ReadableMap, promise: Promise) {
    val wsUrl = options.getStringOrNull("wsUrl")
    val configJson = options.getStringOrNull("configJson")
    if (wsUrl.isNullOrBlank() || configJson.isNullOrBlank()) {
      promise.reject("INVALID_ARGUMENTS", "wsUrl and configJson are required")
      return
    }
    val employeeId = options.getStringOrNull("employeeId")
    val sessionId = options.getStringOrNull("sessionId")

    try {
      transportStoppedExplicitly = false
      lastTransportOptions = options
      reconnectAttemptCount = 0
      stopVoiceTransportInternal(clearStoredOptions = false)
      aesKey = options.getStringOrNull("aesKeyBase64")?.takeIf { it.isNotBlank() }?.let {
        Base64.decode(it, Base64.DEFAULT)
      }
      require(aesKey?.size == 32 && android.net.Uri.parse(wsUrl).getQueryParameter("e2e") == "1") {
        "Encrypted native voice requires a 256-bit session key"
      }
      voiceChannelNonce = android.net.Uri.parse(wsUrl).getQueryParameter("_nonce")
      require(voiceChannelNonce?.matches(Regex("^[A-Za-z0-9+/_=-]{16,128}$")) == true) { "Signed voice channel required" }
      voiceSendSequence = 0L
      voiceSendClosed = false
      voiceReceiveSequence = 0L
      voiceReceiveClosed = false
      voiceChannelFailed = false
      if (!employeeId.isNullOrBlank() && !sessionId.isNullOrBlank()) {
        startForegroundSession(employeeId, sessionId, options.getStringOrNull("title"))
      }

      val requestBuilder = Request.Builder().url(wsUrl)
      if (options.hasKey("headers")) {
        options.getMap("headers")?.let { headers ->
          val iterator = headers.keySetIterator()
          while (iterator.hasNextKey()) {
            val key = iterator.nextKey()
            val value = headers.getStringOrNull(key)
            if (key.isNotBlank() && !value.isNullOrBlank()) {
              requestBuilder.header(key, value)
            }
          }
        }
      }
      val request = requestBuilder.build()
      webSocket = okHttpClient.newWebSocket(request, object : WebSocketListener() {
        override fun onOpen(ws: WebSocket, response: Response) {
          Log.i(TAG, "voice websocket opened sessionId=${sessionId ?: "unknown"}")
          val sent = synchronized(voiceWriteLock) {
            encryptJson(configJson)?.let { ws.send(it) } == true
          }
          if (!sent) {
            rejectUnencryptedFrame(ws)
            return
          }
          startAudioCapture(ws)
        }

        override fun onMessage(ws: WebSocket, text: String) {
          if (ws !== webSocket || transportStoppedExplicitly) return
          val plaintext = decryptJson(text)
          if (plaintext == null) {
            rejectUnencryptedFrame(ws)
            return
          }
          if (voiceReceiveClosed) {
            transportStoppedExplicitly = true
            stopVoiceTransportInternal()
            return
          }
          emitEvent(Arguments.createMap().apply {
            putString("type", "json")
            putString("payloadJson", plaintext)
          })
        }

        override fun onMessage(ws: WebSocket, bytes: ByteString) {
          if (ws !== webSocket || transportStoppedExplicitly) return
          val data = decryptIfNeeded(bytes.toByteArray())
          if (data == null) {
            rejectUnencryptedFrame(ws)
            return
          }
          Log.i(TAG, "tts audio received bytes=${data.size}")
          playAudio(data)
          emitEvent(Arguments.createMap().apply {
            putString("type", "tts_audio")
            putInt("byteLength", data.size)
          })
        }

        override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
          Log.w(TAG, "voice websocket failed: ${t.message ?: "unknown"}")
          handleTransportFailure("websocket failure", t)
        }

        override fun onClosed(ws: WebSocket, code: Int, reason: String) {
          Log.i(TAG, "voice websocket closed code=$code reason=$reason")
          stopAudioCapture()
          if (!transportStoppedExplicitly) {
            handleTransportFailure("websocket closed", RuntimeException(reason.ifBlank { "closed" }))
          }
        }
      })

      promise.resolve(
        Arguments.createMap().apply {
          putBoolean("active", true)
          putString("platform", "android")
          putString("sessionId", sessionId)
        }
      )
    } catch (error: Exception) {
      stopVoiceTransportInternal()
      promise.reject("VOICE_TRANSPORT_ERROR", "Failed to start native voice transport", error)
    }
  }

  @ReactMethod
  fun stopVoiceTransport(promise: Promise) {
    transportStoppedExplicitly = true
    stopVoiceTransportInternal()
    activeSession = null
    stopForegroundSession()
    promise.resolve(true)
  }

  @ReactMethod
  fun sendVoiceTransportMessage(messageJson: String, promise: Promise) {
    val sent = synchronized(voiceWriteLock) {
      encryptJson(messageJson)?.let { webSocket?.send(it) } == true
    }
    if (!sent) {
      handleTransportFailure("message send", RuntimeException("websocket not accepting message"))
    }
    promise.resolve(sent)
  }

  private fun startForegroundSession(employeeId: String, sessionId: String, title: String?) {
    if (!BuildConfig.AGLIT_FOREGROUND_SERVICES_ENABLED) {
      check(reactContext.lifecycleState == LifecycleState.RESUMED) { "Keep Aglit open to use Voice." }
      return
    }
    val intent = Intent(reactContext, MobileVoiceForegroundService::class.java).apply {
      putExtra(MobileVoiceForegroundService.EXTRA_EMPLOYEE_ID, employeeId)
      putExtra(MobileVoiceForegroundService.EXTRA_SESSION_ID, sessionId)
      putExtra(MobileVoiceForegroundService.EXTRA_TITLE, title?.takeIf { it.isNotBlank() } ?: "Aglit voice")
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      reactContext.startForegroundService(intent)
    } else {
      reactContext.startService(intent)
    }
  }

  private fun stopForegroundSession() {
    if (!BuildConfig.AGLIT_FOREGROUND_SERVICES_ENABLED) return
    reactContext.stopService(Intent(reactContext, MobileVoiceForegroundService::class.java))
  }

  private fun stopFromForegroundNotification(reason: String = "notification_action") {
    val endedSessionId = activeSession?.getStringOrNull("sessionId") ?: lastTransportOptions?.getStringOrNull("sessionId")
    transportStoppedExplicitly = true
    stopVoiceTransportInternal()
    activeSession = null
    emitEvent(Arguments.createMap().apply {
      putString("type", "voice_session_stopped")
      putString("sessionId", endedSessionId)
      putString("reason", reason)
    })
  }

  @SuppressLint("MissingPermission")
  private fun startAudioCapture(ws: WebSocket) {
    if (
      ContextCompat.checkSelfPermission(reactContext, Manifest.permission.RECORD_AUDIO) !=
        PackageManager.PERMISSION_GRANTED
    ) {
      emitError("Microphone permission denied")
      return
    }

    val sampleRate = 16_000
    val minBuffer = AudioRecord.getMinBufferSize(
      sampleRate,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT
    )
    val bufferSize = maxOf(minBuffer, 4096)
    val recorder = AudioRecord(
      MediaRecorder.AudioSource.VOICE_COMMUNICATION,
      sampleRate,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
      bufferSize
    )
    audioRecord = recorder
    sentAudioFrameCount = 0
    lastNativeLogAtMs = 0
    recorder.startRecording()
    Log.i(TAG, "voice capture started bufferSize=$bufferSize")
    captureThread = Thread {
      val buffer = ByteArray(bufferSize)
      while (!Thread.currentThread().isInterrupted && audioRecord === recorder) {
        val read = recorder.read(buffer, 0, buffer.size)
        if (read <= 0) {
          continue
        }
        if (ws.queueSize() > MAX_WEBSOCKET_QUEUE_BYTES) {
          continue
        }
        emitAudioLevel(buffer, read)
        val pcm = buffer.copyOf(read)
        val sent = synchronized(voiceWriteLock) {
          if (ws !== webSocket || transportStoppedExplicitly) false
          else encryptIfNeeded(pcm)?.let { payload ->
            val accepted = ws.send(ByteString.of(*payload))
            if (accepted) noteAudioFrameSent(payload.size)
            accepted
          } ?: false
        }
        if (!sent) {
          rejectUnencryptedFrame(ws)
          break
        }
      }
    }.apply {
      name = "AglitVoiceCapture"
      start()
    }
  }

  private fun handleTransportFailure(stage: String, error: Throwable) {
    if (transportStoppedExplicitly) return
    transportStoppedExplicitly = true
    stopVoiceTransportInternal()
    // Request proofs are single use; the caller must provide a fresh signed WebSocket URL.
    emitError("Voice disconnected; reconnect with a fresh secure session")
  }

  private fun stopVoiceTransportInternal(clearStoredOptions: Boolean = true) {
    if (transportStoppedExplicitly && !voiceChannelFailed) synchronized(voiceWriteLock) {
      closeVoiceJson()?.let { webSocket?.send(it) }
    }
    stopAudioCapture()
    webSocket?.close(1000, "native voice transport stopped")
    webSocket = null
    aesKey = null
    voiceChannelNonce = null
    voiceSendSequence = 0L
    voiceSendClosed = false
    voiceReceiveSequence = 0L
    voiceReceiveClosed = false
    voiceChannelFailed = false
    reconnectScheduled = false
    if (clearStoredOptions) {
      lastTransportOptions = null
      reconnectAttemptCount = 0
    }
    synchronized(mediaPlayers) {
      mediaPlayers.forEach { player ->
        try {
          player.stop()
          player.release()
        } catch (_: Exception) {
        }
      }
      mediaPlayers.clear()
    }
  }

  private fun stopAudioCapture() {
    captureThread?.interrupt()
    captureThread = null
    audioRecord?.let { recorder ->
      try {
        recorder.stop()
      } catch (_: Exception) {
      }
      recorder.release()
    }
    audioRecord = null
    lastAudioLevelEventAtMs = 0
    Log.i(TAG, "voice capture stopped")
  }

  private fun noteAudioFrameSent(byteCount: Int) {
    sentAudioFrameCount += 1
    val now = System.currentTimeMillis()
    if (sentAudioFrameCount <= 3 || sentAudioFrameCount % 250L == 0L || now - lastNativeLogAtMs >= 10_000L) {
      lastNativeLogAtMs = now
      Log.i(TAG, "audio frame sent frames=$sentAudioFrameCount bytes=$byteCount")
    }
  }

  private fun rejectUnencryptedFrame(ws: WebSocket) {
    if (ws !== webSocket) return
    transportStoppedExplicitly = true
    emitError("Voice encryption verification failed; reconnect the secure session")
    stopVoiceTransportInternal()
  }

  // Wire-compatible native adapter for packages/crypto remote-channel-binding.
  private fun encodeVoiceFrame(payload: Any): ByteArray? {
    val channel = voiceChannelNonce ?: return null
    if (voiceSendClosed || voiceSendSequence >= 9007199254740991L) return null
    val encoded = JSONObject().apply {
      put("_aglitFrame", 2); put("channel", "voice"); put("direction", "request")
      put("requestNonce", channel); put("sequence", voiceSendSequence); put("done", false); put("payload", payload)
    }.toString().toByteArray(Charsets.UTF_8)
    voiceSendSequence += 1
    return encoded
  }

  private fun decodeVoiceFrame(data: ByteArray): Any? {
    if (voiceChannelFailed || voiceReceiveClosed) { voiceChannelFailed = true; return null }
    val channel = voiceChannelNonce ?: return null
    return try {
      val frame = JSONObject(data.toString(Charsets.UTF_8))
      val sequence = frame.opt("sequence") as? Number
      val done = frame.opt("done") as? Boolean
      if (frame.opt("_aglitFrame") != 2 || frame.optString("channel") != "voice" || frame.has("httpStatus") ||
          frame.optString("direction") != "response" || frame.optString("requestNonce") != channel ||
          sequence?.toDouble() != voiceReceiveSequence.toDouble() || done == null ||
          (if (done) frame.has("payload") else !frame.has("payload"))) {
        voiceChannelFailed = true
        return null
      }
      voiceReceiveSequence += 1
      voiceReceiveClosed = done
      if (done) JSONObject.NULL else frame.get("payload")
    } catch (_: Exception) { voiceChannelFailed = true; null }
  }

  private fun encryptJson(text: String): String? {
    return try {
      val frame = encodeVoiceFrame(JSONTokener(text).nextValue()) ?: return null
      val encrypted = sealVoiceBytes(frame) ?: return null
      JSONObject().apply {
        put("_aglitEncrypted", true); put("algorithm", "AES-256-GCM")
        put("nonce", Base64.encodeToString(encrypted.copyOfRange(0, 12), Base64.NO_WRAP))
        put("ciphertext", Base64.encodeToString(encrypted.copyOfRange(12, encrypted.size), Base64.NO_WRAP))
      }.toString()
    } catch (_: Exception) { null }
  }

  private fun closeVoiceJson(): String? {
    val channel = voiceChannelNonce ?: return null
    if (voiceSendClosed || voiceSendSequence >= 9007199254740991L) return null
    voiceSendClosed = true
    val record = JSONObject().apply {
      put("_aglitFrame", 2); put("channel", "voice"); put("direction", "request")
      put("requestNonce", channel); put("sequence", voiceSendSequence); put("done", true)
    }
    val encrypted = sealVoiceBytes(record.toString().toByteArray(Charsets.UTF_8)) ?: return null
    return JSONObject().apply {
      put("_aglitEncrypted", true); put("algorithm", "AES-256-GCM")
      put("nonce", Base64.encodeToString(encrypted.copyOfRange(0, 12), Base64.NO_WRAP))
      put("ciphertext", Base64.encodeToString(encrypted.copyOfRange(12, encrypted.size), Base64.NO_WRAP))
    }.toString()
  }

  private fun decryptJson(text: String): String? {
    return try {
      val envelope = JSONObject(text)
      if (envelope.opt("_aglitEncrypted") != true || envelope.optString("algorithm") != "AES-256-GCM") return null
      val nonce = Base64.decode(envelope.getString("nonce"), Base64.DEFAULT)
      val ciphertext = Base64.decode(envelope.getString("ciphertext"), Base64.DEFAULT)
      if (nonce.size != 12 || ciphertext.size < 16) return null
      val decrypted = openVoiceBytes(nonce + ciphertext) ?: return null
      val payload = decodeVoiceFrame(decrypted) ?: return null
      if (payload is JSONObject && payload.has("_binary")) { voiceChannelFailed = true; return null }
      if (voiceReceiveClosed) "null" else (payload as? JSONObject)?.toString()
    } catch (_: Exception) { null }
  }

  private fun encryptIfNeeded(data: ByteArray): ByteArray? {
    if (aesKey == null) return null
    val payload = JSONObject().apply {
      put("_binary", true); put("encoding", "base64"); put("data", Base64.encodeToString(data, Base64.NO_WRAP))
    }
    return encodeVoiceFrame(payload)?.let { sealVoiceBytes(it) }
  }

  private fun decryptIfNeeded(data: ByteArray): ByteArray? {
    val decrypted = openVoiceBytes(data) ?: return null
    val payload = decodeVoiceFrame(decrypted) as? JSONObject ?: return null
    if (payload.opt("_binary") != true || payload.optString("encoding") != "base64") return null
    return try {
      val encoded = payload.getString("data")
      val audio = Base64.decode(encoded, Base64.DEFAULT)
      if (Base64.encodeToString(audio, Base64.NO_WRAP) != encoded) { voiceChannelFailed = true; null } else audio
    } catch (_: Exception) { voiceChannelFailed = true; null }
  }

  private fun sealVoiceBytes(data: ByteArray): ByteArray? {
    val key = aesKey ?: return null
    return try {
      val nonce = ByteArray(12)
      secureRandom.nextBytes(nonce)
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
      nonce + cipher.doFinal(data)
    } catch (_: Exception) { null }
  }

  private fun openVoiceBytes(data: ByteArray): ByteArray? {
    val key = aesKey ?: return null
    if (data.size < 28) return null
    return try {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, data.copyOfRange(0, 12)))
      cipher.doFinal(data.copyOfRange(12, data.size))
    } catch (_: Exception) { null }
  }

  private fun playAudio(data: ByteArray) {
    try {
      val file = File.createTempFile("aglit-voice-tts-", ".audio", reactContext.cacheDir)
      file.writeBytes(data)
      val player = MediaPlayer().apply {
        setDataSource(file.absolutePath)
        setOnCompletionListener {
          synchronized(mediaPlayers) {
            mediaPlayers.remove(it)
          }
          it.release()
          file.delete()
        }
        setOnErrorListener { mp, _, _ ->
          synchronized(mediaPlayers) {
            mediaPlayers.remove(mp)
          }
          mp.release()
          file.delete()
          true
        }
        prepare()
        start()
      }
      synchronized(mediaPlayers) {
        mediaPlayers.add(player)
      }
    } catch (error: Exception) {
      emitError("Failed to play voice audio: ${error.message ?: "unknown"}")
    }
  }

  private fun emitAudioLevel(buffer: ByteArray, byteCount: Int) {
    var sumSquares = 0.0
    var samples = 0
    var index = 0
    while (index + 1 < byteCount) {
      val sample = ((buffer[index + 1].toInt() shl 8) or (buffer[index].toInt() and 0xff)).toShort()
      val normalized = sample.toDouble() / 32768.0
      sumSquares += normalized * normalized
      samples += 1
      index += 2
    }
    if (samples <= 0) return
    val now = System.currentTimeMillis()
    if (now - lastAudioLevelEventAtMs < AUDIO_LEVEL_EVENT_INTERVAL_MS) {
      return
    }
    lastAudioLevelEventAtMs = now
    val level = kotlin.math.sqrt(sumSquares / samples).coerceIn(0.0, 1.0)
    emitEvent(Arguments.createMap().apply {
      putString("type", "audio_level")
      putDouble("audioLevel", (level * 2.5).coerceIn(0.0, 1.0))
    })
  }

  private fun emitError(message: String) {
    emitEvent(Arguments.createMap().apply {
      putString("type", "error")
      putString("message", message)
    })
  }

  private fun emitEvent(payload: com.facebook.react.bridge.WritableMap) {
    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("MobileVoiceTransportEvent", payload)
  }
}

private fun ReadableMap.getStringOrNull(key: String): String? =
  if (hasKey(key) && !isNull(key)) getString(key) else null
