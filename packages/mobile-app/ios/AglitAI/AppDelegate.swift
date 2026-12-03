import Expo
import EXNotifications
import Firebase
import GoogleSignIn
import React
import ReactAppDependencyProvider
import UIKit
import UserNotifications
import WebKit
import os

@UIApplicationMain
public class AppDelegate: ExpoAppDelegate {
  static var orientationLock: UIInterfaceOrientationMask = .portrait
  var window: UIWindow?

  var reactNativeDelegate: ExpoReactNativeFactoryDelegate?
  var reactNativeFactory: RCTReactNativeFactory?
  private var foregroundNotificationDelegate: AglitForegroundNotificationDelegate?

  public override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
#if DEBUG
    // Metro routing is supplied to Expo through --initialUrl. A previous
    // physical-device build persisted its USB IPv6 peer in RCT_jsLocation,
    // which React Native's packager socket cannot parse and will SIGABRT on.
    // Clear any legacy override before DevMenu creates that singleton.
    RCTBundleURLProvider.sharedSettings().jsLocation = nil
#endif

    FirebaseApp.configure()
    let notificationDelegate = AglitForegroundNotificationDelegate(downstream: NotificationCenterManager.shared)
    foregroundNotificationDelegate = notificationDelegate
    AglitForegroundNotificationPresenter.shared.revoke()
    UNUserNotificationCenter.current().delegate = notificationDelegate

    let delegate = ReactNativeDelegate()
    let factory = ExpoReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory
    bindReactNativeFactory(factory)

#if os(iOS) || os(tvOS)
    // Expo SDK 54 prepares its root before launch subscribers run. The scene
    // delegate attaches this same window; background notification launches still
    // initialize the subscribers without creating a second React host.
    window = UIWindow(frame: UIScreen.main.bounds)
    window?.backgroundColor = UIColor(named: "SplashScreenBackground")
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
#endif

    let didFinishLaunching = super.application(application, didFinishLaunchingWithOptions: launchOptions)
    UNUserNotificationCenter.current().delegate = notificationDelegate

    if let initialURL = AglitAIInitialDevClientURL() {
      NSLog("[AglitAI] Expo dev client is handling the initial URL: \(initialURL.absoluteString)")
    } else {
      NSLog("[AglitAI] No initial Expo dev client URL configured")
    }

    return didFinishLaunching
  }

  // Linking API
  public override func application(
    _ app: UIApplication,
    open url: URL,
    options: [UIApplication.OpenURLOptionsKey: Any] = [:]
  ) -> Bool {
    if AglitAIHandleDevLauncherDeepLink(url, options) {
      return true
    }

    if GIDSignIn.sharedInstance.handle(url) {
      return true
    }

    return super.application(app, open: url, options: options) || RCTLinkingManager.application(app, open: url, options: options)
  }

  // Universal Links
  public override func application(
    _ application: UIApplication,
    continue userActivity: NSUserActivity,
    restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void
  ) -> Bool {
    let result = RCTLinkingManager.application(application, continue: userActivity, restorationHandler: restorationHandler)
    return super.application(application, continue: userActivity, restorationHandler: restorationHandler) || result
  }

  public override func application(
    _ application: UIApplication,
    supportedInterfaceOrientationsFor window: UIWindow?
  ) -> UIInterfaceOrientationMask {
    AppDelegate.orientationLock
  }
}

class ReactNativeDelegate: ExpoReactNativeFactoryDelegate {
  // Extension point for config-plugins

  override func sourceURL(for bridge: RCTBridge) -> URL? {
#if DEBUG
    // A physical-device launch can provide an explicit USB-tunnel Metro URL.
    // Prefer it over Expo's pre-populated bridge URL, which may still point at
    // localhost:8081 and would fail before the tunneled bundle is requested.
    if AglitAIInitialDevClientURL() != nil {
      return bundleURL()
    }
#endif
    // Preserve Expo's normal dev-launcher routing when no explicit URL exists.
    return bridge.bundleURL ?? bundleURL()
  }

  override func bundleURL() -> URL? {
#if DEBUG
    if let initialURL = AglitAIInitialDevClientURL(),
       let metroBundleURL = AglitAIMetroBundleURL(from: initialURL) {
      return metroBundleURL
    }
    if let embeddedBundleURL = Bundle.main.url(forResource: "main", withExtension: "jsbundle") {
      return embeddedBundleURL
    }
    return RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: ".expo/.virtual-metro-entry")
#else
    return Bundle.main.url(forResource: "main", withExtension: "jsbundle")
#endif
  }
}

