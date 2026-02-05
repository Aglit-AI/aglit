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
    return try {
      val masterKey = MasterKey.Builder(context)
        .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
        .build()
      EncryptedSharedPreferences.create(
        context,
        PREFS_NAME,
        masterKey,
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
      )
    } catch (error: Exception) {
      Log.w("AglitKeyStore", "Falling back to unencrypted prefs", error)
      context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }
  }

  fun storePrivateKey(context: Context, privateKeyBase64: String): Boolean {
    return try {
      getPrefs(context).edit().putString(KEY_PRIVATE, privateKeyBase64).apply()
      true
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
      getPrefs(context).edit().remove(KEY_PRIVATE).apply()
      true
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
