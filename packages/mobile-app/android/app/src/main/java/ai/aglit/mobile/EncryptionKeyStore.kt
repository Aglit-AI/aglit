package ai.aglit.mobile

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

object EncryptionKeyStore {
  private const val PREFS_NAME = "aglit_encryption_keys"
  private const val KEY_PRIVATE = "encryption_private_key"

  private fun getPrefs(context: Context): SharedPreferences {
    val masterKey = MasterKey.Builder(context)
      .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
      .build()
    return EncryptedSharedPreferences.create(
      context,
      PREFS_NAME,
      masterKey,
      EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
      EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
    )
  }

  private fun gate(context: Context) = context.getSharedPreferences("aglit_notification_gate", Context.MODE_PRIVATE)

  fun notificationTrustAllowed(context: Context): Boolean = !gate(context).getBoolean("denied", true)

  @Synchronized
  fun activateNotificationAccount(context: Context, email: String): Boolean {
    val normalized = email.trim().lowercase()
    val account = java.security.MessageDigest.getInstance("SHA-256").digest(normalized.toByteArray(Charsets.UTF_8))
      .joinToString("") { "%02x".format(it) }
    val previous = getNotificationTrust(context)
    val anchors = previous?.optJSONObject("anchors")
    if (normalized.isNotEmpty() && previous?.optString("activeAccountHash") == account &&
        anchors != null && anchors.length() > 0 && anchors.keys().asSequence().all {
          it.isNotEmpty() && anchors.optString(it).contains("BEGIN PUBLIC KEY")
        }) {
      if (!notificationTrustAllowed(context) && !gate(context).edit().putBoolean("denied", false).commit())
        throw IllegalStateException("Cannot activate notification trust")
      return true
    }
    if (!clearNotificationTrust(context)) throw IllegalStateException("Cannot clear notification trust")
    return false
  }

  @Synchronized
  fun storeNotificationTrust(context: Context, email: String, deviceId: String, pem: String): Boolean {
    return try {
      val account = java.security.MessageDigest.getInstance("SHA-256").digest(email.trim().lowercase().toByteArray(Charsets.UTF_8))
        .joinToString("") { "%02x".format(it) }
      val previous = getNotificationTrust(context)
      if (notificationTrustAllowed(context) && previous?.optString("activeAccountHash") == account &&
          previous?.optJSONObject("anchors")?.optString(deviceId) == pem) return true
      if (!gate(context).edit().putBoolean("denied", true).commit()) return false
      val anchors = if (previous?.optString("activeAccountHash") == account)
        previous?.optJSONObject("anchors") ?: org.json.JSONObject() else org.json.JSONObject()
      anchors.put(deviceId, pem)
      val trust = org.json.JSONObject().put("activeAccountHash", account).put("anchors", anchors)
      if (!getPrefs(context).edit().putString("notification_trust", trust.toString()).commit()) false
      else gate(context).edit().putBoolean("denied", false).commit()
    } catch (_: Exception) { false }
  }

  @Synchronized
  fun clearNotificationTrust(context: Context): Boolean {
    if (!gate(context).edit().putBoolean("denied", true).commit()) return false
    return try { getPrefs(context).edit().remove("notification_trust").commit() } catch (_: Exception) { false }
  }

  fun getNotificationTrust(context: Context): org.json.JSONObject? = try {
    getPrefs(context).getString("notification_trust", null)?.let { org.json.JSONObject(it) }
  } catch (_: Exception) { null }

  @Synchronized
  fun recordNotificationProof(context: Context, id: String, expiry: Long): Boolean = try {
    if (!notificationTrustAllowed(context)) false else {
      val prefs = getPrefs(context)
      val seen = org.json.JSONObject(prefs.getString("notification_replay", "{}") ?: "{}")
      val now = System.currentTimeMillis()
      seen.keys().asSequence().toList().forEach { if (seen.optLong(it) <= now) seen.remove(it) }
      // Keep all unexpired proofs; a fixed count would reject legitimate notifications.
      if (seen.has(id)) false
      else { seen.put(id, expiry); prefs.edit().putString("notification_replay", seen.toString()).commit() }
    }
  } catch (_: Exception) { false }

  fun storeNotificationKeyFingerprint(context: Context, publicKeyBase64: String): Boolean = try {
    val fingerprint = java.security.MessageDigest.getInstance("SHA-256")
      .digest(android.util.Base64.decode(publicKeyBase64, android.util.Base64.DEFAULT))
      .joinToString("") { "%02x".format(it) }
    getPrefs(context).edit().putString("notification_key_fingerprint", fingerprint).commit()
  } catch (_: Exception) { false }

  fun getNotificationKeyFingerprint(context: Context): String? = try {
    getPrefs(context).getString("notification_key_fingerprint", null)
  } catch (_: Exception) { null }

  fun storePrivateKey(context: Context, privateKeyBase64: String): Boolean {
    return try {
      getPrefs(context).edit().putString(KEY_PRIVATE, privateKeyBase64).commit()
    } catch (error: Exception) {
      Log.w("AglitKeyStore", "Failed to store private key", error)
      false
    }
  }

  fun getPrivateKey(context: Context): String? {
    return try {
      getPrefs(context).getString(KEY_PRIVATE, null)
    } catch (error: Exception) {
      Log.w("AglitKeyStore", "Failed to read private key", error)
      null
    }
  }

  fun deletePrivateKey(context: Context): Boolean {
    return try {
      getPrefs(context).edit().remove(KEY_PRIVATE).commit()
    } catch (error: Exception) {
      Log.w("AglitKeyStore", "Failed to delete private key", error)
      false
    }
  }

  fun hasPrivateKey(context: Context): Boolean {
    return try {
      getPrefs(context).contains(KEY_PRIVATE)
    } catch (error: Exception) {
      Log.w("AglitKeyStore", "Failed to check private key", error)
      false
    }
  }
}