private func AglitAIMetroBundleURL(from serverURL: URL) -> URL? {
  guard var components = URLComponents(url: serverURL, resolvingAgainstBaseURL: false) else {
    return nil
  }
  components.path = "/.expo/.virtual-metro-entry.bundle"
  components.queryItems = [
    URLQueryItem(name: "platform", value: "ios"),
    URLQueryItem(name: "dev", value: "true"),
    URLQueryItem(name: "hot", value: "false"),
    URLQueryItem(name: "lazy", value: "false"),
    URLQueryItem(name: "transform.engine", value: "hermes"),
    URLQueryItem(name: "transform.bytecode", value: "1"),
    URLQueryItem(name: "transform.routerRoot", value: "app"),
    URLQueryItem(name: "unstable_transformProfile", value: "hermes-stable"),
  ]
  return components.url
}

private func AglitAIInitialDevClientURL() -> URL? {
  if let initialURLString = ProcessInfo.processInfo.environment["AGLIT_EXPO_INITIAL_URL"],
     let initialURL = URL(string: initialURLString) {
    return initialURL
  }

  let arguments = ProcessInfo.processInfo.arguments
  for index in arguments.indices {
    let argument = arguments[index]
    if argument == "initialUrl" || argument == "--initialUrl" {
      let nextIndex = arguments.index(after: index)
      if arguments.indices.contains(nextIndex),
         let initialURL = URL(string: arguments[nextIndex]) {
        return initialURL
      }
    }
    if argument.hasPrefix("AGLIT_EXPO_INITIAL_URL=") {
      let value = String(argument.dropFirst("AGLIT_EXPO_INITIAL_URL=".count))
      if let initialURL = URL(string: value) {
        return initialURL
      }
    }
  }

  if let generatedURLString = AglitAIDevServerURLString,
     let generatedURL = URL(string: generatedURLString) {
    return generatedURL
  }

  return nil
}


// Expo consults multiple JS/native notification delegates. A JS result cannot
// veto another delegate, so private presentation is owned at the actual native
// UN delegate boundary. Expo still receives delivery/response events.
private final class AglitForegroundNotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
  private let downstream: UNUserNotificationCenterDelegate
  private let replyLogger = Logger(subsystem: "ai.aglit.mobile", category: "SuggestedNotificationReply")

  init(downstream: UNUserNotificationCenterDelegate) {
    self.downstream = downstream
    super.init()
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                              withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    let info = notification.request.content.userInfo
    if info["encryptedPayload"] != nil || info["_aglitForegroundPresentationToken"] != nil ||
        info["_aglitNativePresentationReceipt"] != nil {
      downstream.userNotificationCenter?(center, willPresent: notification, withCompletionHandler: { _ in })
      DispatchQueue.main.async {
        completionHandler(AglitForegroundNotificationPresenter.shared.presentationOptions(for: notification.request))
      }
      return
    }
    if downstream.responds(to: NSSelectorFromString("userNotificationCenter:willPresentNotification:withCompletionHandler:")) {
      downstream.userNotificationCenter?(center, willPresent: notification, withCompletionHandler: completionHandler)
    } else { completionHandler([]) }
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                              withCompletionHandler completionHandler: @escaping () -> Void) {
    let request = response.notification.request
    let isApproval = ["tool_approval", "tool_approval_resource"].contains(request.content.categoryIdentifier) &&
      (response.actionIdentifier == "approve" || response.actionIdentifier == "reject")
    let isReply = ["session_reply", "session_clarification", "task_actions", "todo_actions"].contains(request.content.categoryIdentifier) &&
      response.actionIdentifier == "reply" &&
      (response as? UNTextInputNotificationResponse)?.userText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    let isSuggestedReply = request.content.categoryIdentifier == "session_clarification" &&
      ["reply_suggestion_0", "reply_suggestion_1", "reply_suggestion_2", "reply_suggestion_3"].contains(response.actionIdentifier)
    if isApproval || isReply || isSuggestedReply {
      DispatchQueue.main.async {
        guard request.trigger is UNPushNotificationTrigger,
              let payload = SharedKeychainModule.verifiedNotificationPayload(request.content.userInfo),
              (!isApproval || payload["type"] as? String == "tool_approval_required"),
              (!(isReply || isSuggestedReply) || (payload["sessionId"] as? String)?.isEmpty == false &&
                (payload["employeeId"] as? String)?.isEmpty == false),
              (!isSuggestedReply || (payload["type"] as? String == "task_clarification_required" &&
                (payload["id"] as? String)?.isEmpty == false &&
                (payload["nativeQuestionId"] as? String)?.isEmpty == false)) else {
          if isSuggestedReply { self.replyLogger.notice("Suggested reply failed native verification") }
          completionHandler()
          return
        }
        let key = request.identifier + ":" + response.actionIdentifier
        guard AglitNotificationApprovalExecution.shared.begin(
          key, response: response, isForegroundReply: isSuggestedReply, completion: completionHandler
        ) else { return }
        if isSuggestedReply { self.replyLogger.notice("Retained verified suggested reply") }
        self.downstream.userNotificationCenter?(center, didReceive: response, withCompletionHandler: {})
      }
      return
    }
    if downstream.responds(to: NSSelectorFromString("userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:")) {
      downstream.userNotificationCenter?(center, didReceive: response, withCompletionHandler: completionHandler)
    } else { completionHandler() }
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, openSettingsFor notification: UNNotification?) {
    downstream.userNotificationCenter?(center, openSettingsFor: notification)
  }
}

