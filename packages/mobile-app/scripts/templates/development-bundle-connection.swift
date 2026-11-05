
// Dev always opens its installed UI. Private Metro is an optional live source.
private final class AglitDevConnection {
  static let shared = AglitDevConnection()
  var liveBundleURL: URL?
  private var loaded = false
  private var probing = false
  private var timer: Timer?
  private var observers: [NSObjectProtocol] = []
  private var lastFailure: String?
  private weak var window: UIWindow?

  private init() {
    // React Native's normal URLSession loader uses this cache. Allow the live
    // bundle to survive a process restart and revalidate through private Metro.
    URLCache.shared.memoryCapacity = max(URLCache.shared.memoryCapacity, 32 * 1024 * 1024)
    URLCache.shared.diskCapacity = max(URLCache.shared.diskCapacity, 1024 * 1024 * 1024)
    NSLog("[AglitDev] Persistent URL cache configured: memory=%ld disk=%ld", URLCache.shared.memoryCapacity, URLCache.shared.diskCapacity)
    for name in ["RCTJavaScriptDidLoadNotification", "RCTInstanceDidLoadBundle"] {
      observers.append(NotificationCenter.default.addObserver(forName: Notification.Name(name), object: nil, queue: .main) { [weak self] _ in
        self?.loaded = true
        self?.probe()
      })
    }
  }

  func start(window: UIWindow) {
    self.window = window
    timer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in self?.probe() }
    probe()
  }

  func probe() {
    // The separate Dev app follows its fixed private source by default, including
    // launches from SpringBoard/TestFlight. Standalone qualification can opt out.
    guard ProcessInfo.processInfo.environment["AGLIT_DEV_AUTO_CONNECT_METRO"] != "0",
          loaded, window != nil, !probing, liveBundleURL == nil,
          UIApplication.shared.applicationState == .active,
          let origin = URL(string: "https://metro.aglit.app") else { return }
    probing = true
    var request = URLRequest(url: origin, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
    request.setValue("ios", forHTTPHeaderField: "expo-platform")
    request.setValue("application/expo+json,application/json", forHTTPHeaderField: "accept")
    URLSession.shared.dataTask(with: request) { [weak self] data, response, error in
      var bundle: URL?
      if (response as? HTTPURLResponse)?.statusCode == 200,
         let data, let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
         let asset = manifest["launchAsset"] as? [String: Any],
         let raw = asset["url"] as? String, let url = URL(string: raw),
         url.scheme == "https", url.host == "metro.aglit.app" {
        bundle = url
      }
      guard let selected = bundle else {
        self?.finishFailure("Metro manifest: " + (error?.localizedDescription ?? "HTTP \((response as? HTTPURLResponse)?.statusCode ?? 0)"))
        return
      }
      // A valid manifest does not establish that its bundle can load. Keep the
      // working installed UI until the complete JavaScript is in the URL cache
      // used by React Native, rather than switching into a long white screen.
      var source = URLRequest(url: selected, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 120)
      source.setValue("application/javascript", forHTTPHeaderField: "accept")
      URLSession.shared.dataTask(with: source) { [weak self] bytes, response, error in
        guard let response = response as? HTTPURLResponse, response.statusCode == 200,
              response.url?.scheme == "https", response.url?.host == "metro.aglit.app",
              let bytes, !bytes.isEmpty else {
          let metroError = bytes.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?["message"] as? String
          self?.finishFailure("Metro bundle: " + (metroError ?? error?.localizedDescription ?? "HTTP \((response as? HTTPURLResponse)?.statusCode ?? 0)"))
          return
        }
        // Store explicitly as well: the bridge uses a separate URLSession.
        URLCache.shared.storeCachedResponse(CachedURLResponse(response: response, data: bytes), for: source)
        DispatchQueue.main.async {
          guard let self else { return }
          self.probing = false
          guard UIApplication.shared.applicationState == .active else { return }
          self.lastFailure = nil
          self.liveBundleURL = selected
          NSLog("[AglitDev] Switching from bundled UI to private Metro")
          RCTTriggerReloadCommandListeners("Private development server connected")
        }
      }.resume()
    }.resume()
  }

  private func finishFailure(_ failure: String) {
    let safe = String(failure
      .replacingOccurrences(of: "https?://[^\\s\"'<>]+", with: "[URL]", options: .regularExpression)
      .replacingOccurrences(of: "(?i)Bearer\\s+[^\\s\"'<>]+", with: "Bearer [redacted]", options: .regularExpression)
      .prefix(1600))
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.probing = false
      NSLog("[AglitDev] %@; keeping bundled UI", safe)
      guard self.lastFailure != safe, UIApplication.shared.applicationState == .active,
            let root = self.window?.rootViewController, root.presentedViewController == nil else { return }
      self.lastFailure = safe
      let alert = UIAlertController(title: "Development source failed", message: safe, preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "Keep installed UI", style: .cancel))
      alert.addAction(UIAlertAction(title: "Retry Metro", style: .default) { [weak self] _ in
        self?.lastFailure = nil
        self?.probe()
      })
      root.present(alert, animated: true)
    }
  }
}
