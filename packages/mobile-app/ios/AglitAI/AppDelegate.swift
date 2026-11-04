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
    NotificationCenterManager.shared.addDelegate(AglitNotificationActionExecutor.shared)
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

private final class AglitNotificationActionExecutor: NotificationDelegate {
  static let shared = AglitNotificationActionExecutor()

  private let retiredActions: Set<String> = [
    "reply", "approve", "reject", "add_todo", "reopen_todo", "send_clarification"
  ]

  func didReceive(_ response: UNNotificationResponse, completionHandler completion: @escaping () -> Void) -> Bool {
    guard retiredActions.contains(response.actionIdentifier) else { return false }
    // Old delivered notifications may still carry native action buttons. The
    // direct capability endpoint is retired; consume the tap without sending.
    completion()
    return true
  }

  func execute(request: UNNotificationRequest, userInfo: [String: Any], action: String,
               userText: String?, completion: @escaping () -> Void) -> Bool {
    guard retiredActions.contains(action) else { return false }
    completion()
    return true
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

  init(downstream: UNUserNotificationCenterDelegate) {
    self.downstream = downstream
    super.init()
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                              withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    let info = notification.request.content.userInfo
    if info["encryptedPayload"] != nil || info["_aglitForegroundPresentationToken"] != nil ||
        info["_aglitNativePresentationReceipt"] != nil {
      // Delivery listeners may run, but their outer fields/tokens/options never
      // authorize display. No decrypted content is queued with the OS.
      downstream.userNotificationCenter?(center, willPresent: notification, withCompletionHandler: { _ in })
      DispatchQueue.main.async {
        AglitForegroundNotificationPresenter.shared.present(notification.request)
        completionHandler([])
      }
      return
    }
    if downstream.responds(to: NSSelectorFromString("userNotificationCenter:willPresentNotification:withCompletionHandler:")) {
      downstream.userNotificationCenter?(center, willPresent: notification, withCompletionHandler: completionHandler)
    } else { completionHandler([]) }
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                              withCompletionHandler completionHandler: @escaping () -> Void) {
    if downstream.responds(to: NSSelectorFromString("userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:")) {
      downstream.userNotificationCenter?(center, didReceive: response, withCompletionHandler: completionHandler)
    } else { completionHandler() }
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, openSettingsFor notification: UNNotification?) {
    downstream.userNotificationCenter?(center, openSettingsFor: notification)
  }
}

// An in-app banner has no pending/delivered OS copy that can outlive revocation.
// Presentation and every native trust/key mutation run on the main queue; the
// last account/generation check and insertion therefore form one ordered step.
final class AglitForegroundNotificationPresenter: NSObject {
  static let shared = AglitForegroundNotificationPresenter()
  private var banner: UIView?
  private var dismissal: DispatchWorkItem?
  private struct Context {
    let request: UNNotificationRequest
    let account: String
    let generation: String
    let expiresAt: Int64
    let owner: UUID
  }
  private var context: Context?
  private var actionPrompt: UIAlertController?
  private var actionInFlight = false

  private override init() {
    super.init()
    NotificationCenter.default.addObserver(self, selector: #selector(invalidate),
      name: UIApplication.willResignActiveNotification, object: nil)
  }

  @objc func invalidate() {
    precondition(Thread.isMainThread)
    dismissal?.cancel()
    dismissal = nil
    banner?.removeFromSuperview()
    banner = nil
    context = nil
    actionInFlight = false
    actionPrompt?.dismiss(animated: false)
    actionPrompt = nil
  }