// Expo acknowledges when it emits the event. Keep background responses open
// through delivery. Foreground replies can finish after acknowledging iOS.
final class AglitNotificationApprovalExecution {
  static let shared = AglitNotificationApprovalExecution()
  private struct Execution {
    let task: UIBackgroundTaskIdentifier
    let response: UNNotificationResponse
    let deadline: Double
    let completion: () -> Void
    let timeout: DispatchWorkItem
  }
  private var active: [String: Execution] = [:]

  private init() {}

  func begin(
    _ key: String, response: UNNotificationResponse, isForegroundReply: Bool, completion: @escaping () -> Void
  ) -> Bool {
    precondition(Thread.isMainThread)
    guard active[key] == nil else {
      completion()
      return false
    }
    let budget: TimeInterval = isForegroundReply ? 120 : 20
    let timeout = DispatchWorkItem { [weak self] in self?.finish(key) }
    let task: UIBackgroundTaskIdentifier
    if isForegroundReply {
      task = .invalid
    } else {
      task = UIApplication.shared.beginBackgroundTask(withName: "Aglit notification approval") { [weak self] in
        DispatchQueue.main.async { self?.finish(key) }
      }
    }
    active[key] = Execution(task: task, response: response, deadline: (Date().timeIntervalSince1970 + budget) * 1000,
                            completion: isForegroundReply ? {} : completion, timeout: timeout)
    DispatchQueue.main.asyncAfter(deadline: .now() + budget, execute: timeout)
    if isForegroundReply { completion() }
    return true
  }

  func pendingResponses() -> [[String: Any]] {
    precondition(Thread.isMainThread)
    return active.values.map { EXNotificationSerializer.serializedNotificationResponse($0.response) }
  }

  func deadline(_ key: String) -> Double? {
    precondition(Thread.isMainThread)
    return active[key]?.deadline
  }

  func finish(_ key: String) {
    precondition(Thread.isMainThread)
    guard let execution = active.removeValue(forKey: key) else { return }
    execution.timeout.cancel()
    execution.completion()
    if execution.task != .invalid { UIApplication.shared.endBackgroundTask(execution.task) }
  }
}

// Only the current account's verified APNs requests can show a foreground banner.
final class AglitForegroundNotificationPresenter {
  static let shared = AglitForegroundNotificationPresenter()
  private var presentedRequests = Set<String>()

  private init() {}

  func presentationOptions(for request: UNNotificationRequest) -> UNNotificationPresentationOptions {
    precondition(Thread.isMainThread)
    guard UIApplication.shared.applicationState == .active,
          SharedKeychainModule.canPresentForegroundNotification(request) else { return [] }
    presentedRequests.insert(request.identifier)
    return [.banner]
  }

