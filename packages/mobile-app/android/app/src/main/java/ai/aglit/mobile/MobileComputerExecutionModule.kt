package ai.aglit.mobile

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.common.LifecycleState
import com.facebook.react.modules.core.DeviceEventManagerModule

/** Lifetime protection for user-started work; this module does not execute tools. */
class MobileComputerExecutionModule(private val context: ReactApplicationContext) :
  ReactContextBaseJavaModule(context) {
  @Volatile private var invalidated = false
  private val ownedIds = mutableSetOf<String>() // Main/UI thread only.

  override fun getName() = "MobileComputerExecutionModule"

  @ReactMethod fun addListener(eventName: String) {}
  @ReactMethod fun removeListeners(count: Int) {}

  @ReactMethod
  fun begin(id: String, title: String, promise: Promise) {
    context.runOnUiQueueThread {
      if (invalidated) return@runOnUiQueueThread
      val activity = context.currentActivity
      if (context.lifecycleState != LifecycleState.RESUMED ||
          activity == null || activity.isFinishing || activity.isDestroyed) {
        promise.reject("EXECUTION_FOREGROUND_REQUIRED", "Start computer work while the app is open.")
        return@runOnUiQueueThread
      }
      if (id.isBlank() || id.length > 200 || id.any { it.code !in 32..126 } ||
          title.isBlank() || title.length > 160 || title.any { it.isISOControl() }) {
        promise.reject("EXECUTION_INVALID_ARGUMENT", "A bounded work ID and title are required.")
        return@runOnUiQueueThread
      }
      if (ownedIds.contains(id)) {
        promise.reject("EXECUTION_ALREADY_ACTIVE", "This work ID is already active.")
        return@runOnUiQueueThread
      }
      if (!MobileComputerExecutionService.notificationsEnabled(context)) {
        promise.reject("EXECUTION_NOTIFICATIONS_REQUIRED", "Enable Computer work notifications before running work in the background.")
        return@runOnUiQueueThread
      }
      ownedIds.add(id)
      MobileComputerExecutionService.begin(context, id, title.trim(), { error ->
        if (error != null) ownedIds.remove(id)
        if (!invalidated) {
          if (error == null) {
            promise.resolve("foreground-service")
          } else {
            promise.reject("EXECUTION_UNAVAILABLE", "Android could not protect this work in the background.", error)
          }
        }
      }, { reason ->
        ownedIds.remove(id)
        if (!invalidated && context.hasActiveReactInstance()) {
          context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit("MobileComputerExecutionExpired", Arguments.createMap().apply {
              putString("id", id)
              putString("reason", reason)
            })
        }
      })
    }
  }

  @ReactMethod
  fun progress(id: String) {
    context.runOnUiQueueThread {
      if (!invalidated && ownedIds.contains(id)) MobileComputerExecutionService.progress(id)
    }
  }

  @ReactMethod
  fun end(id: String, success: Boolean, promise: Promise) {
    context.runOnUiQueueThread {
      if (ownedIds.remove(id)) MobileComputerExecutionService.end(id)
      if (!invalidated) promise.resolve(null)
    }
  }

  override fun invalidate() {
    invalidated = true
    context.runOnUiQueueThread {
      ownedIds.toList().forEach { MobileComputerExecutionService.end(it) }
      ownedIds.clear()
    }
    super.invalidate()
  }
}
