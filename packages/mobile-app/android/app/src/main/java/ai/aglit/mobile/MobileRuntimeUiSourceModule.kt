package ai.aglit.mobile

import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule

/** Read-only native composition. Websites and launch intents cannot select this source. */
class MobileRuntimeUiSourceModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "MobileRuntimeUiSourceModule"
  override fun getConstants(): Map<String, Any> = mapOf(
    "supportsSecureMessages" to MobileWebViewPackage.supportsSecureMessages(),
    "qaSourceOrigin" to if (BuildConfig.BUILD_TYPE == "qa") BuildConfig.AGLIT_QA_NATIVE_RUNTIME_UI_URL else ""
  )
}
