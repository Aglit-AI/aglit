import Expo
import EXNotifications
import Firebase
import GoogleSignIn
import React
import ReactAppDependencyProvider
import UserNotifications

@UIApplicationMain
public class AppDelegate: ExpoAppDelegate {
  static var orientationLock: UIInterfaceOrientationMask = .all
  var window: UIWindow?

  var reactNativeDelegate: ExpoReactNativeFactoryDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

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
    registerNativeNotificationCategories()
    NotificationCenterManager.shared.addDelegate(AglitNotificationActionExecutor.shared)

    let delegate = ReactNativeDelegate()
    let factory = ExpoReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory
    bindReactNativeFactory(factory)

#if os(iOS) || os(tvOS)
    window = UIWindow(frame: UIScreen.main.bounds)
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
#endif

    let didFinishLaunching = super.application(application, didFinishLaunchingWithOptions: launchOptions)

    if let initialURL = AglitAIInitialDevClientURL() {
      NSLog("[AglitAI] Expo dev client is handling the initial URL: \(initialURL.absoluteString)")
    } else {
      NSLog("[AglitAI] No initial Expo dev client URL configured")
    }

    return didFinishLaunching
  }

  private func registerNativeNotificationCategories() {
    let backgroundOptions: UNNotificationActionOptions = []
    let approve = UNNotificationAction(
      identifier: "approve",
      title: "Approve",
      options: backgroundOptions)
    let reject = UNNotificationAction(
      identifier: "reject",
      title: "Reject",
      options: [.destructive])
    let viewSession = UNNotificationAction(
      identifier: "view_session",
      title: "View Session",
      options: [.foreground])
    let reply = UNTextInputNotificationAction(
      identifier: "reply",
      title: "Reply",
      options: backgroundOptions,
      textInputButtonTitle: "Send",
      textInputPlaceholder: "Type your reply...")
    let addTodo = UNTextInputNotificationAction(
      identifier: "add_todo",
      title: "Add Todo",
      options: backgroundOptions,
      textInputButtonTitle: "Add",
      textInputPlaceholder: "Add one or more todos…")
    let reopenTodo = UNTextInputNotificationAction(
      identifier: "reopen_todo",
      title: "Reopen Todo",
      options: backgroundOptions,
      textInputButtonTitle: "Reopen",
      textInputPlaceholder: "Reason required…")
    let sendClarification = UNTextInputNotificationAction(
      identifier: "send_clarification",
      title: "Send Clarification",
      options: backgroundOptions,
      textInputButtonTitle: "Send",
      textInputPlaceholder: "Clarify what the agent should do…")

    UNUserNotificationCenter.current().setNotificationCategories([
      UNNotificationCategory(
        identifier: "tool_approval",
        actions: [approve, reject],
        intentIdentifiers: [],
        options: []),
      UNNotificationCategory(
        identifier: "session_reply",
        actions: [reply],
        intentIdentifiers: [],
        options: []),
      UNNotificationCategory(
        identifier: "task_actions",
        actions: [reply, addTodo, sendClarification, viewSession],
        intentIdentifiers: [],
        options: []),
      UNNotificationCategory(
        identifier: "todo_actions",
        actions: [reply, reopenTodo, addTodo, sendClarification],
        intentIdentifiers: [],
        options: []),
    ])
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

private final class AglitNotificationActionExecutor: NotificationDelegate {
  static let shared = AglitNotificationActionExecutor()

  private let supportedActions: Set<String> = [
    "reply", "approve", "reject", "add_todo", "reopen_todo", "send_clarification"
  ]

  func didReceive(_ response: UNNotificationResponse, completionHandler completion: @escaping () -> Void) -> Bool {
    let action = response.actionIdentifier
    guard supportedActions.contains(action) else { return false }

    guard let userInfo = SharedKeychainModule.verifiedNotificationPayload(response.notification.request.content.userInfo) else {
      NSLog("[NotificationActions] Rejected unverified or inactive-account notification")
      completion()
      return true
    }
    guard
      let endpointString = nonEmptyString(userInfo["notificationActionEndpoint"]),
      let endpoint = URL(string: endpointString),
      let token = nonEmptyString(userInfo["notificationActionToken"]),
      let idempotencyKey = nonEmptyString(userInfo["notificationActionIdempotencyKey"])
    else {
      NSLog("[NotificationActions] Missing scoped action credential for %@", action)
      completion()
      return true
    }

    let userText = (response as? UNTextInputNotificationResponse)?.userText
      .trimmingCharacters(in: .whitespacesAndNewlines)
    if action == "reopen_todo" && (userText?.isEmpty ?? true) {
      NSLog("[NotificationActions] Reopen Todo requires a reason")
      completion()
      return true
    }

    let notification = response.notification

    var payload: [String: Any] = [
      "action": action,
      "idempotencyKey": idempotencyKey,
    ]
    if let userText, !userText.isEmpty {
      payload[action == "reopen_todo" ? "reason" : "content"] = userText
    }
    for key in ["agentId", "sessionId", "taskId", "todoId", "deviceId"] {
      if let value = nonEmptyString(userInfo[key]) { payload[key] = value }
    }

    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    request.setValue(idempotencyKey, forHTTPHeaderField: "Idempotency-Key")
    request.httpBody = try? JSONSerialization.data(withJSONObject: payload)

    let completionGate = NotificationActionCompletionGate(completion: completion)
    let taskIdentifier = UIApplication.shared.beginBackgroundTask(
      withName: "notification-action",
      expirationHandler: { completionGate.finish() })
    completionGate.setBackgroundTaskIdentifier(taskIdentifier)

    let requestTask = URLSession.shared.dataTask(with: request) { [weak self] _, response, error in
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      let succeeded = error == nil && (200..<300).contains(status)
      if let error {
        NSLog("[NotificationActions] %@ failed: %@", action, error.localizedDescription)
      } else {
        NSLog("[NotificationActions] %@ completed with status %d", action, status)
      }
      if succeeded {
        self?.removeResolvedNotification(notification)
      }
      completionGate.finish()
    }
    requestTask.resume()

    // Notification actions have a short OS execution budget. Keep the action alive until the
    // scoped request is acknowledged, but always release it before iOS terminates the process.
    DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 25) {
      requestTask.cancel()
      completionGate.finish()
    }
    return true
  }

  private func removeResolvedNotification(_ notification: UNNotification) {
    UNUserNotificationCenter.current().removeDeliveredNotifications(
      withIdentifiers: [notification.request.identifier]
    )
  }

  private func nonEmptyString(_ value: Any?) -> String? {
    guard let string = value as? String else { return nil }
    let trimmed = string.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
  }
}

