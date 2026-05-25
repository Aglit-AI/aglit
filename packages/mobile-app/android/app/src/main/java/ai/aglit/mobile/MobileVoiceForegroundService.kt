package ai.aglit.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

class MobileVoiceForegroundService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      MobileVoiceSessionModule.stopActiveSessionFromNotification()
      stopForeground(STOP_FOREGROUND_REMOVE)
      stopSelf()
      return START_NOT_STICKY
    }

    val title = intent?.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() } ?: "Aglit voice"
    val sessionId = intent?.getStringExtra(EXTRA_SESSION_ID)
    val notification = buildNotification(title, sessionId)

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(
        NOTIFICATION_ID,
        notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or
          ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
      )
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }

    return START_STICKY
  }

  private fun buildNotification(title: String, sessionId: String?): Notification {
    ensureChannel()

    val openIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val openPendingIntent = PendingIntent.getActivity(
      this,
      0,
      openIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or immutableFlag()
    )
    val stopPendingIntent = PendingIntent.getService(
      this,
      1,
      Intent(this, MobileVoiceForegroundService::class.java).setAction(ACTION_STOP),
      PendingIntent.FLAG_UPDATE_CURRENT or immutableFlag()
    )

    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle(title)
      .setContentText(if (sessionId.isNullOrBlank()) "Voice session is active" else "Voice session is active")
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setContentIntent(openPendingIntent)
      .addAction(0, "End", stopPendingIntent)
      .build()
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      return
    }
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val existing = manager.getNotificationChannel(CHANNEL_ID)
    if (existing != null) {
      return
    }
    val channel = NotificationChannel(
      CHANNEL_ID,
      "Voice sessions",
      NotificationManager.IMPORTANCE_HIGH
    ).apply {
      description = "Keeps active Aglit voice sessions available while the app is backgrounded."
      setSound(null, null)
    }
    manager.createNotificationChannel(channel)
  }

  private fun immutableFlag(): Int =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0

  companion object {
    const val ACTION_STOP = "ai.aglit.mobile.voice.STOP"
    const val EXTRA_AGENT_ID = "agentId"
    const val EXTRA_SESSION_ID = "sessionId"
    const val EXTRA_TITLE = "title"
    private const val CHANNEL_ID = "aglit_voice_sessions"
    private const val NOTIFICATION_ID = 49118
  }
}
