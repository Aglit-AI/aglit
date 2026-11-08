// Dev opens its installed UI and adopts only compatible private Metro bytes.
import CryptoKit

private final class AglitDevConnection {
  static let shared = AglitDevConnection()
  var liveBundleURL: URL?
  private let nativeFingerprint = "__AGLIT_NATIVE_COMPATIBILITY_FINGERPRINT__"
  private var liveDigest: String?
  private var liveETag: String?
  private var liveRemoteURL: URL?
  private var loaded = false
  private var probing = false
  private var timer: Timer?
  private var observers: [NSObjectProtocol] = []
  private var lastFailure: String?
  private weak var window: UIWindow?

  private init() {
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

  private func compatible(_ response: URLResponse?, status: Int = 200) -> Bool {
    guard nativeFingerprint.count == 64,
          let response = response as? HTTPURLResponse, response.statusCode == status,
          response.url?.scheme == "https", response.url?.host == "metro.aglit.app",
          response.url?.port == nil, response.url?.user == nil, response.url?.password == nil else { return false }
    return response.value(forHTTPHeaderField: "x-aglit-native-compatibility") == nativeFingerprint
  }

  func probe() {
    // Standalone qualification opts out for this app process only.
    guard ProcessInfo.processInfo.environment["AGLIT_DEV_AUTO_CONNECT_METRO"] != "0",
          loaded, window != nil, !probing, UIApplication.shared.applicationState == .active,
          let origin = URL(string: "https://metro.aglit.app") else { return }
    probing = true
    let previousETag = liveETag
    let previousRemoteURL = liveRemoteURL
    var request = URLRequest(url: origin, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
    request.setValue("ios", forHTTPHeaderField: "expo-platform")
    request.setValue("application/expo+json,application/json", forHTTPHeaderField: "accept")
    URLSession.shared.dataTask(with: request) { [weak self] data, response, _ in
      guard let self else { return }
      guard self.compatible(response), let data, data.count <= 1048576,
            let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let asset = manifest["launchAsset"] as? [String: Any],
            let raw = asset["url"] as? String, var components = URLComponents(string: raw),
            components.scheme == "https", components.host == "metro.aglit.app",
            components.port == nil, components.user == nil, components.password == nil else {
        self.finishFailure("Private Metro manifest unavailable or native compatibility differs")
        return
      }
      // Stage a complete bundle; lazy chunks must not bypass byte admission.
      components.queryItems = (components.queryItems ?? []).filter { !["lazy", "dev", "hot", "modulesOnly", "runModule"].contains($0.name) } + [
        URLQueryItem(name: "lazy", value: "false"), URLQueryItem(name: "dev", value: "false"),
        URLQueryItem(name: "hot", value: "false"), URLQueryItem(name: "modulesOnly", value: "false"),
        URLQueryItem(name: "runModule", value: "true")]
      guard let selected = components.url else { self.finishFailure("Private Metro bundle URL unavailable"); return }
      var source = URLRequest(url: selected, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 120)
      source.setValue("application/javascript", forHTTPHeaderField: "accept")
      if previousRemoteURL == selected, let tag = previousETag { source.setValue(tag, forHTTPHeaderField: "If-None-Match") }
      URLSession.shared.dataTask(with: source) { [weak self] bytes, response, _ in
        guard let self else { return }
        if self.compatible(response, status: 304), previousRemoteURL == selected, previousETag != nil {
          DispatchQueue.main.async { self.probing = false; self.lastFailure = nil }
          return
        }
        guard self.compatible(response), let bytes, !bytes.isEmpty, bytes.count <= 67108864 else {
          self.finishFailure("Private Metro bundle unavailable or native compatibility differs")
          return
        }
        do {
          let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
          let directory = try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .resolvingSymlinksInPath().appendingPathComponent("AglitDevelopmentBundles/\(self.nativeFingerprint)", isDirectory: true)
          try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
          let staged = directory.appendingPathComponent("\(digest).jsbundle")
          guard staged.resolvingSymlinksInPath().standardizedFileURL == staged.standardizedFileURL else {
            self.finishFailure("Private Metro staging scope changed"); return
          }
          if FileManager.default.fileExists(atPath: staged.path) {
            guard try Data(contentsOf: staged) == bytes else { self.finishFailure("Private Metro staged bytes changed"); return }
          } else {
            try bytes.write(to: staged, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: staged.path)
          }
          DispatchQueue.main.async {
            self.probing = false
            guard UIApplication.shared.applicationState == .active, self.liveDigest != digest else { return }
            self.lastFailure = nil
            self.liveDigest = digest
            self.liveRemoteURL = selected
            let tag = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "etag")
            self.liveETag = tag.flatMap { $0.utf8.count <= 512 && !$0.contains("\r") && !$0.contains("\n") ? $0 : nil }
            self.liveBundleURL = staged
            self.loaded = false
            self.retainRecentBundles(in: directory, current: staged)
            NSLog("[AglitDev] Loading admitted local bundle %@ native %@", String(digest.prefix(12)), String(self.nativeFingerprint.prefix(12)))
            RCTTriggerReloadCommandListeners("Compatible private development source connected")
          }
        } catch { self.finishFailure("Private Metro bundle staging unavailable") }
      }.resume()
    }.resume()
  }

  private func retainRecentBundles(in directory: URL, current: URL) {
    // Only this generation's owned, content-addressed cache is eligible.
    let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey, .contentModificationDateKey])) ?? []
    var candidates: [(URL, Date)] = []
    for file in files {
      guard file.lastPathComponent.range(of: "^[a-f0-9]{64}\\.jsbundle$", options: .regularExpression) != nil,
            let values = try? file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .contentModificationDateKey]),
            values.isRegularFile == true, values.isSymbolicLink != true else { continue }
      candidates.append((file, values.contentModificationDate ?? .distantPast))
    }
    candidates.sort { $0.1 > $1.1 }
    for (file, _) in candidates.filter({ $0.0 != current }).dropFirst(2) { try? FileManager.default.removeItem(at: file) }
  }

  private func finishFailure(_ failure: String) {
    let safe = String(failure.prefix(180))
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.probing = false
      guard self.lastFailure != safe else { return }
      self.lastFailure = safe
      NSLog("[AglitDev] %@; retaining working UI", safe)
    }
  }
}
