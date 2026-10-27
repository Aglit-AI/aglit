package ai.aglit.mobile

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

internal object AglitNotificationAvatar {
  // Includes JSON/base64 overhead for an encrypted image of up to 10 MiB.
  private const val MAX_DOWNLOAD_BYTES = 16 * 1024 * 1024

  fun load(context: Context, imageUrl: String?): Bitmap? {
    if (imageUrl.isNullOrBlank()) return null
    return try {
      val connection = (URL(imageUrl).openConnection() as HttpURLConnection).apply {
        connectTimeout = 5_000
        readTimeout = 5_000
      }
      val deadline = android.os.SystemClock.elapsedRealtime() + 10_000
      val bytes = try {
        if (connection.responseCode !in 200..299 || connection.contentLengthLong > MAX_DOWNLOAD_BYTES) return null
        connection.inputStream.use { stream ->
          val output = java.io.ByteArrayOutputStream()
          val buffer = ByteArray(8192)
          while (true) {
            if (android.os.SystemClock.elapsedRealtime() >= deadline) return null
            val count = stream.read(buffer)
            if (count < 0) break
            if (output.size() + count > MAX_DOWNLOAD_BYTES) return null
            output.write(buffer, 0, count)
          }
          output.toByteArray()
        }
      } finally {
        connection.disconnect()
      }
      val imageBytes = if (bytes.firstOrNull()?.toInt() == '{'.code) {
        val blob = JSONObject(String(bytes, Charsets.UTF_8))
        if (!blob.optBoolean("_aglitEncryptedBlob")) return null
        AglitNotificationCrypto.verifyAndDecryptBytes(context, blob) ?: return null
      } else bytes
      val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(imageBytes, 0, imageBytes.size, options)
      if (options.outWidth <= 0 || options.outHeight <= 0) return null
      options.inSampleSize = 1
      while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize > 512) {
        options.inSampleSize *= 2
      }
      options.inJustDecodeBounds = false
      BitmapFactory.decodeByteArray(imageBytes, 0, imageBytes.size, options)
    } catch (_: Exception) {
      // Image URLs are bearer capabilities; never log the URL or exception text.
      Log.w("AglitNotifAvatar", "Notification image unavailable; using app icon")
      null
    }
  }

  fun apply(
    context: Context,
    builder: NotificationCompat.Builder,
    payload: Map<String, String>,
    image: Bitmap,
    timestamp: Long
  ) {
    val title = payload["title"]?.takeIf { it.isNotBlank() } ?: "Aglit"
    val scope = listOf("_aglitVerifiedAccountHash", "deviceId", "sessionId", "taskId", "todoId")
      .mapNotNull { key -> payload[key]?.takeIf { it.isNotBlank() }?.let { "$key:$it" } }
      .joinToString("|")
      .ifEmpty { payload["id"] ?: title }
    val identifier = "aglit-" + MessageDigest.getInstance("SHA-256")
      .digest(scope.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
    val icon = IconCompat.createWithBitmap(image)
    val sender = Person.Builder().setName(title).setKey(identifier).setIcon(icon).build()
    val openIntent = Intent(context, MainActivity::class.java).apply {
      action = Intent.ACTION_VIEW
      payload["deepLink"]?.takeIf { it.isNotBlank() }?.let { setData(Uri.parse(it)) }
    }
    val shortcut = ShortcutInfoCompat.Builder(context, identifier)
      .setShortLabel(title)
      .setIcon(icon)
      .setPerson(sender)
      .setLongLived(true)
      .setIntent(openIntent)
      .build()
    try {
      ShortcutManagerCompat.pushDynamicShortcut(context, shortcut)
      builder.setShortcutId(identifier)
    } catch (_: Exception) {
      Log.w("AglitNotifAvatar", "Conversation shortcut unavailable")
    }
    // Android renders the app's small icon as the badge on the image avatar.
    builder.setLargeIcon(image)
      .setStyle(NotificationCompat.MessagingStyle(Person.Builder().setName("You").build())
        .addMessage(payload["message"] ?: payload["body"] ?: "Action required", timestamp, sender))
  }
}
