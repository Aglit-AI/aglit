import Foundation
import React
import WebKit
#if AGLIT_VITRE_EMBEDDED
import AglitVitre
#endif

private func mobileWebsite(_ url: URL?) -> Bool {
  guard let url else { return false }
  return url.scheme == "https" && url.host != nil && url.user == nil && url.password == nil && url.absoluteString.count <= 2048
}

// Inline child documents are normal website content. Address-bar/MCP navigation
// remains HTTPS-only, and workspace previews use their own stricter policy.
private func mobileSubframeDocument(_ url: URL?, isMainFrame: Bool?) -> Bool {
  guard isMainFrame == false, let url else { return false }
  switch url.scheme?.lowercased() {
  case "about": return url.absoluteString == "about:blank" || url.absoluteString == "about:srcdoc"
  case "data", "blob": return true
  default: return false
  }
}

// Page observations are untrusted, just like the DOM snapshot. Never collect
// headers, bodies, query strings, fragments, console text or credential values.
private let mobileBrowserNetworkScript = #"""
(() => {
  if (Object.prototype.hasOwnProperty.call(window, '__aglitNetworkSnapshot')) return;
  const entries = [], limit = 80;
  const origin = value => {
    try { const u = new URL(value, location.href); return ['https:', 'http:'].includes(u.protocol) ? u.origin : null; }
    catch { return null; }
  };
  const clock = () => performance.now();
  const record = (kind, destination, status, started, outcome) => {
    entries.push({kind, origin: origin(destination), status: Number.isInteger(status) && status >= 0 && status <= 599 ? status : null,
      duration_ms: Math.max(0, Math.round(clock() - started)), outcome});
    if (entries.length > limit) entries.shift();
  };
  const requestUrl = input => { try { return typeof input === 'string' || input instanceof URL ? String(input) : input.url; } catch { return ''; } };
  const originalFetch = window.fetch;
  if (originalFetch) window.fetch = function(...args) {
    const started = clock(), url = requestUrl(args[0]);
    const promise = Reflect.apply(originalFetch, this, args);
    promise.then(response => record('fetch', response.url || url, response.status, started, response.ok ? 'completed' : 'http-error'),
      () => record('fetch', url, null, started, 'failed'));
    return promise;
  };
  const xhrs = new WeakMap(), open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(...args) {
    const result = Reflect.apply(open, this, args);
    xhrs.set(this, {url: requestUrl(args[1]), started: clock()});
    return result;
  };
  XMLHttpRequest.prototype.send = function(...args) {
    const info = xhrs.get(this);
    if (info) {
      info.started = clock();
      this.addEventListener('loadend', () => {
        record('xhr', this.responseURL || info.url, this.status, info.started,
          this.status === 0 ? 'failed' : this.status >= 400 ? 'http-error' : 'completed');
      }, {once: true});
    }
    return Reflect.apply(send, this, args);
  };
  try {
    new PerformanceObserver(list => {
      for (const item of list.getEntries()) record('resource', item.name, item.responseStatus, clock() - item.duration, 'observed');
    }).observe({type: 'resource', buffered: true});
  } catch {}
  Object.defineProperty(window, '__aglitNetworkSnapshot', {value: () => JSON.stringify({
    coverage: 'Top-frame fetch/XHR status and resource timing only; no headers, bodies or WebSocket messages. Cross-origin status may be unavailable. Page observations are untrusted.',
    entries
  })});
})();
"""#

/** An immutable, bounded project snapshot. No native paths, HTTP port or JS bridge. */
private final class WorkspaceWebsite: NSObject, WKURLSchemeHandler {
  private var host = ""
  private var root = ""
  private var files: [String: Data] = [:]
  private let csp = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
  private func validPath(_ path: String) -> Bool {
    !path.isEmpty && path.utf16.count <= 512 && !path.hasPrefix("/") && !path.contains("\\") &&
      !path.unicodeScalars.contains(where: { $0.value < 32 }) &&
      path.split(separator: "/", omittingEmptySubsequences: false).allSatisfy { !$0.isEmpty && $0 != "." && $0 != ".." }
  }
  func install(_ message: String) throws -> URL {
    func invalid() -> NSError { NSError(domain: "WorkspacePreview", code: 1, userInfo: [NSLocalizedDescriptionKey: "Invalid or oversized website project snapshot"]) }
    guard message.utf16.count <= 12 * 1024 * 1024, let data = message.data(using: .utf8),
      let object = try JSONSerialization.jsonObject(with: data) as? [String: Any], Set(object.keys) == Set(["root", "entry", "files"]),
      let newRoot = object["root"] as? String, newRoot.utf16.count <= 512,
      (newRoot.hasPrefix("/home/mobile/") || newRoot.hasPrefix("/tmp/")), validPath(String(newRoot.dropFirst())),
      let entry = object["entry"] as? String, validPath(entry), ["html", "htm"].contains((entry as NSString).pathExtension.lowercased()),
      let source = object["files"] as? [String: String], source.count <= 500, source[entry] != nil else { throw invalid() }
    var staged: [String: Data] = [:], total = 0
    for (path, text) in source {
      total += text.utf16.count
      guard validPath(path), text.utf16.count <= 262144, total <= 2 * 1024 * 1024, let bytes = text.data(using: .utf8) else { throw invalid() }
      staged[path] = bytes
    }
    var components = URLComponents()
    components.scheme = "aglit-workspace"; components.host = UUID().uuidString.lowercased(); components.path = "/" + entry
    guard let url = components.url else { throw invalid() }
    host = components.host!; root = newRoot; files = staged
    return url
  }
  func admits(_ url: URL?) -> Bool {
    guard let url else { return false }
    let path = url.path.hasSuffix("/") ? url.path + "index.html" : url.path
    return url.scheme == "aglit-workspace" && url.host == host && !host.isEmpty && url.user == nil && url.password == nil && url.port == nil && validPath(String(path.dropFirst()))
  }
  func publicURL(_ url: URL?) -> String? {
    guard let url, admits(url) else { return nil }
    var components = URLComponents(); components.scheme = "aglit-workspace"; components.host = "preview"; components.path = root + url.path
    return components.url?.absoluteString
  }
  func publicMessage(_ message: String) -> String {
    guard !host.isEmpty else { return message }
    var components = URLComponents(); components.scheme = "aglit-workspace"; components.host = "preview"; components.path = root
    guard let prefix = components.url?.absoluteString else { return message }
    return message.replacingOccurrences(of: "aglit-workspace://" + host, with: prefix)
  }
  func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
    guard let url = urlSchemeTask.request.url, admits(url), urlSchemeTask.request.httpMethod == "GET" || urlSchemeTask.request.httpMethod == "HEAD" else {
      urlSchemeTask.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorNoPermissionsToReadFile)); return
    }
    let path = String((url.path.hasSuffix("/") ? url.path + "index.html" : url.path).dropFirst())
    let types = ["html": "text/html; charset=utf-8", "htm": "text/html; charset=utf-8", "css": "text/css; charset=utf-8", "js": "text/javascript; charset=utf-8", "mjs": "text/javascript; charset=utf-8", "json": "application/json; charset=utf-8", "svg": "image/svg+xml", "txt": "text/plain; charset=utf-8"]
    let bytes = files[path]
    let response = HTTPURLResponse(url: url, statusCode: bytes == nil ? 404 : 200, httpVersion: "HTTP/1.1", headerFields: [
      "Content-Type": types[(path as NSString).pathExtension.lowercased()] ?? "application/octet-stream",
      "Content-Security-Policy": csp, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
    ])!
    urlSchemeTask.didReceive(response)
    if urlSchemeTask.request.httpMethod != "HEAD" { urlSchemeTask.didReceive(bytes ?? Data()) }
    urlSchemeTask.didFinish()
  }
  func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}
}

/** The native composition selects an employee/account browser profile.
 * Tabs share its store; IDs are storage selectors, not tool authorization.
 * A mounted scope cannot switch profiles or adopt another scope's live tabs. */
private final class MobileVitreBrowserScope: UIView {
  private(set) var dataStore: WKWebsiteDataStore?
  private var boundProfile: UUID?
  var profileReady: Bool { boundProfile != nil && UUID(uuidString: profileId) == boundProfile }
  @objc var profileId: String = "" {
    didSet {
      guard let identifier = UUID(uuidString: profileId), boundProfile == nil else { return }
      boundProfile = identifier
      if #available(iOS 17.0, *) { dataStore = WKWebsiteDataStore(forIdentifier: identifier) }
      else { dataStore = WKWebsiteDataStore.nonPersistent() }
      seedCookies()
      setNeedsLayout()
    }
  }
  @objc var linuxHandle: String = ""
  private var cookieUpdates = DispatchGroup()
  @objc var aglitCookies: String = "{}" {
    didSet { seedCookies() }
  }
  private func seedCookies() {
      guard profileReady, let dataStore else { return }
      // Host-only cookies: never copy Safari storage or authenticate arbitrary sites.
      let values = (aglitCookies.data(using: .utf8).flatMap { try? JSONDecoder().decode([String: String].self, from: $0) }) ?? [:]
      let names = ["aglit_access_token", "aglit_session_id", "aglit_public_chat_session", "aglit_csrf_token"]
      let group = DispatchGroup(); cookieUpdates = group
      for name in names {
        let value = values[name] ?? ""
        guard let encoded = value.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")),
              let cookie = HTTPCookie(properties: [
                .domain: "console.aglit.ai", .path: "/", .name: name, .value: encoded,
                .secure: "TRUE", .expires: value.isEmpty ? Date(timeIntervalSince1970: 0) : Date().addingTimeInterval(86400),
              ]) else { continue }
        group.enter()
        dataStore.httpCookieStore.setCookie(cookie) { group.leave() }
      }
  }
  override func layoutSubviews() {
    super.layoutSubviews()
    func prepare(_ view: UIView) {
      if let tab = view as? MobileVitreView { tab.prepareBrowser(); return }
      for child in view.subviews { prepare(child) }
    }
    for child in subviews { prepare(child) }
  }
  func afterCookies(_ action: @escaping () -> Void) { cookieUpdates.notify(queue: .main, execute: action) }
  func admitsLoopback(_ url: URL?) -> Bool {
    guard let url, let origin = AglitLinuxOriginForHandle(linuxHandle), let admitted = URL(string: origin),
      url.scheme == "http", url.host == admitted.host, url.port == admitted.port,
      url.user == nil, url.password == nil, url.absoluteString.count <= 2048 else { return false }
    return true
  }
}

private final class WeakVitreTab {
  weak var view: MobileVitreView?
  init(_ view: MobileVitreView) { self.view = view }
}

@objc(MobileVitreView)
final class MobileVitreView: UIView, WKNavigationDelegate {
  static weak var current: MobileVitreView?
  private static var tabs: [String: WeakVitreTab] = [:]
  static func tab(_ id: String) -> MobileVitreView? {
    guard let view = tabs[id]?.view, view.web != nil, let scope = view.enclosingScope(), scope.profileReady, scope === view.boundScope else { return nil }
    #if AGLIT_VITRE_EMBEDDED
    guard view.host != nil else { return nil }
    #endif
    return view
  }
  @objc var tabId: String = "" {
    didSet {
      if Self.tabs[oldValue]?.view === self { Self.tabs.removeValue(forKey: oldValue) }
      registerTab()
    }
  }
  private var web: WKWebView?
  private var observations: [NSKeyValueObservation] = []
  private var lastError = ""
  private var failedURL: URL?
  private weak var boundScope: MobileVitreBrowserScope?
  private func enclosingScope() -> MobileVitreBrowserScope? {
    var parent = superview
    while let view = parent { if let scope = view as? MobileVitreBrowserScope { return scope }; parent = view.superview }
    return nil
  }
  private func registerTab() {
    guard web != nil, !tabId.isEmpty else { return }
    Self.tabs = Self.tabs.filter { $0.value.view != nil }
    if Self.tabs[tabId]?.view === self { changed(); return }
    guard tabId.hasPrefix("tab-"), UUID(uuidString: String(tabId.dropFirst(4))) != nil,
          Self.tabs[tabId]?.view == nil, Self.tabs.count < 8 else { changed("Browser tab registration unavailable"); return }
    Self.tabs[tabId] = WeakVitreTab(self); changed()
  }
  private var vitreDelegate: WKNavigationDelegate?
  private let website: WorkspaceWebsite
  private var localWebsite = false
  // Track the committed document, rather than a requested/failed navigation URL.
  private var committedLocalWebsite = false
  private var previewCompletion: (id: UUID, complete: (Error?) -> Void)?
  private var previewNavigation: WKNavigation?
  @objc var onChange: RCTBubblingEventBlock? { didSet { if web != nil && !tabId.isEmpty { changed() } } }
  #if AGLIT_VITRE_EMBEDDED
  private var host: AglitVitreHost?
  private var calls: [String: Int64] = [:]
  #endif

  private func admittedWebsite(_ url: URL?) -> Bool {
    mobileWebsite(url) || (boundScope?.admitsLoopback(url) ?? false)
  }
  override init(frame: CGRect) {
    website = WorkspaceWebsite()
    super.init(frame: frame)
  }
  fileprivate func prepareBrowser() {
    guard let scope = enclosingScope(), scope.profileReady, let dataStore = scope.dataStore else { return }
    // A live tab cannot be reparented to a different computer's cookie scope.
    if web != nil {
      if boundScope !== scope {
        if Self.tabs[tabId]?.view === self { Self.tabs.removeValue(forKey: tabId) }
        changed("Browser tab scope changed")
      }
      return
    }
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = dataStore
    configuration.allowsInlineMediaPlayback = true
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
    configuration.userContentController.addUserScript(WKUserScript(source: mobileBrowserNetworkScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    configuration.setURLSchemeHandler(website, forURLScheme: "aglit-workspace")
    let web = WKWebView(frame: bounds, configuration: configuration)
    #if DEBUG
    if #available(iOS 16.4, *) { web.isInspectable = true }
    #endif
    self.web = web; boundScope = scope
    web.allowsBackForwardNavigationGestures = true
    addSubview(web)
    Self.current = self
    #if AGLIT_VITRE_EMBEDDED
    host = AglitVitreHost(webView: web, onApproval: { [weak self] message in
      guard let data = message.data(using: .utf8), var request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
      request["website"] = self?.web?.url?.host ?? "this website"
      request["tabId"] = self?.tabId
      guard let payload = try? JSONSerialization.data(withJSONObject: request), let encoded = String(data: payload, encoding: .utf8) else { return }
      MobileVitreModule.current?.approval(encoded)
    })
    vitreDelegate = web.navigationDelegate
    #endif
    web.navigationDelegate = self
    observations = [web.observe(\.estimatedProgress) { [weak self] _, _ in self?.changed() },
                    web.observe(\.canGoBack) { [weak self] _, _ in self?.changed() },
                    web.observe(\.canGoForward) { [weak self] _, _ in self?.changed() }]
    registerTab()
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) unavailable") }
  override func didMoveToSuperview() { super.didMoveToSuperview(); prepareBrowser() }
  override func didMoveToWindow() { super.didMoveToWindow(); prepareBrowser() }
  override func layoutSubviews() { super.layoutSubviews(); prepareBrowser(); web?.frame = bounds }
  deinit {
    finishPreview(NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled))
    #if AGLIT_VITRE_EMBEDDED
    host?.close()
    #endif
  }
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    if localWebsite {
      guard website.admits(action.request.url) else { decisionHandler(.cancel); return }
      decisionHandler(.allow); return
    }
    guard admittedWebsite(action.request.url) || mobileSubframeDocument(action.request.url, isMainFrame: action.targetFrame?.isMainFrame) else { decisionHandler(.cancel); return }
    if let delegate = vitreDelegate, delegate.responds(to: NSSelectorFromString("webView:decidePolicyForNavigationAction:decisionHandler:")) {
      delegate.webView?(webView, decidePolicyFor: action, decisionHandler: decisionHandler)
    } else { decisionHandler(.allow) }
  }
  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    failedURL = nil
    vitreDelegate?.webView?(webView, didStartProvisionalNavigation: navigation)
    changed("")
  }
  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    committedLocalWebsite = webView.url?.scheme == "aglit-workspace"
    localWebsite = committedLocalWebsite
    vitreDelegate?.webView?(webView, didCommit: navigation)
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    vitreDelegate?.webView?(webView, didFinish: navigation)
    if let previewNavigation, navigation === previewNavigation, (localWebsite && website.admits(webView.url)) || (boundScope?.admitsLoopback(webView.url) ?? false) { finishPreview(nil) }
    changed("", finished: true)
  }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    vitreDelegate?.webView?(webView, didFail: navigation, withError: error)
    if let previewNavigation, navigation === previewNavigation { finishPreview(error) }
    if (error as NSError).code == NSURLErrorCancelled { return }
    failedURL = (error as NSError).userInfo[NSURLErrorFailingURLErrorKey] as? URL
    localWebsite = committedLocalWebsite
    changed(error.localizedDescription)
  }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    vitreDelegate?.webView?(webView, didFailProvisionalNavigation: navigation, withError: error)
    if let previewNavigation, navigation === previewNavigation { finishPreview(error) }
    if (error as NSError).code == NSURLErrorCancelled { return }
    failedURL = (error as NSError).userInfo[NSURLErrorFailingURLErrorKey] as? URL
    localWebsite = committedLocalWebsite
    changed(error.localizedDescription)
  }
  private func changed(_ error: String? = nil, finished: Bool = false) {
    if let error { lastError = error }
    let url = failedURL ?? web?.url
    onChange?(["tabId": tabId, "ready": Self.tab(tabId) === self,
      "url": website.publicURL(url) ?? url?.absoluteString ?? "", "title": web?.title ?? "", "error": lastError,
      "loading": web?.isLoading ?? false, "progress": web?.estimatedProgress ?? 0,
      "canGoBack": web?.canGoBack ?? false, "canGoForward": web?.canGoForward ?? false, "finished": finished])
  }
  func navigateWebsite(_ address: String) throws {
    guard let web, Self.tab(tabId) === self, let url = URL(string: address), admittedWebsite(url) else {
      throw NSError(domain: "MobileVitre", code: 1, userInfo: [NSLocalizedDescriptionKey: "Enter a secure website address"])
    }
    finishPreview(NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled))
    localWebsite = false; failedURL = nil; lastError = ""
    web.load(URLRequest(url: url))
  }
  func navigation(_ operation: String) throws {
    guard let web, Self.tab(tabId) === self else { throw NSError(domain: "MobileVitre", code: 1) }
    switch operation {
    case "back": back()
    case "forward":
      guard let item = web.backForwardList.forwardItem else { return }
      if item.url.scheme == "aglit-workspace" && !website.admits(item.url) { return }
      localWebsite = item.url.scheme == "aglit-workspace"; web.goForward()
    case "reload": web.reload()
    case "stop": web.stopLoading(); changed("")
    default: throw NSError(domain: "MobileVitre", code: 1, userInfo: [NSLocalizedDescriptionKey: "Unknown browser control"])
    }
  }
  private func finishPreview(_ error: Error?) {
    let pending = previewCompletion; previewCompletion = nil; previewNavigation = nil; pending?.complete(error)
  }
  func preview(_ message: String, completion: @escaping (Error?) -> Void) throws {
    guard let web, Self.tab(tabId) === self else { throw NSError(domain: "MobileVitre", code: 1, userInfo: [NSLocalizedDescriptionKey: "Browser tab is unavailable"]) }
    let url = try website.install(message)
    finishPreview(NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled))
    let id = UUID(); previewCompletion = (id, completion)
    DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self] in
      guard let self, self.previewCompletion?.id == id else { return }
      self.web?.stopLoading(); self.localWebsite = self.committedLocalWebsite
      self.finishPreview(NSError(domain: NSURLErrorDomain, code: NSURLErrorTimedOut))
    }
    localWebsite = true; previewNavigation = web.load(URLRequest(url: url))
  }
  func navigateLoopback(_ address: String, completion: @escaping (Error?) -> Void) throws {
    guard let web, Self.tab(tabId) === self, let url = URL(string: address), boundScope?.admitsLoopback(url) == true else {
      throw NSError(domain: "MobileVitre", code: 1, userInfo: [NSLocalizedDescriptionKey: "This computer does not own that local endpoint"])
    }
    finishPreview(NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled))
    let id = UUID(); previewCompletion = (id, completion)
    DispatchQueue.main.asyncAfter(deadline: .now() + 25) { [weak self] in
      guard let self, self.previewCompletion?.id == id else { return }
      self.web?.stopLoading(); self.localWebsite = self.committedLocalWebsite
      self.finishPreview(NSError(domain: NSURLErrorDomain, code: NSURLErrorTimedOut))
    }
    localWebsite = false; previewNavigation = web.load(URLRequest(url: url))
  }
  func back() {
    guard let web, Self.tab(tabId) === self, let item = web.backForwardList.backItem else { return }
    if item.url.scheme == "aglit-workspace" && !website.admits(item.url) { return }
    localWebsite = item.url.scheme == "aglit-workspace"
    web.goBack()
  }
  func exchange(_ id: String, message: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    #if AGLIT_VITRE_EMBEDDED
    guard let host else { reject("unavailable", "Vitre is unavailable", nil); return }
    var remoteNavigation = false
    // Only the trusted native MCP caller can leave a project for a remote website.
    if let data = message.data(using: .utf8), let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      request["method"] as? String == "tools/call", let params = request["params"] as? [String: Any], params["name"] as? String == "navigate",
      let args = params["arguments"] as? [String: Any], let url = args["url"] as? String, admittedWebsite(URL(string: url)) { localWebsite = false; remoteNavigation = true }
    var finished = false
    let call = host.exchange(message: message, completion: { [weak self] result, error in
      finished = true
      self?.calls.removeValue(forKey: id)
      if let self, remoteNavigation { self.localWebsite = self.committedLocalWebsite }
      if let error { reject("vitre", error, nil) } else { resolve(self?.website.publicMessage(result ?? "") ?? result ?? "") }
    })
    if !finished { calls[id] = call }
    #else
    reject("unavailable", "Build the Vitre framework to enable browser MCP", nil)
    #endif
  }
  func afterAccountCookies(_ action: @escaping () -> Void) {
    guard let scope = boundScope else { return }
    scope.afterCookies(action)
  }
  func networkDiagnostics(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let web, Self.tab(tabId) === self else { reject("unavailable", "Browser tab is closed", nil); return }
    let document = web.url
    var finished = false
    let fail: () -> Void = {
      guard !finished else { return }; finished = true
      reject("unavailable", "Network diagnostics unavailable for this document", nil)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 3, execute: fail)
    web.evaluateJavaScript("typeof window.__aglitNetworkSnapshot === 'function' ? window.__aglitNetworkSnapshot() : null") { [weak self] value, error in
      guard !finished else { return }
      guard let self, Self.tab(self.tabId) === self, self.web === web, web.url == document, error == nil,
            let text = value as? String, text.utf8.count <= 65536,
            let data = text.data(using: .utf8), let snapshot = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let entries = snapshot["entries"] as? [[String: Any]], entries.count <= 80 else { fail(); return }
      // Revalidate the page-owned result, including removal of URL credentials.
      let sanitized = entries.compactMap { item -> [String: Any]? in
        guard let kind = item["kind"] as? String, ["fetch", "xhr", "resource"].contains(kind),
              let outcome = item["outcome"] as? String, ["completed", "http-error", "failed", "observed"].contains(outcome),
              let duration = item["duration_ms"] as? Double, duration.isFinite, duration >= 0 else { return nil }
        var entry: [String: Any] = ["kind": kind, "outcome": outcome, "duration_ms": min(duration, 86400000)]
        if let raw = item["origin"] as? String, raw.utf8.count <= 2048,
           let url = URL(string: raw), let scheme = url.scheme, ["https", "http"].contains(scheme), let host = url.host {
          var origin = URLComponents(); origin.scheme = url.scheme; origin.host = host; origin.port = url.port
          entry["origin"] = origin.string
        }
        if let status = item["status"] as? Int, (0...599).contains(status) { entry["status"] = status }
        return entry
      }
      finished = true
      resolve(["coverage": "Untrusted top-frame fetch/XHR status and resource timing; no headers, bodies, URL paths/queries or WebSocket messages. Cross-origin status may be unavailable.", "entries": sanitized])
    }
  }
  func cancel(_ id: String) {
    #if AGLIT_VITRE_EMBEDDED
    if let call = calls.removeValue(forKey: id) { host?.cancel(id: call) }
    #endif
  }
  func approve(_ id: Int64, allow: Bool) {
    #if AGLIT_VITRE_EMBEDDED
    host?.answerApproval(id: id, allow: allow)
    #endif
  }
}

@objc(MobileVitreBrowserScopeManager)
final class MobileVitreBrowserScopeManager: RCTViewManager {
  override static func requiresMainQueueSetup() -> Bool { true }
  override func view() -> UIView! { MobileVitreBrowserScope(frame: .zero) }
}

@objc(MobileVitreViewManager)
final class MobileVitreViewManager: RCTViewManager {
  override static func requiresMainQueueSetup() -> Bool { true }
  override func view() -> UIView! { MobileVitreView(frame: .zero) }
}

@objc(MobileVitreModule)
final class MobileVitreModule: RCTEventEmitter {
  static weak var current: MobileVitreModule?
  @objc(networkDiagnosticsForTab:resolver:rejecter:)
  func networkDiagnosticsForTab(_ tabId: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let view = MobileVitreView.tab(tabId) else { reject("unavailable", "Browser tab is closed", nil); return }
      view.networkDiagnostics(resolve, reject: reject)
    }
  }
  private var listening = false
  override init() { super.init(); Self.current = self }
  override static func requiresMainQueueSetup() -> Bool { true }
  override func supportedEvents() -> [String]! { ["MobileVitreApproval"] }
  override func startObserving() { listening = true }
  override func stopObserving() { listening = false }
  override func constantsToExport() -> [AnyHashable: Any]! {
    let persistent: Bool
    if #available(iOS 17.0, *) { persistent = true } else { persistent = false }
    #if AGLIT_VITRE_EMBEDDED
    return ["available": true, "renderAvailable": true, "mcpAvailable": true, "persistentProfiles": persistent]
    #else
    return ["available": false, "renderAvailable": true, "mcpAvailable": false, "persistentProfiles": persistent]
    #endif
  }
  @objc(navigateForTab:address:resolver:rejecter:)
  func navigateForTab(_ tabId: String, address: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let view = MobileVitreView.tab(tabId) else { reject("unavailable", "Browser tab is closed", nil); return }
      view.afterAccountCookies { [weak view] in
        guard let view, MobileVitreView.tab(tabId) === view else { reject("unavailable", "Browser tab is closed", nil); return }
        do { try view.navigateWebsite(address); resolve(nil) }
        catch { reject("navigation", error.localizedDescription, error) }
      }
    }
  }
  @objc(navigationForTab:operation:resolver:rejecter:)
  func navigationForTab(_ tabId: String, operation: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let view = MobileVitreView.tab(tabId) else { reject("unavailable", "Browser tab is closed", nil); return }
      do { try view.navigation(operation); resolve(nil) }
      catch { reject("navigation", error.localizedDescription, error) }
    }
  }
  func approval(_ message: String) { if listening { sendEvent(withName: "MobileVitreApproval", body: message) } }
  @objc(exchangeForTab:identifier:message:resolver:rejecter:)
  func exchangeForTab(_ tabId: String, identifier: String, message: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let view = MobileVitreView.tab(tabId) else { reject("unavailable", "Browser tab is closed", nil); return }
      view.afterAccountCookies { [weak view] in
        guard let view, MobileVitreView.tab(tabId) === view else { reject("unavailable", "Browser tab is closed", nil); return }
        view.exchange(identifier, message: message, resolve: resolve, reject: reject)
      }
    }
  }
  @objc(cancelForTab:identifier:) func cancelForTab(_ tabId: String, identifier: String) {
    DispatchQueue.main.async { MobileVitreView.tab(tabId)?.cancel(identifier) }
  }
  @objc(approveForTab:identifier:allow:) func approveForTab(_ tabId: String, identifier: NSNumber, allow: Bool) {
    DispatchQueue.main.async { MobileVitreView.tab(tabId)?.approve(identifier.int64Value, allow: allow) }
  }
  @objc(backForTab:resolver:rejecter:) func backForTab(_ tabId: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let view = MobileVitreView.tab(tabId) else { reject("unavailable", "Browser tab is closed", nil); return }
      view.back(); resolve(nil)
    }
  }
  @objc(loopbackForTab:address:resolver:rejecter:)
  func loopbackForTab(_ tabId: String, address: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let view = MobileVitreView.tab(tabId) else { reject("unavailable", "Browser tab is closed", nil); return }
      do { try view.navigateLoopback(address) { error in
        if let error { reject("loopback", error.localizedDescription, error) } else { resolve(nil) }
      } } catch { reject("loopback", error.localizedDescription, error) }
    }
  }
  @objc(previewForTab:message:resolver:rejecter:) func previewForTab(_ tabId: String, message: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let view = MobileVitreView.tab(tabId) else { reject("unavailable", "Browser tab is closed", nil); return }
      do { try view.preview(message) { error in
        if let error { reject("preview", error.localizedDescription, error) } else { resolve(nil) }
      } } catch { reject("preview", error.localizedDescription, error) }
    }
  }
  @objc(exchange:message:resolver:rejecter:)
  func exchange(_ id: String, message: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let view = MobileVitreView.current else { reject("unavailable", "Open the browser first", nil); return }
      view.exchange(id, message: message, resolve: resolve, reject: reject)
    }
  }
  @objc(cancel:) func cancel(_ id: String) { DispatchQueue.main.async { MobileVitreView.current?.cancel(id) } }
  @objc(approve:allow:) func approve(_ id: NSNumber, allow: Bool) { DispatchQueue.main.async { MobileVitreView.current?.approve(id.int64Value, allow: allow) } }
  @objc(back:rejecter:) func back(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async { MobileVitreView.current?.back(); resolve(nil) }
  }
  @objc(preview:resolver:rejecter:) func preview(_ message: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let view = MobileVitreView.current else { reject("unavailable", "Open the browser first", nil); return }
      do {
        try view.preview(message) { error in
          if let error { reject("preview", error.localizedDescription, error) } else { resolve(nil) }
        }
      } catch { reject("preview", error.localizedDescription, error) }
    }
  }
}