private final class NotificationActionCompletionGate {
  private let lock = NSLock()
  private let completion: () -> Void
  private var backgroundTaskIdentifier = UIBackgroundTaskIdentifier.invalid
  private var finished = false

  init(completion: @escaping () -> Void) {
    self.completion = completion
  }

  func setBackgroundTaskIdentifier(_ identifier: UIBackgroundTaskIdentifier) {
    lock.lock()
    if finished {
      lock.unlock()
      if identifier != .invalid {
        performOnMain {
          UIApplication.shared.endBackgroundTask(identifier)
        }
      }
      return
    }
    backgroundTaskIdentifier = identifier
    lock.unlock()
  }

  func finish() {
    lock.lock()
    guard !finished else {
      lock.unlock()
      return
    }
    finished = true
    let taskIdentifier = backgroundTaskIdentifier
    lock.unlock()

    // URLSession and the timeout both finish off-main. The notification completion enters
    // UIKit's snapshot/state-restoration path, which requires the main thread.
    performOnMain { [completion] in
      if taskIdentifier != .invalid {
        UIApplication.shared.endBackgroundTask(taskIdentifier)
      }
      completion()
    }
  }

  private func performOnMain(_ operation: @escaping () -> Void) {
    if Thread.isMainThread {
      operation()
    } else {
      DispatchQueue.main.async(execute: operation)
    }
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