  func revoke() {
    precondition(Thread.isMainThread)
    let center = UNUserNotificationCenter.current()
    if !presentedRequests.isEmpty {
      center.removeDeliveredNotifications(withIdentifiers: Array(presentedRequests))
      presentedRequests.removeAll()
    }
    // Remove obsolete local foreground requests left by older app versions.
    center.getPendingNotificationRequests { requests in
      let ids = requests.filter {
        !($0.trigger is UNPushNotificationTrigger) &&
          $0.content.userInfo["_aglitForegroundPresentationToken"] != nil
      }.map { $0.identifier }
      if !ids.isEmpty { center.removePendingNotificationRequests(withIdentifiers: ids) }
    }
    center.getDeliveredNotifications { notifications in
      let ids = notifications.map { $0.request }.filter {
        !($0.trigger is UNPushNotificationTrigger) &&
          $0.content.userInfo["_aglitForegroundPresentationToken"] != nil
      }.map { $0.identifier }
      if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
    }
  }
}

/// Starts WebKit's helper processes while React Native loads, so the first
/// chat WebView does not pay WebKit's cold start. It renders an empty local
/// document: no network request, no page script and no native bridge. It is
/// released after 30 seconds.
final class AglitWebKitPrewarm: NSObject, WKNavigationDelegate {
  static let shared = AglitWebKitPrewarm()
  private var webView: WKWebView?
  private var started = false

  func start() {
    guard !started else { return }
    started = true
    let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: WKWebViewConfiguration())
    view.navigationDelegate = self
    webView = view
    view.loadHTMLString("<!doctype html><title></title>", baseURL: nil)
    DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in self?.release() }
  }

  private func release() {
    webView?.navigationDelegate = nil
    webView?.stopLoading()
    webView = nil
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { release() }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { release() }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { release() }
}

// Expo SDK 54 prepares its root and dev-launcher subscribers during app launch.
// Attach that same window to UIKit's scene instead of starting a second React host.
class AglitSceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
          let appDelegate = UIApplication.shared.delegate as? AppDelegate,
          let preparedWindow = appDelegate.window else {
      return
    }
    // React may not have subscribed when UIKit supplies a cold-launch scene URL, including custom-scheme invitation/chat links.
    if let url = connectionOptions.urlContexts.first?.url,
       ["http", "https", "aglit-ai", "aglit-ai-dev"].contains(url.scheme?.lowercased() ?? "") {
      MobileVitreModule.initialBrowserURL = url.absoluteString
    } else if let url = connectionOptions.userActivities.first(where: { $0.activityType == NSUserActivityTypeBrowsingWeb })?.webpageURL {
      MobileVitreModule.initialBrowserURL = url.absoluteString
    }
    MobileVitreModule.didConnectInitialScene()
    preparedWindow.windowScene = windowScene
    preparedWindow.frame = windowScene.coordinateSpace.bounds
    window = preparedWindow
    preparedWindow.makeKeyAndVisible()
    // Foreground launches only: a background notification launch connects no scene.
    DispatchQueue.main.async { AglitWebKitPrewarm.shared.start() }

    DispatchQueue.main.async { [weak self] in
      self?.open(connectionOptions.urlContexts)
      for activity in connectionOptions.userActivities {
        self?.continueActivity(activity)
      }
    }
  }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    open(URLContexts)
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    continueActivity(userActivity)
  }

  private func open(_ contexts: Set<UIOpenURLContext>) {
    guard let appDelegate = UIApplication.shared.delegate as? AppDelegate else { return }
    for context in contexts {
      var options: [UIApplication.OpenURLOptionsKey: Any] = [.openInPlace: context.options.openInPlace]
      if let source = context.options.sourceApplication { options[.sourceApplication] = source }
      if let annotation = context.options.annotation { options[.annotation] = annotation }
      _ = appDelegate.application(UIApplication.shared, open: context.url, options: options)
    }
  }

  private func continueActivity(_ activity: NSUserActivity) {
    guard let appDelegate = UIApplication.shared.delegate as? AppDelegate else { return }
    _ = appDelegate.application(UIApplication.shared, continue: activity, restorationHandler: { _ in })
  }

  func sceneDidBecomeActive(_ scene: UIScene) {
    (UIApplication.shared.delegate as? AppDelegate)?.applicationDidBecomeActive(UIApplication.shared)
  }

  func sceneWillResignActive(_ scene: UIScene) {
    (UIApplication.shared.delegate as? AppDelegate)?.applicationWillResignActive(UIApplication.shared)
  }

  func sceneWillEnterForeground(_ scene: UIScene) {
    (UIApplication.shared.delegate as? AppDelegate)?.applicationWillEnterForeground(UIApplication.shared)
  }

  func sceneDidEnterBackground(_ scene: UIScene) {
    (UIApplication.shared.delegate as? AppDelegate)?.applicationDidEnterBackground(UIApplication.shared)
  }
}
