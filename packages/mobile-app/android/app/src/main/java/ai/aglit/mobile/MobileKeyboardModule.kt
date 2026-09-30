package ai.aglit.mobile

import android.content.Context
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.InputMethodManager
import android.webkit.WebView
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil

class MobileKeyboardModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {
  override fun getName(): String = "MobileKeyboard"

  @ReactMethod
  fun showForFocusedWebView() {
    UiThreadUtil.runOnUiThread {
      val activity = reactContext.currentActivity ?: return@runOnUiThread
      val webView = findVisibleWebView(activity.window.decorView) ?: return@runOnUiThread
      webView.requestFocus()
      val inputMethod =
        activity.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
          ?: return@runOnUiThread
      webView.post {
        inputMethod.showSoftInput(webView, InputMethodManager.SHOW_IMPLICIT)
      }
    }
  }

  private fun findVisibleWebView(view: View): WebView? {
    if (view.visibility != View.VISIBLE) return null
    if (view is WebView) return view
    if (view is ViewGroup) {
      for (index in 0 until view.childCount) {
        findVisibleWebView(view.getChildAt(index))?.let { return it }
      }
    }
    return null
  }
}
