package ai.aglit.mobile

import android.content.Intent
import android.os.Build
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap

class MobileVoiceSessionModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {
  private var activeSession: ReadableMap? = null

  override fun getName(): String = "MobileVoiceSessionModule"

  @ReactMethod
  fun startVoiceSession(options: ReadableMap, promise: Promise) {
    val agentId = options.getStringOrNull("agentId")
    val sessionId = options.getStringOrNull("sessionId")
    if (agentId.isNullOrBlank() || sessionId.isNullOrBlank()) {
      promise.reject("INVALID_ARGUMENTS", "agentId and sessionId are required")
      return
    }

    try {
      activeSession = options
      val intent = Intent(reactContext, MobileVoiceForegroundService::class.java).apply {
        putExtra(MobileVoiceForegroundService.EXTRA_AGENT_ID, agentId)
        putExtra(MobileVoiceForegroundService.EXTRA_SESSION_ID, sessionId)
        putExtra(
          MobileVoiceForegroundService.EXTRA_TITLE,
          options.getStringOrNull("title")?.takeIf { it.isNotBlank() } ?: "Aglit voice"
        )
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        reactContext.startForegroundService(intent)
      } else {
        reactContext.startService(intent)
      }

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
  fun stopVoiceSession(promise: Promise) {
    try {
      activeSession = null
      val intent = Intent(reactContext, MobileVoiceForegroundService::class.java).apply {
        action = MobileVoiceForegroundService.ACTION_STOP
      }
      reactContext.startService(intent)
      promise.resolve(true)
    } catch (error: Exception) {
      promise.reject("VOICE_SESSION_ERROR", "Failed to stop native voice session", error)
    }
  }

  @ReactMethod
  fun getCurrentVoiceSession(promise: Promise) {
    val session = activeSession
    if (session == null) {
      promise.resolve(
        Arguments.createMap().apply {
          putBoolean("active", false)
        }
      )
      return
    }
    promise.resolve(
      Arguments.createMap().apply {
        putBoolean("active", true)
        putString("agentId", session.getStringOrNull("agentId"))
        putString("sessionId", session.getStringOrNull("sessionId"))
        putString("title", session.getStringOrNull("title"))
      }
    )
  }
}

private fun ReadableMap.getStringOrNull(key: String): String? =
  if (hasKey(key) && !isNull(key)) getString(key) else null
