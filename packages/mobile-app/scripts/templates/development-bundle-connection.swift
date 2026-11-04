
// Dev always opens its installed UI. Private Metro is an optional live source.
private final class AglitDevConnection {
  static let shared = AglitDevConnection()
  var liveBundleURL: URL?
  private var loaded = false
  private var probing = false
  private var timer: Timer?
  private var observers: [NSObjectProtocol] = []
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
    URLSession.shared.dataTask(with: request) { [weak self] data, response, _ in
      var bundle: URL?
      if (response as? HTTPURLResponse)?.statusCode == 200,
         let data, let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
         let asset = manifest["launchAsset"] as? [String: Any],
         let raw = asset["url"] as? String, let url = URL(string: raw),
         url.scheme == "https", url.host == "metro.aglit.app" {
        bundle = url
      }
      let selected = bundle
      DispatchQueue.main.async {
        guard let self else { return }
        self.probing = false
        guard let selected else {
          NSLog("[AglitDev] Private Metro unavailable; keeping bundled UI")
          return
        }
        self.liveBundleURL = selected
        NSLog("[AglitDev] Switching from bundled UI to private Metro")
        RCTTriggerReloadCommandListeners("Private development server connected")
      }
    }.resume()
  }
}
