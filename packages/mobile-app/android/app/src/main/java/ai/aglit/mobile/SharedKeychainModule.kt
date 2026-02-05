package ai.aglit.mobile

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class SharedKeychainModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "SharedKeychainModule"

  @ReactMethod
  fun storeEncryptionKey(privateKeyBase64: String, promise: Promise) {
    val success = EncryptionKeyStore.storePrivateKey(reactContext, privateKeyBase64)
    if (success) {
      promise.resolve(true)
    } else {
      promise.reject("KEYSTORE_ERROR", "Failed to store encryption key")
    }
  }

  @ReactMethod
  fun getEncryptionKey(promise: Promise) {
    try {
      promise.resolve(EncryptionKeyStore.getPrivateKey(reactContext))
    } catch (error: Exception) {
      promise.reject("KEYSTORE_ERROR", "Failed to read encryption key", error)
    }
  }

  @ReactMethod
  fun deleteEncryptionKey(promise: Promise) {
    val success = EncryptionKeyStore.deletePrivateKey(reactContext)
    if (success) {
      promise.resolve(true)
    } else {
      promise.reject("KEYSTORE_ERROR", "Failed to delete encryption key")
    }
  }

  @ReactMethod
  fun hasEncryptionKey(promise: Promise) {
    try {
      promise.resolve(EncryptionKeyStore.hasPrivateKey(reactContext))
    } catch (error: Exception) {
      promise.reject("KEYSTORE_ERROR", "Failed to check encryption key", error)
    }
  }
}
