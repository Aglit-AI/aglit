package ai.aglit.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import java.util.UUID

/** Process-local only: no boot receiver, sticky restart, persisted jobs or fake completion. */
class MobileComputerExecutionService : Service() {
  private val generation = UUID.randomUUID().toString()
  private var lastNotificationAt = 0L
  private var stopping = false

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    current = this
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      getSystemService(NotificationManager::class.java).createNotificationChannel(
        NotificationChannel(CHANNEL, "Computer work", NotificationManager.IMPORTANCE_LOW).apply {
          description = "Shows user-started mobile computer work running in the background."
          setSound(null, null)
        }
      )
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP && intent.getStringExtra(EXTRA_GENERATION) == generation) {
      expireAll("notification-stop")
      finish()
    } else if (intent?.action == ACTION_START) {
      // A begin/end race can leave an already requested start with no work.
      // Fulfil startForegroundService's promotion deadline before stopping it.
      refresh(force = true, promoteEmpty = true)
    } else if (work.isEmpty()) {
      finish()
    }
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    expireAll("service-timeout")
    finish()
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    expireAll("system-interrupt")
    finish()
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    if (current === this) {
      current = null
      expireAll("system-interrupt")
    }
    super.onDestroy()
  }

  private fun finish() {
    stopping = true
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  private fun refresh(force: Boolean, promoteEmpty: Boolean = false) {
    if (work.isEmpty() && !promoteEmpty) {
      finish()
      return
    }
    val now = SystemClock.elapsedRealtime()
    if (!force && now - lastNotificationAt < 2000) return
    try {
      val notification = notification()
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      } else startForeground(NOTIFICATION_ID, notification)
    } catch (error: RuntimeException) {
      // Includes denied foreground-service starts and exhausted dataSync quota.
      expireAll("service-start-failed", error)
      finish()
      return
    }
    lastNotificationAt = now
    work.values.toList().forEach { entry ->
      if (!entry.started) {
        entry.started = true
        entry.ready(null)
      }
    }
    if (work.isEmpty()) finish()
  }

  private fun notification(): Notification {
    val stop = PendingIntent.getService(this, 0,
      Intent(this, MobileComputerExecutionService::class.java).setAction(ACTION_STOP)
        .setData(Uri.parse("aglit-computer-work://stop/$generation"))
        .putExtra(EXTRA_GENERATION, generation),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val builder = NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(R.drawable.ic_mobile_computer_work)
      .setContentTitle(if (work.size == 1) "Mobile computer working" else "${work.size} mobile computer tasks")
      .setContentText(work.values.firstOrNull()?.title ?: "Finishing computer work")
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .addAction(0, "Stop", stop)
    packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
      builder.setContentIntent(PendingIntent.getActivity(this, 1,
        launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
    }
    return builder.build()
  }

  private class Work(
    val title: String,
    val ready: (Throwable?) -> Unit,
    val expired: (String) -> Unit,
    var started: Boolean = false
  )

  companion object {
    private const val CHANNEL = "aglit_mobile_computer_work"
    private const val NOTIFICATION_ID = 49119
    private const val ACTION_START = "ai.aglit.mobile.computer.START"
    private const val ACTION_STOP = "ai.aglit.mobile.computer.STOP"
    private const val EXTRA_GENERATION = "generation"
    private val main = Handler(Looper.getMainLooper())
    private val work = linkedMapOf<String, Work>()
    private var current: MobileComputerExecutionService? = null

    fun notificationsEnabled(context: Context): Boolean {
      if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val channel = context.getSystemService(NotificationManager::class.java).getNotificationChannel(CHANNEL)
        if (channel?.importance == NotificationManager.IMPORTANCE_NONE) return false
      }
      return true
    }

    // All registry access is serialized on Android's main thread. Each ID owns
    // its own begin promise and expiry callback; ending one never ends another.
    fun begin(context: Context, id: String, title: String,
              ready: (Throwable?) -> Unit, expired: (String) -> Unit) {
      if (work.containsKey(id) || work.size >= 16) {
        ready(IllegalStateException("Computer work admission limit reached"))
        return
      }
      val entry = Work(title, ready, expired)
      work[id] = entry
      main.postDelayed({
        if (work[id] === entry && !entry.started) {
          work.remove(id)
          entry.ready(IllegalStateException("Computer service startup timed out"))
          current?.refresh(force = true)
        }
      }, 10_000)
      try {
        val service = current
        if (service?.stopping == true) throw IllegalStateException("Computer service is stopping")
        if (service != null) service.refresh(force = true)
        else ContextCompat.startForegroundService(context,
          Intent(context, MobileComputerExecutionService::class.java).setAction(ACTION_START))
      } catch (error: RuntimeException) {
        work.remove(id)
        entry.ready(error)
      }
    }

    fun progress(id: String) {
      if (work.containsKey(id)) current?.refresh(force = false)
    }

    fun end(id: String) {
      val entry = work.remove(id) ?: return
      if (!entry.started) entry.ready(IllegalStateException("Computer work ended before service startup"))
      current?.refresh(force = true)
    }

    private fun expireAll(reason: String, error: Throwable? = null) {
      val entries = work.values.toList()
      work.clear()
      entries.forEach {
        if (it.started) it.expired(reason)
        else it.ready(error ?: IllegalStateException(reason))
      }
    }
  }
}
