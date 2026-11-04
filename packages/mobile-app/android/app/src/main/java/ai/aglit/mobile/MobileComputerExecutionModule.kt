package ai.aglit.mobile

import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.common.LifecycleState
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener

/** Lifetime protection for user-started work; this module does not execute tools. */
class MobileComputerExecutionModule(private val context: ReactApplicationContext) :
  ReactContextBaseJavaModule(context), HeadlessJsTaskEventListener {
  @Volatile private var invalidated = false
  private val ownedIds = mutableSetOf<String>() // Main/UI thread only.
  private val jsTasks = mutableMapOf<String, Int>()
  private var observingJsTasks = false
  private val leaseEndListeners = mutableMapOf<String, MutableSet<() -> Unit>>()
  private fun notifyLeaseEnded(id: String) { leaseEndListeners.remove(id)?.toList()?.forEach { it() } }

  private fun finishJsTask(id: String) {
    jsTasks.remove(id)?.let { HeadlessJsTaskContext.getInstance(context).finishTask(it) }
  }

  private fun expired(id: String, reason: String) {
    Log.i("AglitComputerExecution", "Native execution expired: $reason")
    ownedIds.remove(id)
    notifyLeaseEnded(id)
    finishJsTask(id)
    if (!invalidated && context.hasActiveReactInstance()) {
      context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit("MobileComputerExecutionExpired", Arguments.createMap().apply {
          putString("id", id)
          putString("reason", reason)
        })
    }
  }

  override fun onHeadlessJsTaskStart(taskId: Int) {}

  override fun onHeadlessJsTaskFinish(taskId: Int) {
    // An unexpectedly finished JS task no longer protects RN's timer scheduler.
    // Normal end/expiry removes the mapping before calling finishTask.
    val id = jsTasks.entries.firstOrNull { it.value == taskId }?.key ?: return
    jsTasks.remove(id)
    MobileComputerExecutionService.end(id)
    expired(id, "js_task_ended")
  }

  override fun getName() = "MobileComputerExecutionModule"

  // Internal app-native capability check, never exported to a website or tool.
  // The caller is serialized on the UI thread with lease admission/expiry.
  internal fun isLeaseActive(id: String): Boolean {
    val owned = ownedIds.contains(id)
    val headless = jsTasks.containsKey(id)
    val active = context.hasActiveReactInstance()
    val allowed = !invalidated && owned && headless && active
    if (!allowed) Log.i("AglitComputerExecution", "Native lease unavailable: invalidated=$invalidated owned=$owned headless=$headless reactActive=$active")
    return allowed
  }

  internal fun observeLeaseEnd(id: String, listener: () -> Unit): () -> Unit {
    check(isLeaseActive(id)) { "Computer work lease ended" }
    leaseEndListeners.getOrPut(id) { mutableSetOf() }.add(listener)
    return {
      leaseEndListeners[id]?.let { listeners ->
        listeners.remove(listener)
        if (listeners.isEmpty()) leaseEndListeners.remove(id)
      }
    }
  }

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
      if (!observingJsTasks) {
        HeadlessJsTaskContext.getInstance(context).addTaskEventListener(this)
        observingJsTasks = true
      }
      ownedIds.add(id)
      MobileComputerExecutionService.begin(context, id, title.trim(), { error ->
        if (error != null) ownedIds.remove(id)
        if (!invalidated) {
          if (error == null) {
            try {
              check(ownedIds.contains(id) && context.hasActiveReactInstance()) { "Computer work ended before admission" }
              jsTasks[id] = HeadlessJsTaskContext.getInstance(context).startTask(
                HeadlessJsTaskConfig("AglitMobileComputerExecution", Arguments.createMap().apply { putString("id", id) }, 0L, true)
              )
              Log.i("AglitComputerExecution", "Native foreground-service lease admitted")
              promise.resolve("foreground-service")
            } catch (failure: Exception) {
              ownedIds.remove(id); finishJsTask(id); MobileComputerExecutionService.end(id)
              promise.reject("EXECUTION_UNAVAILABLE", "Android could not keep computer work active.", failure)
            }
          } else {
            promise.reject("EXECUTION_UNAVAILABLE", "Android could not protect this work in the background.", error)
          }
        }
      }, { reason -> expired(id, reason) })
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
      Log.i("AglitComputerExecution", "Native execution ended: success=$success owned=${ownedIds.contains(id)}")
      if (ownedIds.remove(id)) MobileComputerExecutionService.end(id)
      notifyLeaseEnded(id)
      finishJsTask(id)
      if (!invalidated) promise.resolve(null)
    }
  }

  override fun invalidate() {
    invalidated = true
    context.runOnUiQueueThread {
      ownedIds.toList().forEach { MobileComputerExecutionService.end(it) }
      ownedIds.clear()
      leaseEndListeners.keys.toList().forEach { notifyLeaseEnded(it) }
      jsTasks.keys.toList().forEach { finishJsTask(it) }
      if (observingJsTasks) HeadlessJsTaskContext.getInstance(context).removeTaskEventListener(this)
      observingJsTasks = false
    }
    super.invalidate()
  }
}
