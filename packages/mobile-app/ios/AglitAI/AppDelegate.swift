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
    FirebaseApp.configure()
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
      NSLog("[AglitAI] Loading initial Expo dev client URL: \(initialURL.absoluteString)")
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
        AglitAILoadDevLauncherURL(initialURL)
      }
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

private final class AglitNotificationActionExecutor: NotificationDelegate {
  static let shared = AglitNotificationActionExecutor()

  private let supportedActions: Set<String> = [
    "reply", "approve", "reject", "add_todo", "reopen_todo", "send_clarification"
  ]

  func didReceive(_ response: UNNotificationResponse, completionHandler completion: @escaping () -> Void) -> Bool {
    let action = response.actionIdentifier
    guard supportedActions.contains(action) else { return false }

    let userInfo = response.notification.request.content.userInfo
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
    acknowledgeAction(notification, body: acknowledgementBody(for: action, completed: false))

    var payload: [String: Any] = [
      "action": action,
      "idempotencyKey": idempotencyKey,
    ]
    if let userText, !userText.isEmpty {
      payload[action == "reopen_todo" ? "reason" : "content"] = userText
    }
    for key in ["agentId", "sessionId", "taskId", "todoId", "deviceId", "workspaceId"] {
      if let value = nonEmptyString(userInfo[key]) { payload[key] = value }
    }

    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    request.setValue(idempotencyKey, forHTTPHeaderField: "Idempotency-Key")
    request.httpBody = try? JSONSerialization.data(withJSONObject: payload)

    let taskIdentifier = UIApplication.shared.beginBackgroundTask(withName: "notification-action")
    URLSession.shared.dataTask(with: request) { [weak self] _, response, error in
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      let succeeded = error == nil && (200..<300).contains(status)
      if let error {
        NSLog("[NotificationActions] %@ failed: %@", action, error.localizedDescription)
      } else {
        NSLog("[NotificationActions] %@ completed with status %d", action, status)
      }
      self?.acknowledgeAction(
        notification,
        body: succeeded
          ? self?.acknowledgementBody(for: action, completed: true) ?? "Action completed"
          : "Action failed — view the session to retry"
      )
      if taskIdentifier != .invalid {
        UIApplication.shared.endBackgroundTask(taskIdentifier)
      }
    }.resume()
    completion()
    return true
  }

  private func acknowledgeAction(_ notification: UNNotification, body: String) {
    let center = UNUserNotificationCenter.current()
    let identifier = notification.request.identifier
    center.removeDeliveredNotifications(withIdentifiers: [identifier])
    let content = UNMutableNotificationContent()
    content.title = notification.request.content.title
    content.body = body
    content.sound = nil
    content.categoryIdentifier = ""
    center.add(UNNotificationRequest(identifier: identifier, content: content, trigger: nil))
  }

  private func acknowledgementBody(for action: String, completed: Bool) -> String {
    switch action {
    case "approve": return completed ? "Approved" : "Approving…"
    case "reject": return completed ? "Rejected" : "Rejecting…"
    case "reply": return completed ? "Reply sent" : "Sending reply…"
    case "add_todo": return completed ? "Todo added" : "Adding todo…"
    case "reopen_todo": return completed ? "Todo reopened" : "Reopening todo…"
    case "send_clarification": return completed ? "Clarification sent" : "Sending clarification…"
    default: return completed ? "Action completed" : "Sending…"
    }
  }

  private func nonEmptyString(_ value: Any?) -> String? {
    guard let string = value as? String else { return nil }
    let trimmed = string.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
  }
}

class ReactNativeDelegate: ExpoReactNativeFactoryDelegate {
  // Extension point for config-plugins

  override func sourceURL(for bridge: RCTBridge) -> URL? {
    // needed to return the correct URL for expo-dev-client.
    bridge.bundleURL ?? bundleURL()
  }

  override func bundleURL() -> URL? {
#if DEBUG
    if let embeddedBundleURL = Bundle.main.url(forResource: "main", withExtension: "jsbundle") {
      return embeddedBundleURL
    }
    return RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: ".expo/.virtual-metro-entry")
#else
    return Bundle.main.url(forResource: "main", withExtension: "jsbundle")
#endif
  }
}

private func AglitAIInitialDevClientURL() -> URL? {
  if let initialURLString = ProcessInfo.processInfo.environment["AGLIT_EXPO_INITIAL_URL"],
     let initialURL = URL(string: initialURLString) {
    return initialURL
  }

  if let generatedURLString = AglitAIDevServerURLString,
     let generatedURL = URL(string: generatedURLString) {
    return generatedURL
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

  return nil
}