  func revoke() {
    invalidate()
    // Retire only the obsolete JS foreground path from earlier binaries. Keep
    // real remote/background notifications and unrelated local notifications.
    let center = UNUserNotificationCenter.current()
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

  func present(_ request: UNNotificationRequest) {
    precondition(Thread.isMainThread)
    guard UIApplication.shared.applicationState == .active,
          let verified = SharedKeychainModule.foregroundPayload(request),
          let window = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
            .filter({ $0.activationState == .foregroundActive }).flatMap({ $0.windows }).first(where: { $0.isKeyWindow }),
          let body = notificationText(verified.payload["message"]) ?? notificationText(verified.payload["body"]) ??
            notificationText(verified.payload["toolReason"]) ?? notificationText(verified.payload["actionLabel"]) else { return }

    let owner = UUID()
    let view = UIControl()
    view.addAction(UIAction { [weak self] _ in self?.handleAction("view_session", owner: owner) }, for: .touchUpInside)
    view.translatesAutoresizingMaskIntoConstraints = false
    view.backgroundColor = .secondarySystemBackground
    view.layer.cornerRadius = 14
    view.layer.shadowOpacity = 0.2
    view.layer.shadowRadius = 8
    let title = UILabel()
    title.font = .preferredFont(forTextStyle: .headline)
    title.adjustsFontForContentSizeCategory = true
    title.numberOfLines = 2
    title.text = notificationText(verified.payload["title"]) ?? "Aglit AI"
    title.isUserInteractionEnabled = true
    let titleTap = UITapGestureRecognizer(target: self, action: #selector(openBanner(_:)))
    titleTap.name = owner.uuidString
    title.addGestureRecognizer(titleTap)
    let message = UILabel()
    message.font = .preferredFont(forTextStyle: .subheadline)
    message.adjustsFontForContentSizeCategory = true
    message.numberOfLines = 4
    message.text = body
    message.isUserInteractionEnabled = true
    let messageTap = UITapGestureRecognizer(target: self, action: #selector(openBanner(_:)))
    messageTap.name = owner.uuidString
    message.addGestureRecognizer(messageTap)
    let close = UIButton(type: .system)
    close.setTitle("Dismiss", for: .normal)
    close.accessibilityLabel = "Dismiss notification"
    close.addTarget(self, action: #selector(invalidate), for: .touchUpInside)
    let header = UIStackView(arrangedSubviews: [title, close])
    header.axis = .horizontal
    header.spacing = 12
    close.setContentHuggingPriority(.required, for: .horizontal)
    let stack = UIStackView(arrangedSubviews: [header, message])
    if let subtitle = notificationText(verified.payload["subtitle"]) {
      let label = UILabel()
      label.font = .preferredFont(forTextStyle: .caption1)
      label.numberOfLines = 2
      label.text = subtitle
      stack.insertArrangedSubview(label, at: 1)
    }
    var actions = notificationActions(verified.payload)
    if navigationURL(verified.payload) != nil { actions.insert(("view_session", "Open Chat"), at: 0) }
    for offset in stride(from: 0, to: actions.count, by: 2) {
      let row = UIStackView()
      row.axis = .horizontal
      row.distribution = .fillEqually
      row.spacing = 12
      for (action, label) in actions[offset..<min(offset + 2, actions.count)] {
        let button = UIButton(type: .system)
        button.setTitle(label, for: .normal)
        if action == "reject" { button.setTitleColor(.systemRed, for: .normal) }
        button.addAction(UIAction { [weak self] _ in self?.handleAction(action, owner: owner) }, for: .touchUpInside)
        row.addArrangedSubview(button)
      }
      stack.addArrangedSubview(row)
    }
    stack.axis = .vertical
    stack.spacing = 6
    stack.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
      stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
      stack.topAnchor.constraint(equalTo: view.topAnchor, constant: 12),
      stack.bottomAnchor.constraint(equalTo: view.bottomAnchor, constant: -12)
    ])
    // Recheck after all preparation and immediately before inserting private UI.
    guard UIApplication.shared.applicationState == .active,
          SharedKeychainModule.foregroundTrustMatches(verified.account, generation: verified.generation),
          verified.expiresAt > Int64(Date().timeIntervalSince1970 * 1000) else { return }
    invalidate()
    banner = view
    context = Context(request: request, account: verified.account, generation: verified.generation,
                      expiresAt: verified.expiresAt, owner: owner)
    window.addSubview(view)
    NSLayoutConstraint.activate([
      view.leadingAnchor.constraint(equalTo: window.safeAreaLayoutGuide.leadingAnchor, constant: 12),
      view.trailingAnchor.constraint(equalTo: window.safeAreaLayoutGuide.trailingAnchor, constant: -12),
      view.topAnchor.constraint(equalTo: window.safeAreaLayoutGuide.topAnchor, constant: 8)
    ])
    scheduleDismissal(owner: owner, maximumSeconds: 8)
  }

  private func scheduleDismissal(owner: UUID, maximumSeconds: Double) {
    dismissal?.cancel()
    guard let context, context.owner == owner else { return }
    let work = DispatchWorkItem { [weak self] in
      guard let self, self.context?.owner == owner else { return }
      self.invalidate()
    }
    dismissal = work
    let remaining = Double(context.expiresAt) / 1000 - Date().timeIntervalSince1970
    DispatchQueue.main.asyncAfter(deadline: .now() + max(0, min(maximumSeconds, remaining)), execute: work)
  }

  @objc private func openBanner(_ gesture: UITapGestureRecognizer) {
    guard let name = gesture.name, let owner = UUID(uuidString: name) else { return }
    handleAction("view_session", owner: owner)
  }

  private func validatedAction(owner: UUID) -> (context: Context, payload: [String: Any])? {
    guard !actionInFlight, let context, context.owner == owner,
          UIApplication.shared.applicationState == .active,
          context.expiresAt > Int64(Date().timeIntervalSince1970 * 1000),
          let payload = SharedKeychainModule.foregroundActionPayload(context.request,
            account: context.account, generation: context.generation) else { return nil }
    return (context, payload)
  }

  private func notificationActions(_ payload: [String: Any]) -> [(String, String)] {
    // Only Open Chat is supported after retiring direct notification actions.
    return []
  }

  private func handleAction(_ action: String, owner: UUID, userText: String? = nil) {
    guard let verified = validatedAction(owner: owner) else { return }
    if action == "view_session" {
      guard let url = navigationURL(verified.payload) else { return }
      // Only the routing URL enters the existing linking boundary. Account and
      // resource access remain governed by the normal authenticated app route.
      _ = RCTLinkingManager.application(UIApplication.shared, open: url, options: [:])
      invalidate()
      return
    }
    guard notificationActions(verified.payload).contains(where: { $0.0 == action }) else { return }
    if ["reply", "add_todo", "reopen_todo", "send_clarification"].contains(action), userText == nil {
      showTextInput(action, owner: owner)
      return
    }
    let text = userText?.trimmingCharacters(in: .whitespacesAndNewlines)
    if userText != nil && (text?.isEmpty ?? true) {
      scheduleDismissal(owner: owner, maximumSeconds: 8)
      return
    }
    // Reverify at final submission, including after native text entry. This is
    // the same main queue as revocation; no stale prompt can authorize a send.
    guard let submitted = validatedAction(owner: owner) else { return }
    actionInFlight = true
    _ = AglitNotificationActionExecutor.shared.execute(request: submitted.context.request,
      userInfo: submitted.payload, action: action, userText: text) { [weak self] in
        guard let self, self.context?.owner == owner else { return }
        self.invalidate()
      }
  }

  private func showTextInput(_ action: String, owner: UUID) {
    guard validatedAction(owner: owner) != nil, actionPrompt == nil,
          var controller = banner?.window?.rootViewController else { return }
    while let presented = controller.presentedViewController { controller = presented }
    // Preserve an unrelated native approval/dialog rather than layering over it.
    guard !(controller is UIAlertController) else { return }
    let labels: [String: (String, String)] = [
      "reply": ("Reply", "Type your reply…"), "add_todo": ("Add Todo", "Add one or more todos…"),
      "reopen_todo": ("Reopen Todo", "Type your reason…"), "send_clarification": ("Clarify", "Clarify what the agent should do…")]
    guard let (title, placeholder) = labels[action] else { return }
    let prompt = UIAlertController(title: title, message: nil, preferredStyle: .alert)
    prompt.addTextField { $0.placeholder = placeholder }
    prompt.addAction(UIAlertAction(title: "Cancel", style: .cancel) { [weak self] _ in
      guard let self, self.context?.owner == owner else { return }
      self.actionPrompt = nil
      self.scheduleDismissal(owner: owner, maximumSeconds: 8)
    })
    prompt.addAction(UIAlertAction(title: action == "reopen_todo" ? "Reopen" : "Send", style: .default) { [weak self, weak prompt] _ in
      guard let self, self.context?.owner == owner else { return }
      self.actionPrompt = nil
      self.handleAction(action, owner: owner, userText: prompt?.textFields?.first?.text ?? "")
    })
    actionPrompt = prompt
    scheduleDismissal(owner: owner, maximumSeconds: 300)
    controller.present(prompt, animated: true)
  }

  private func navigationURL(_ payload: [String: Any]) -> URL? {
    let device = notificationText(payload["deviceId"])
    let hasProof = notificationText(payload["proofImageUrl"]) != nil || notificationText(payload["imageUrl"]) != nil
    let audit = hasProof && notificationText(payload["type"]) != "tool_approval_required"
    let allowed = Set(["agentId", "deviceId", "taskId", "sessionId", "mode", "audit", "loginToken", "followup"])
    var components: URLComponents
    var isExplicit = false
    if let explicit = notificationText(payload["deepLink"]),
       let parsed = URLComponents(string: explicit), parsed.scheme == "aglit-ai",
       parsed.host != nil, parsed.user == nil, parsed.password == nil, parsed.port == nil {
      components = parsed
      isExplicit = true
      components.queryItems = (parsed.queryItems ?? []).filter { allowed.contains($0.name) }
    } else {
      guard let session = notificationText(payload["sessionId"]) else { return nil }
      components = URLComponents()
      components.scheme = "aglit-ai"
      if let device {
        components.host = "employees"
        components.percentEncodedPath = "/\(routeComponent(device))/chats/\(routeComponent(session))"
      } else {
        var agent = notificationText(payload["agentId"])
        if agent == nil, let image = notificationText(payload["proofImageUrl"]) ?? notificationText(payload["imageUrl"]),
           image.hasPrefix("/session-assets/") {
          let parts = image.split(separator: "/")
          if parts.count >= 3, String(parts[2]).removingPercentEncoding == session {
            agent = String(parts[1]).removingPercentEncoding
          }
        }
        components.host = "session"
        components.percentEncodedPath = "/\(routeComponent(agent ?? "root-agent"))/\(routeComponent(session))"
      }
    }
    if let device, components.host == "session" {
      let parts = components.path.split(separator: "/")
      if let session = notificationText(payload["sessionId"]) ?? (parts.count >= 2 ? String(parts[1]) : nil) {
        components.host = "employees"
        components.percentEncodedPath = "/\(routeComponent(device))/chats/\(routeComponent(session))"
        components.queryItems = (components.queryItems ?? []).filter { $0.name != "deviceId" }
      }
    } else if let device, isExplicit, components.host != "devices",
              !(components.queryItems ?? []).contains(where: { $0.name == "deviceId" }) {
      components.queryItems = (components.queryItems ?? []) + [URLQueryItem(name: "deviceId", value: device)]
    }
    if audit && !(components.queryItems ?? []).contains(where: { $0.name == "audit" }) {
      components.queryItems = (components.queryItems ?? []) + [URLQueryItem(name: "audit", value: "1")]
    }
    return components.url
  }

  private func routeComponent(_ value: String) -> String {
    value.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/?#"))) ?? ""
  }

  private func notificationText(_ value: Any?) -> String? {
    guard let text = value as? String else { return nil }
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : String(trimmed.prefix(4096))
  }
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
