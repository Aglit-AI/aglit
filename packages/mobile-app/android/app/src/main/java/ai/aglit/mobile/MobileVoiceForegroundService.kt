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
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import java.text.DateFormat
import java.util.Date
import androidx.core.app.NotificationCompat

class MobileVoiceForegroundService : Service() {
  private var preview: Bitmap? = null
  private var previewAt: Long = 0
  private var previewSessionId: String? = null
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP || intent?.action == ACTION_REMOVE) {
      if (intent.action == ACTION_STOP) MobileVoiceSessionModule.stopActiveSessionFromNotification()
      preview = null
      previewSessionId = null
      previewAt = 0
      stopForeground(STOP_FOREGROUND_REMOVE)
      stopSelf()
      return START_NOT_STICKY
    }

    val title = intent?.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() } ?: "Aglit voice"
    val sessionId = intent?.getStringExtra(EXTRA_SESSION_ID)
    if (previewSessionId != sessionId) {
      preview = null
      previewAt = 0
      previewSessionId = sessionId
    }
    val microphoneActive = intent?.getBooleanExtra(EXTRA_MICROPHONE_ACTIVE, false) ?: false
    val speaking = intent?.getBooleanExtra(EXTRA_SPEAKING, false) ?: false
    intent?.getStringExtra(EXTRA_PREVIEW_JPEG)?.takeIf { it.length <= 150000 }?.let { jpeg ->
      try {
        val bytes = Base64.decode(jpeg, Base64.DEFAULT)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth in 1..640 && bounds.outHeight in 1..640) {
          BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.let {
            preview = it
            previewAt = System.currentTimeMillis()
          }
        }
      } catch (_: Exception) {
        // Display failures do not affect microphone ownership.
      }
    }
    val notification = buildNotification(title, sessionId, microphoneActive, speaking)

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

  private fun buildNotification(title: String, sessionId: String?, microphoneActive: Boolean, speaking: Boolean): Notification {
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

    val status = when {
      speaking && microphoneActive -> "Speaking · Microphone on"
      speaking -> "Speaking · Microphone off"
      microphoneActive -> "Listening · Microphone on"
      else -> "Connecting · Microphone preparing"
    }
    val style = preview?.let {
      NotificationCompat.BigPictureStyle().bigPicture(it)
        .setBigContentTitle("$title · Desktop")
        .setSummaryText("$status · Preview ${DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(previewAt))}")
    } ?: NotificationCompat.BigTextStyle().bigText("$title · Desktop\n$status\nVoice session active until you tap End.")
    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_voice_desktop)
      .setContentTitle(title)
      .setContentText(status)
      .setStyle(style)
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
    const val ACTION_REMOVE = "ai.aglit.mobile.voice.REMOVE"
    const val EXTRA_EMPLOYEE_ID = "employeeId"
    const val EXTRA_SESSION_ID = "sessionId"
    const val EXTRA_TITLE = "title"
    const val EXTRA_MICROPHONE_ACTIVE = "microphoneActive"
    const val EXTRA_SPEAKING = "speaking"
    const val EXTRA_PREVIEW_JPEG = "previewJpeg"
    private const val CHANNEL_ID = "aglit_voice_sessions"
    private const val NOTIFICATION_ID = 49118
  }
}
