package ai.aglit.mobile

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class SharedKeychainPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext) =
    listOf(
      SharedKeychainModule(reactContext),
      MobileRuntimeUiSourceModule(reactContext),
      MobileVoiceSessionModule(reactContext),
      MobileComputerExecutionModule(reactContext),
      MobileLinuxModule(reactContext),
      MobileComputerCaptureModule(reactContext),
      MobileKeyboardModule(reactContext),
      MobileCodexModule(reactContext),
      MobileSshModule(reactContext),
      MobileProviderProxyModule(reactContext),
      MobileBrowserModule(reactContext),
      MobileWebAuthnModule(reactContext)
    )

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    listOf(MobileBrowserScopeManager(), MobileBrowserViewManager())
}
