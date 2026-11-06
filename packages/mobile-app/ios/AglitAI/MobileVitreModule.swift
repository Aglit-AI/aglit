import Foundation
import React
import WebKit
#if AGLIT_VITRE_EMBEDDED
import AglitVitre
#endif

private func mobileWebsite(_ url: URL?, maximumLength: Int? = 2048) -> Bool {
  guard let url else { return false }
  return ["https", "http"].contains(url.scheme?.lowercased() ?? "") && url.host != nil && url.user == nil && url.password == nil && (maximumLength.map { url.absoluteString.count <= $0 } ?? true)
}

// Inline child documents are normal website content. Address-bar/MCP navigation
// admits HTTP/HTTPS, and workspace previews use their own stricter policy.
private func mobileSubframeDocument(_ url: URL?, isMainFrame: Bool?) -> Bool {
  guard isMainFrame == false, let url else { return false }
  switch url.scheme?.lowercased() {
  case "about": return url.absoluteString == "about:blank" || url.absoluteString == "about:srcdoc"
  case "data", "blob": return true
  default: return false
  }
}

// WebKit omits service workers without a managed browser entitlement.
// CRD's notification service assumes its event container exists and otherwise
// aborts the device-list dependency graph. This site-only fallback exposes
// unavailable registration explicitly; it never supplies a worker or grants
// notification permission. Other origins and native implementations stay intact.
private let mobileBrowserCompatibilityScript = #"""
;(() => {
  if (location.origin !== 'https://remotedesktop.google.com' || navigator.serviceWorker) return;
  // CRD instantiates its notification listener even when notifications and
  // workers are unavailable. Keep that optional listener from aborting startup.
  // This provides no worker, registration, offline cache or notification grant.
  const unavailable = () => new DOMException('Service workers are unavailable in this embedded browser.', 'NotSupportedError');
  const container = new EventTarget();
  Object.defineProperties(container, {
    controller: { value: null },
    ready: { get: () => Promise.reject(unavailable()) },
    register: { value: () => Promise.reject(unavailable()) },
    getRegistration: { value: () => Promise.resolve(undefined) },
    getRegistrations: { value: () => Promise.resolve([]) },
    startMessages: { value: () => {} },
    oncontrollerchange: { value: null, writable: true },
    onmessage: { value: null, writable: true },
    onmessageerror: { value: null, writable: true }
  });
  Object.defineProperty(navigator, 'serviceWorker', { value: container });
})();
"""#

// Page observations are untrusted, just like the DOM snapshot. Never persist
// headers, raw bodies, query strings, fragments, console text or credential values.
// CRD directory replies are read transiently only for bounded, anonymous counts.
private let mobileBrowserNetworkScript = #"""
(() => {
  if (Object.prototype.hasOwnProperty.call(window, '__aglitNetworkSnapshot')) return;
  const entries = [], rpc = [], errors = [], limit = 80, maxBody = 1048576;
  const crd = location.origin === 'https://remotedesktop.google.com';
  const rpcIDs = ['PTh6kb', 'jh3iPd'];
  const rpcClasses = ['ok', 'cancelled', 'unknown', 'invalid-argument', 'deadline-exceeded', 'not-found', 'already-exists', 'permission-denied', 'resource-exhausted', 'failed-precondition', 'aborted', 'out-of-range', 'unimplemented', 'internal', 'unavailable', 'data-loss', 'unauthenticated'];
  const origin = value => {
    try { const u = new URL(value, location.href); return ['https:', 'http:'].includes(u.protocol) ? u.origin : null; }
    catch { return null; }
  };
  const clock = () => performance.now();
  const bounded = (list, value, cap) => { list.push(value); if (list.length > cap) list.shift(); };
  const record = (kind, destination, status, started, outcome) => {
    bounded(entries, {kind, origin: origin(destination), status: Number.isInteger(status) && status >= 0 && status <= 599 ? status : null,
      duration_ms: Math.max(0, Math.round(clock() - started)), outcome}, limit);
  };
  const endpoint = value => {
    if (!crd) return null;
    try {
      const u = new URL(value, location.href);
      if (u.origin !== location.origin || u.pathname !== '/_/RemotingUi/data/batchexecute') return null;
      const ids = rpcIDs.filter(id => (u.searchParams.get('rpcids') || '').split(',').includes(id));
      return ids.length ? ids : null;
    } catch { return null; }
  };
  let signalTimer = null;
  const signal = () => {
    if (!crd || signalTimer !== null || !window.webkit?.messageHandlers?.aglitCRDProbe) return;
    signalTimer = setTimeout(() => {
      signalTimer = null;
      try { window.webkit.messageHandlers.aglitCRDProbe.postMessage(null); } catch {}
    }, 1100);
  };
  const rpcRecord = (id, transport, status, outcome, extra = {}) => {
    bounded(rpc, {rpc: id, transport, http_status: status, outcome, ...extra}, 20); signal();
  };
  const skipped = (ids, transport, status, outcome) => ids.forEach(id => rpcRecord(id, transport, status, outcome));
  // Current public generated messages: GetHostList field1 repeated HostInfo;
  // GetHost field1 single HostInfo. Neither message has a leading sentinel.
  const hostSummary = (payload, id) => {
    if (!Array.isArray(payload) || payload.length > 8 || payload.slice(1).some(v => v != null)) return null;
    const first = payload[0];
    const hosts = first == null ? [] : id === 'PTh6kb' ? first : [first];
    if (!Array.isArray(hosts) || hosts.length > 5000) return null;
    const result = {host_count: hosts.length, name_present_count: 0, status_histogram: {unset: 0, offline: 0, online: 0, other: 0},
      timestamps_present_count: 0, timestamps_equal_count: 0, version_present_count: 0};
    const timestamp = value => {
      if (value == null) return '0';
      if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
      return typeof value === 'string' && /^\d{1,20}$/.test(value) ? value.replace(/^0+(?=\d)/, '') : null;
    };
    for (const host of hosts) {
      if (!Array.isArray(host) || host.length < 3 || host.length > 64 ||
          typeof host[0] !== 'string' || !host[0] || typeof host[1] !== 'string' || !host[1] ||
          host[2] != null && typeof host[2] !== 'string' || host[11] != null && typeof host[11] !== 'string') return null;
      const created = timestamp(host[3]), seen = timestamp(host[8]), status = host[6] == null ? 1 : host[6];
      if (created === null || seen === null || !Number.isInteger(status) || status < 0 || status > 2147483647) return null;
      if (host[2]) result.name_present_count++;
      result.status_histogram[status === 0 ? 'unset' : status === 1 ? 'offline' : status === 2 ? 'online' : 'other']++;
      if (host[3] != null && host[8] != null) result.timestamps_present_count++;
      if (created === seen) result.timestamps_equal_count++;
      if (host[11]) result.version_present_count++;
    }
    return result;
  };
  const inspectBody = (text, ids, transport, status) => {
    if (text.length > maxBody || new TextEncoder().encode(text).byteLength > maxBody) { skipped(ids, transport, status, 'body-limit'); return; }
    const source = text.replace(/^\)\]\}'[^\n]*(?:\n|$)/, '').trim();
    let chunks;
    try { chunks = [JSON.parse(source)]; }
    catch {
      // Batchexecute uses XSSI + decimal byte-length lines + one JSON chunk per line.
      const lines = source.split('\n').filter(line => line.trim() && !/^\d+$/.test(line.trim()));
      if (lines.length > 128) { skipped(ids, transport, status, 'unknown-envelope'); return; }
      try { chunks = lines.map(line => JSON.parse(line)); }
      catch { skipped(ids, transport, status, 'unknown-envelope'); return; }
    }
    const found = new Set();
    const visit = (row, depth) => {
      if (!Array.isArray(row) || depth > 4) return;
      if (row[0] === 'wrb.fr' && ids.includes(row[1])) {
        const id = row[1]; found.add(id);
        if (row[2] == null) {
          const code = Array.isArray(row[5]) ? row[5][0] : null;
          if (Number.isInteger(code) && code > 0 && code <= 16) rpcRecord(id, transport, status, 'rpc-error', {rpc_error_code: code, rpc_error_class: rpcClasses[code]});
          else rpcRecord(id, transport, status, 'missing-payload');
        } else if (typeof row[2] === 'string') {
          try {
            const summary = hostSummary(JSON.parse(row[2]), id);
            rpcRecord(id, transport, status, summary ? 'host-summary' : 'unknown-host-shape', summary || {});
          } catch { rpcRecord(id, transport, status, 'unknown-host-shape'); }
        } else rpcRecord(id, transport, status, 'unknown-host-shape');
        return;
      }
      for (const item of row) if (Array.isArray(item)) visit(item, depth + 1);
    };
    chunks.forEach(chunk => visit(chunk, 0));
    skipped(ids.filter(id => !found.has(id)), transport, status, 'target-rpc-missing');
  };
  let readers = 0;
  const inspectFetch = async (response, ids) => {
    if (readers >= 2) { skipped(ids, 'fetch', response.status, 'reader-limit'); return; }
    readers++;
    let reader, timer, timedOut = false;
    try {
      if (!response.body || !response.clone) { skipped(ids, 'fetch', response.status, 'body-unavailable'); return; }
      reader = response.clone().body.getReader();
      timer = setTimeout(() => { timedOut = true; skipped(ids, 'fetch', response.status, 'body-timeout'); void reader.cancel().catch(() => {}); }, 5000);
      const decoder = new TextDecoder(), parts = []; let size = 0;
      while (true) {
        const {value, done} = await reader.read();
        if (timedOut) return;
        if (done) break;
        size += value.byteLength;
        if (size > maxBody) { skipped(ids, 'fetch', response.status, 'body-limit'); void reader.cancel().catch(() => {}); return; }
        parts.push(decoder.decode(value, {stream: true}));
      }
      parts.push(decoder.decode()); inspectBody(parts.join(''), ids, 'fetch', response.status);
    } catch { if (!timedOut) skipped(ids, 'fetch', response.status, 'body-unavailable'); }
    finally { clearTimeout(timer); readers--; if (reader) try { reader.releaseLock(); } catch {} }
  };
  const requestUrl = input => { try { return typeof input === 'string' || input instanceof URL ? String(input) : input.url; } catch { return ''; } };
  const originalFetch = window.fetch;
  if (originalFetch) window.fetch = function(...args) {
    const started = clock(), url = requestUrl(args[0]);
    const promise = Reflect.apply(originalFetch, this, args);
    promise.then(response => {
      record('fetch', response.url || url, response.status, started, response.ok ? 'completed' : 'http-error');
      const ids = endpoint(url);
      if (ids) {
        if (endpoint(response.url || url)) void inspectFetch(response, ids);
        else skipped(ids, 'fetch', response.status, 'redirected');
      }
    }, () => {
      record('fetch', url, null, started, 'failed');
      const ids = endpoint(url); if (ids) skipped(ids, 'fetch', 0, 'transport-error');
    }).catch(() => {});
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
        try {
          record('xhr', this.responseURL || info.url, this.status, info.started,
            this.status === 0 ? 'failed' : this.status >= 400 ? 'http-error' : 'completed');
          const ids = endpoint(info.url);
          if (ids) {
            if (!endpoint(this.responseURL || info.url)) skipped(ids, 'xhr', this.status, 'redirected');
            else if (this.status === 0) skipped(ids, 'xhr', 0, 'transport-error');
            else if (!this.responseType || this.responseType === 'text') inspectBody(this.responseText, ids, 'xhr', this.status);
            else skipped(ids, 'xhr', this.status, 'body-unavailable');
          }
        } catch {}
      }, {once: true});
    }
    return Reflect.apply(send, this, args);
  };
  try {
    new PerformanceObserver(list => {
      for (const item of list.getEntries()) record('resource', item.name, item.responseStatus, clock() - item.duration, 'observed');
    }).observe({type: 'resource', buffered: true});
  } catch {}
  if (crd) {
    const classes = ['Error', 'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError', 'EvalError', 'URIError', 'AggregateError', 'DOMException', 'ModuleLoadFailure'];
    const errorRecord = (kind, value, filename, line) => {
      const item = {kind, error_class: 'unknown'};
      try { if (classes.includes(value && value.name)) item.error_class = value.name; } catch {}
      try { const u = new URL(filename); if (origin(u.href) && u.pathname.length <= 512) { item.source_origin = u.origin; item.source_path = u.pathname; } } catch {}
      if (Number.isInteger(line) && line > 0) item.line = Math.min(line, 10000000);
      bounded(errors, item, 20); signal();
    };
    addEventListener('error', event => errorRecord('error', event.error, event.filename, event.lineno));
    addEventListener('unhandledrejection', event => errorRecord('unhandledrejection', event.reason));
  }
  if (crd) addEventListener('DOMContentLoaded', signal, {once: true});
  // Current public CRD row selectors, verified on the authenticated baseline.
  // Read text transiently for counts only; never return host names or IDs.
  const crdDOM = () => {
    const rows = Array.from(document.querySelectorAll('a[href*="/access/session/"]')).slice(0, 5000);
    return {row_count: rows.length,
      name_present_count: rows.filter(e => !!e.querySelector('[jsname="ihllYc"]')?.textContent.trim()).length,
      online_label_count: rows.filter(e => e.querySelector('[jsname="lvwUA"]')?.textContent.trim() === 'Online').length,
      offline_label_count: rows.filter(e => e.querySelector('[jsname="lvwUA"]')?.textContent.trim() === 'Offline').length};
  };
  Object.defineProperty(window, '__aglitNetworkSnapshot', {value: () => JSON.stringify({
    coverage: 'Untrusted top-frame fetch/XHR status and resource timing. On CRD only, bounded directory RPC aggregates and JS error categories. No saved headers, bodies, identities, keys, URL queries or messages.',
    entries, ...(crd ? {crd: {dom: crdDOM(), document: {ready_state: document.readyState, visibility_state: document.visibilityState, has_focus: document.hasFocus()}, rpc, errors}} : {})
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
    components.scheme = "aglit-workspace"; components.host = UUID().uuidString.lowercased() + ".preview.aglit.invalid"; components.path = "/" + entry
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
private enum MobileBrowserProfiles {
  static let key = "aglit.browser-profile-owners.v1"
  static func owner(_ profile: String) -> String? { UserDefaults.standard.dictionary(forKey: key)?[profile] as? String }
  static func bind(_ profile: String, _ computer: String) -> Bool {
    guard UUID(uuidString: profile) != nil, computer.range(of: "^mobile-[a-f0-9-]{36}$", options: .regularExpression) != nil else { return false }
    if let existing = owner(profile) { return existing == computer }
    var owners = UserDefaults.standard.dictionary(forKey: key) ?? [:]
    owners[profile] = computer; UserDefaults.standard.set(owners, forKey: key); return true
  }
  static func remove(_ profile: String, _ computer: String) {
    guard owner(profile) == computer else { return }
    var owners = UserDefaults.standard.dictionary(forKey: key) ?? [:]
    owners.removeValue(forKey: profile); UserDefaults.standard.set(owners, forKey: key)
  }
}
private final class MobileVitreBrowserScope: UIView {
  private(set) var dataStore: WKWebsiteDataStore?
  private var boundProfile: UUID?
  private var invalidated = false
  var profileReady: Bool { boundProfile != nil && UUID(uuidString: profileId) == boundProfile && MobileBrowserProfiles.owner(profileId) == computerId }
  @objc var computerId: String = "" { didSet { bindOwner() } }
  private func bindOwner() {
    guard !invalidated, MobileBrowserProfiles.bind(profileId, computerId) else { return }
    seedCookies(); seedLinuxCookie(); setNeedsLayout()
  }
  @objc var profileId: String = "" {
    didSet {
      guard !invalidated, let identifier = UUID(uuidString: profileId), boundProfile == nil else { return }
      boundProfile = identifier
      _ = MobileBrowserProfiles.bind(profileId, computerId)
      if #available(iOS 17.0, *) { dataStore = WKWebsiteDataStore(forIdentifier: identifier) }
      else { dataStore = WKWebsiteDataStore.nonPersistent() }
      seedCookies()
      seedLinuxCookie()
      setNeedsLayout()
    }
  }
  @objc var linuxHandle: String = "" { didSet { seedLinuxCookie() } }
  private func seedLinuxCookie() {
    guard profileReady, let dataStore, let url = URL(string: "http://127.0.0.1"), let cookie = AglitLinuxPreviewCookieForHandle(linuxHandle),
          let name = cookie["name"] as? String, let value = cookie["value"] as? String else { return }
    for item in HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": "\(name)=\(value); Path=/; HttpOnly; SameSite=Strict"], for: url) {
      let group = cookieUpdates; group.enter(); dataStore.httpCookieStore.setCookie(item) { group.leave() }
    }
  }
  private var cookieUpdates = DispatchGroup()
  @objc var aglitOrigin: String = "" { didSet { seedCookies() } }
  @objc var aglitCookies: String = "{}" {
    didSet { seedCookies() }
  }
  private func seedCookies() {
      guard profileReady, let dataStore,
            ["https://console.aglit.ai", "https://console.aglit.app"].contains(aglitOrigin),
            let host = URL(string: aglitOrigin)?.host else { return }
      // Host-only cookies: never copy Safari storage or authenticate arbitrary sites.
      let values = (aglitCookies.data(using: .utf8).flatMap { try? JSONDecoder().decode([String: String].self, from: $0) }) ?? [:]
      let names = ["aglit_access_token", "aglit_session_id", "aglit_public_chat_session", "aglit_csrf_token"]
      let group = DispatchGroup(); cookieUpdates = group
      for name in names {
        let value = values[name] ?? ""
        guard let encoded = value.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")),
              let cookie = HTTPCookie(properties: [
                .domain: host, .path: "/", .name: name, .value: encoded,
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
  func invalidateProfile() { invalidated = true; dataStore = nil; boundProfile = nil }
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

private func mobileBrowserAccountOrigin(_ raw: String?) -> String? {
  guard let raw, let url = URL(string: raw), url.scheme == "https", url.user == nil, url.password == nil,
        url.port == nil || url.port == 443, let host = url.host,
        ["console.aglit.ai", "console.aglit.app"].contains(host) else { return nil }
  return "https://" + host
}
private final class MobileBrowserAccountReceiver: NSObject, WKScriptMessageHandler {
  var receive: ((WKScriptMessage) -> Void)?
  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) { receive?(message) }
}

@objc(MobileVitreView)
final class MobileVitreView: UIView, WKNavigationDelegate, WKUIDelegate {
  static weak var current: MobileVitreView?
  private static var deletedProfiles = Set<String>()
  private static var tabs: [String: WeakVitreTab] = [:]
  static func deleteProfiles(_ identifiers: Set<String>) {
    deletedProfiles.formUnion(identifiers)
    for item in Array(tabs.values) {
      guard let view = item.view, let profile = view.boundScope?.profileId, identifiers.contains(profile) else { continue }
      view.web?.stopLoading()
      view.finishPreview(NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled))
      #if AGLIT_VITRE_EMBEDDED
      view.host?.close(); view.host = nil
      #endif
      view.web?.removeFromSuperview(); view.web = nil
      view.boundScope?.invalidateProfile(); view.boundScope = nil
      tabs.removeValue(forKey: view.tabId)
    }
  }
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
  @objc var accountBridge: String? { didSet { installAccountBridge() } }
  @objc var onAccountMessage: RCTBubblingEventBlock?
  private let accountViewId = UUID().uuidString.lowercased()
  private var installedAccountBridge = ""
  private var accountScopeId = ""
  private var accountOrigin = ""
  private var accountDocument = ""
  private var accountPageGeneration = 0
  private var accountScript: WKUserScript?
  private lazy var accountReceiver: MobileBrowserAccountReceiver = {
    let receiver = MobileBrowserAccountReceiver()
    receiver.receive = { [weak self] message in MainActor.assumeIsolated { self?.receiveAccountMessage(message) } }
    return receiver
  }()
  private func removeAccountBridge() {
    guard let web else { return }
    let controller = web.configuration.userContentController
    controller.removeScriptMessageHandler(forName: "aglitNativeAccount")
    if let old = accountScript {
      let retained = controller.userScripts.filter { $0 !== old }
      controller.removeAllUserScripts()
      for script in retained { controller.addUserScript(script) }
    }
    accountScript = nil; accountScopeId = ""; accountOrigin = ""; accountDocument = ""
    installedAccountBridge = ""; accountPageGeneration += 1
  }
  private func installAccountBridge() {
    guard let web, let owner = enclosingScope(), owner === boundScope, owner.profileReady else { return }
    let raw = accountBridge ?? ""
    if raw == installedAccountBridge { return }
    removeAccountBridge()
    guard !raw.isEmpty, raw.utf8.count <= 400000, let data = raw.data(using: .utf8),
          let config = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          Set(config.keys) == Set(["origin", "scope_id", "script"]),
          let configuredOrigin = config["origin"] as? String,
          let origin = mobileBrowserAccountOrigin(configuredOrigin),
          origin == mobileBrowserAccountOrigin(owner.aglitOrigin),
          let scopeId = config["scope_id"] as? String,
          scopeId.range(of: "^[A-Za-z0-9-]{1,128}$", options: .regularExpression) != nil,
          let script = config["script"] as? String, script.utf8.count <= 300000 else { return }
    accountScopeId = scopeId; accountOrigin = origin
    let guarded = "if(window.top===window&&location.origin===" + jsonString(origin) + "){" + script + "}"
    let userScript = WKUserScript(source: guarded, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    accountScript = userScript
    web.configuration.userContentController.add(accountReceiver, name: "aglitNativeAccount")
    web.configuration.userContentController.addUserScript(userScript)
    installedAccountBridge = raw
    if mobileBrowserAccountOrigin(web.url?.absoluteString) == origin { web.evaluateJavaScript(guarded, completionHandler: nil) }
  }
  private func jsonString(_ value: String) -> String {
    let data = try! JSONSerialization.data(withJSONObject: [value])
    let array = String(data: data, encoding: .utf8)!
    return String(array.dropFirst().dropLast())
  }
  private func receiveAccountMessage(_ message: WKScriptMessage) {
    guard let web, message.webView === web, message.frameInfo.isMainFrame,
          let owner = enclosingScope(), owner === boundScope, owner.profileReady,
          !accountOrigin.isEmpty, mobileBrowserAccountOrigin(owner.aglitOrigin) == accountOrigin,
          mobileBrowserAccountOrigin(web.url?.absoluteString) == accountOrigin,
          message.frameInfo.securityOrigin.protocol == "https",
          mobileBrowserAccountOrigin("https://" + message.frameInfo.securityOrigin.host +
            (message.frameInfo.securityOrigin.port == 0 || message.frameInfo.securityOrigin.port == 443 ? "" : ":" + String(message.frameInfo.securityOrigin.port))) == accountOrigin,
          let raw = message.body as? String, raw.utf8.count <= 13 * 1024 * 1024,
          let data = raw.data(using: .utf8),
          let envelope = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          (envelope["version"] as? NSNumber)?.intValue == 1,
          envelope["scope_id"] as? String == accountScopeId,
          let document = envelope["document_id"] as? String,
          document.range(of: "^[a-f0-9]{32}$", options: .regularExpression) != nil else { return }
    let hello = (envelope["message"] as? [String: Any])?["type"] as? String == "browserAccountHello"
    if accountDocument.isEmpty && hello { accountDocument = document }
    guard accountDocument == document else { return }
    onAccountMessage?(["tab_id": tabId, "view_id": accountViewId, "page_generation": accountPageGeneration,
      "origin": accountOrigin, "url": web.url?.absoluteString ?? "", "data": raw])
  }
  func replyAccount(_ scopeId: String, viewId: String, generation: Double, document: String, script: String, completion: @escaping (Error?) -> Void) {
    guard let web, Self.tab(tabId) === self, let owner = enclosingScope(), owner === boundScope, owner.profileReady,
          accountScopeId == scopeId, accountViewId == viewId, Double(accountPageGeneration) == generation,
          accountDocument == document, !document.isEmpty,
          mobileBrowserAccountOrigin(web.url?.absoluteString) == accountOrigin,
          mobileBrowserAccountOrigin(owner.aglitOrigin) == accountOrigin, script.utf8.count <= 13 * 1024 * 1024 else {
      completion(NSError(domain: "AglitBrowser", code: 403, userInfo: [NSLocalizedDescriptionKey: "Native browser document changed"])); return
    }
    let guarded = "if(location.origin===" + jsonString(accountOrigin) +
      "&&window.__AGLIT_BROWSER_NATIVE_DOCUMENT__===" + jsonString(document) + "){" + script + "}"
    web.evaluateJavaScript(guarded) { _, error in completion(error) }
  }
  private var web: WKWebView?
  private var observations: [NSKeyValueObservation] = []
  private var executionObservers: [NSObjectProtocol] = []
  private var boundExecutions = Set<String>()
  private var priorInactivePolicy: Int?
  private struct BrowserCallLease { let execution: String? }
  private var callLeases: [String: BrowserCallLease] = [:]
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

  private func admittedWebsite(_ url: URL?, pageNavigation: Bool = false) -> Bool {
    // Google embeds signed widget URLs longer than the address/tool input limit.
    // Page-created HTTP/HTTPS navigation retains the same origin-shape restrictions.
    mobileWebsite(url, maximumLength: pageNavigation ? nil : 2048) || (boundScope?.admitsLoopback(url) ?? false)
  }
  override init(frame: CGRect) {
    website = WorkspaceWebsite()
    super.init(frame: frame)
    for name in [MobileComputerExecutionModule.stateChangedNotification, UIApplication.willResignActiveNotification, UIApplication.didEnterBackgroundNotification, UIApplication.didBecomeActiveNotification] {
      executionObservers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.prepareBrowser(); self?.executionStateChanged() }
      })
    }
  }
  private func authorizedCall(_ id: String) -> Bool {
    guard Self.tab(tabId) === self, let binding = callLeases[id] else { return false }
    if let execution = binding.execution { return MobileComputerExecutionModule.current?.allowsBrowserWork(execution) == true }
    return UIApplication.shared.applicationState == .active
  }
  private func executionStateChanged() {
    #if AGLIT_VITRE_EMBEDDED
    for id in Array(callLeases.keys) where !authorizedCall(id) { cancel(id) }
    #endif
    boundExecutions = Set(boundExecutions.filter { MobileComputerExecutionModule.current?.hasExecution($0) == true })
    guard let web, #available(iOS 17.0, *) else { return }
    let continued = boundExecutions.contains { MobileComputerExecutionModule.current?.hasContinuedGrant($0) == true }
    if continued {
      if priorInactivePolicy == nil {
        priorInactivePolicy = web.configuration.preferences.inactiveSchedulingPolicy.rawValue
        #if DEBUG
        NSLog("[MobileComputerExecution] browser-policy continued prior=%ld", priorInactivePolicy!)
        #endif
      }
      web.configuration.preferences.inactiveSchedulingPolicy = .none
    } else if let prior = priorInactivePolicy, let policy = WKPreferences.InactiveSchedulingPolicy(rawValue: prior) {
      web.configuration.preferences.inactiveSchedulingPolicy = policy
      #if DEBUG
      NSLog("[MobileComputerExecution] browser-policy restored=%ld", prior)
      #endif
      priorInactivePolicy = nil
    }
  }
  fileprivate func prepareBrowser() {
    if let profile = enclosingScope()?.profileId, Self.deletedProfiles.contains(profile) { return }
    guard let scope = enclosingScope(), scope.profileReady, let dataStore = scope.dataStore else { return }
    // A live tab cannot be reparented to a different computer's cookie scope.
    if web != nil {
      if boundScope !== scope {
        if Self.tabs[tabId]?.view === self { Self.tabs.removeValue(forKey: tabId) }
        changed("Browser tab scope changed")
      }
      installAccountBridge(); return
    }
    guard UIApplication.shared.applicationState == .active else { return }
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = dataStore
    configuration.limitsNavigationsToAppBoundDomains = !(Bundle.main.object(forInfoDictionaryKey: "WKAppBoundDomains") as? [String] ?? []).isEmpty
    configuration.allowsInlineMediaPlayback = true
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
    configuration.userContentController.addUserScript(WKUserScript(source: mobileBrowserCompatibilityScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    configuration.userContentController.addUserScript(WKUserScript(source: mobileBrowserNetworkScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    if let telemetry = CRDDevTelemetry(snapshot: { [weak self] reply in
      guard let self else { reply(nil); return }
      self.networkDiagnostics({ value in reply(value as? [String: Any]) }, reject: { _, _, _ in reply(nil) })
    }) {
      configuration.userContentController.add(telemetry, name: CRDDevTelemetry.handlerName)
    }
    configuration.setURLSchemeHandler(website, forURLScheme: "aglit-workspace")
    let web = WKWebView(frame: bounds, configuration: configuration)
    #if DEBUG
    if #available(iOS 16.4, *) { web.isInspectable = true }
    #endif
    self.web = web; boundScope = scope
    web.uiDelegate = self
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
    installAccountBridge()
    registerTab()
    executionStateChanged()
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) unavailable") }
  override func didMoveToSuperview() { super.didMoveToSuperview(); prepareBrowser() }
  override func didMoveToWindow() { super.didMoveToWindow(); prepareBrowser() }
  override func layoutSubviews() { super.layoutSubviews(); prepareBrowser(); web?.frame = bounds }
  deinit {
    for observer in executionObservers { NotificationCenter.default.removeObserver(observer) }
    if #available(iOS 17.0, *), let prior = priorInactivePolicy, let policy = WKPreferences.InactiveSchedulingPolicy(rawValue: prior) {
      web?.configuration.preferences.inactiveSchedulingPolicy = policy
    }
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
    // The explicit app button on our own HTTPS pages can return to native chat.
    // No script-triggered app launch, third-party frame, auth token or instruction payload.
    let origin = action.sourceFrame.securityOrigin
    if action.navigationType == .linkActivated, origin.protocol == "https",
       ["console.aglit.ai", "console.aglit.app"].contains(origin.host),
       let url = action.request.url, url.scheme == "aglit-ai", url.user == nil, url.password == nil,
       url.port == nil, url.absoluteString.count <= 2048,
       ["invitations", "devices", "session", "remote", "chat", "text", "voice", "dashboard", "home", "account"].contains(url.host ?? ""),
       let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
       (components.queryItems ?? []).allSatisfy({ ["employeeId", "deviceId", "mode", "taskId", "audit"].contains($0.name) }) {
      decisionHandler(.cancel)
      var destination = components
      if Bundle.main.bundleIdentifier?.hasSuffix(".dev") == true { destination.scheme = "aglit-ai-dev" }
      if let target = destination.url { UIApplication.shared.open(target, options: [:]) }
      return
    }
    guard admittedWebsite(action.request.url, pageNavigation: true) || mobileSubframeDocument(action.request.url, isMainFrame: action.targetFrame?.isMainFrame) else { decisionHandler(.cancel); return }
    if let delegate = vitreDelegate, delegate.responds(to: NSSelectorFromString("webView:decidePolicyForNavigationAction:decisionHandler:")) {
      delegate.webView?(webView, decidePolicyFor: action, decisionHandler: decisionHandler)
    } else { decisionHandler(.allow) }
  }
  // WebKit does not open target=_blank links without a UI delegate. Keep
  // user-opened HTTP/HTTPS destinations in this controlled browser and its profile.
  // Workspace previews retain their strict no-external-navigation policy.
  func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
               for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    guard !localWebsite, action.targetFrame == nil, admittedWebsite(action.request.url, pageNavigation: true) else { return nil }
    webView.load(action.request)
    return nil
  }
  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    accountPageGeneration += 1; accountDocument = ""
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
    guard let web, Self.tab(tabId) === self, let url = URL(string: address), admittedWebsite(url, pageNavigation: true) else {
      throw NSError(domain: "MobileVitre", code: 1, userInfo: [NSLocalizedDescriptionKey: "Enter an HTTP or HTTPS website address"])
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
  func bindExecution(_ id: String) -> Bool {
    guard MobileComputerExecutionModule.current?.allowsBrowserWork(id) == true else { return false }
    boundExecutions.insert(id); executionStateChanged(); return true
  }
  func back() {
    guard let web, Self.tab(tabId) === self, let item = web.backForwardList.backItem else { return }
    if item.url.scheme == "aglit-workspace" && !website.admits(item.url) { return }
    localWebsite = item.url.scheme == "aglit-workspace"
    web.goBack()
  }
  func exchange(_ id: String, message: String, lease: String? = nil, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    #if AGLIT_VITRE_EMBEDDED
    guard !id.isEmpty, id.count <= 256, callLeases[id] == nil else { reject("vitre_call", "Browser call identifier is unavailable", nil); return }
    if let lease {
      guard MobileComputerExecutionModule.current?.allowsBrowserWork(lease) == true else { reject("vitre_execution", "Computer work lease ended or app is inactive", nil); return }
      boundExecutions.insert(lease)
    } else if UIApplication.shared.applicationState != .active { reject("vitre_execution", "Return to Aglit to use the browser", nil); return }
    guard let host else { reject("unavailable", "Vitre is unavailable", nil); return }
    var remoteNavigation = false
    // Only the trusted native MCP caller can leave a project for a remote website.
    if let data = message.data(using: .utf8), let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      request["method"] as? String == "tools/call", let params = request["params"] as? [String: Any], params["name"] as? String == "navigate",
      let args = params["arguments"] as? [String: Any], let url = args["url"] as? String, admittedWebsite(URL(string: url)) { localWebsite = false; remoteNavigation = true }
    callLeases[id] = BrowserCallLease(execution: lease)
    #if DEBUG
    NSLog("[MobileComputerExecution] browser-call admitted lease=%d app=%ld", lease == nil ? 0 : 1, UIApplication.shared.applicationState.rawValue)
    #endif
    executionStateChanged()
    var finished = false
    let call = host.exchange(message: message, clientCallId: id, authorized: { [weak self] in
      KotlinBoolean(bool: self?.authorizedCall(id) == true)
    }, completion: { [weak self] result, error in
      finished = true
      #if DEBUG
      NSLog("[MobileComputerExecution] browser-call settled error=%d app=%ld", error == nil ? 0 : 1, UIApplication.shared.applicationState.rawValue)
      #endif
      self?.calls.removeValue(forKey: id)
      self?.callLeases.removeValue(forKey: id)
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
      var result: [String: Any] = ["coverage": "Untrusted top-frame fetch/XHR status and resource timing; CRD-only directory RPC aggregates and JS error categories. No saved headers, raw bodies, identities, keys, URL queries, messages or WebSocket data.", "entries": sanitized]
      if document?.scheme == "https", document?.host == "remotedesktop.google.com", document?.port == nil || document?.port == 443,
         let crd = snapshot["crd"] as? [String: Any] {
        // Page-owned observations are not trusted: copy only fixed categories and bounded counts.
        func integer(_ value: Any?, maximum: Int) -> Int? {
          guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
                number.doubleValue.isFinite, number.doubleValue >= 0, number.doubleValue <= Double(maximum),
                number.doubleValue.rounded() == number.doubleValue else { return nil }
          return number.intValue
        }
        let outcomes = ["host-summary", "rpc-error", "missing-payload", "unknown-host-shape", "target-rpc-missing", "unknown-envelope", "body-limit", "body-unavailable", "body-timeout", "reader-limit", "redirected", "transport-error"]
        let rpcs = (crd["rpc"] as? [[String: Any]] ?? []).prefix(20).compactMap { item -> [String: Any]? in
          guard let rpc = item["rpc"] as? String, ["PTh6kb", "jh3iPd"].contains(rpc),
                let transport = item["transport"] as? String, ["fetch", "xhr"].contains(transport),
                let outcome = item["outcome"] as? String, outcomes.contains(outcome),
                let status = integer(item["http_status"], maximum: 599) else { return nil }
          var entry: [String: Any] = ["rpc": rpc, "transport": transport, "http_status": status, "outcome": outcome]
          if outcome == "rpc-error" {
            guard let code = integer(item["rpc_error_code"], maximum: 16), code > 0 else { return nil }
            entry["rpc_error_code"] = code
            entry["rpc_error_class"] = ["ok", "cancelled", "unknown", "invalid-argument", "deadline-exceeded", "not-found", "already-exists", "permission-denied", "resource-exhausted", "failed-precondition", "aborted", "out-of-range", "unimplemented", "internal", "unavailable", "data-loss", "unauthenticated"][code]
          }
          if outcome == "host-summary" {
            guard let count = integer(item["host_count"], maximum: 5000),
                  let histogram = item["status_histogram"] as? [String: Any],
                  Set(histogram.keys) == Set(["unset", "offline", "online", "other"]) else { return nil }
            var total = 0, statuses: [String: Int] = [:]
            for key in ["unset", "offline", "online", "other"] {
              guard let value = integer(histogram[key], maximum: count) else { return nil }
              statuses[key] = value; total += value
            }
            guard total == count else { return nil }
            entry["host_count"] = count; entry["status_histogram"] = statuses
            for key in ["name_present_count", "timestamps_present_count", "timestamps_equal_count", "version_present_count"] {
              guard let value = integer(item[key], maximum: count) else { return nil }
              entry[key] = value
            }
          }
          return entry
        }
        let classes = ["unknown", "Error", "TypeError", "ReferenceError", "SyntaxError", "RangeError", "EvalError", "URIError", "AggregateError", "DOMException", "ModuleLoadFailure"]
        let errors = (crd["errors"] as? [[String: Any]] ?? []).prefix(20).compactMap { item -> [String: Any]? in
          guard let kind = item["kind"] as? String, ["error", "unhandledrejection"].contains(kind),
                let category = item["error_class"] as? String, classes.contains(category) else { return nil }
          var entry: [String: Any] = ["kind": kind, "error_class": category]
          if let raw = item["source_origin"] as? String, raw.utf8.count <= 2048, let url = URL(string: raw),
             let scheme = url.scheme, ["https", "http"].contains(scheme), let host = url.host {
            var origin = URLComponents(); origin.scheme = scheme; origin.host = host; origin.port = url.port
            entry["source_origin"] = origin.string
          }
          if let path = item["source_path"] as? String, path.hasPrefix("/"), path.utf8.count <= 512,
             !path.contains("?"), !path.contains("#"), !path.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }) {
            entry["source_path"] = path
          }
          if let line = integer(item["line"], maximum: 10000000), line > 0 { entry["line"] = line }
          return entry
        }
        var diagnostic: [String: Any] = ["rpc": rpcs, "errors": errors]
        if let dom = crd["dom"] as? [String: Any], let sanitizedDOM = CRDDevTelemetry.domAggregate(dom) {
          diagnostic["dom"] = sanitizedDOM
        }
        if let raw = crd["document"] as? [String: Any] {
          var state: [String: Any] = [:]
          if let ready = raw["ready_state"] as? String, ["loading", "interactive", "complete"].contains(ready) { state["ready_state"] = ready }
          if let visibility = raw["visibility_state"] as? String, ["visible", "hidden"].contains(visibility) { state["visibility_state"] = visibility }
          if let focus = raw["has_focus"] as? NSNumber, CFGetTypeID(focus) == CFBooleanGetTypeID() { state["has_focus"] = focus.boolValue }
          diagnostic["document"] = state
        }
        result["crd"] = diagnostic
      }
      finished = true
      resolve(result)
    }
  }
  func cancel(_ id: String) {
    #if AGLIT_VITRE_EMBEDDED
    callLeases.removeValue(forKey: id)
    if let call = calls.removeValue(forKey: id) {
      #if DEBUG
      NSLog("[MobileComputerExecution] browser-call cancelled app=%ld", UIApplication.shared.applicationState.rawValue)
      #endif
      host?.cancel(id: call)
    }
    #endif
  }
  func approve(_ id: Int64, allow: Bool) {
    #if AGLIT_VITRE_EMBEDDED
    guard let host, let origin = host.approvalCall(id: id)?.int64Value,
          let client = calls.first(where: { $0.value == origin })?.key else {
      host?.answerApproval(id: id, allow: false); return
    }
    host.answerApproval(id: id, allow: allow && authorizedCall(client))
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
  static var initialBrowserURL: String?
  private static var initialSceneConnected = false
  private static var initialURLReaders: [UUID: RCTPromiseResolveBlock] = [:]
  static func didConnectInitialScene() {
    guard !initialSceneConnected else { return }
    initialSceneConnected = true
    let readers = initialURLReaders; initialURLReaders.removeAll()
    for reader in readers.values { reader(initialBrowserURL) }
  }
  @objc(getInitialBrowserURL:rejecter:)
  func getInitialBrowserURL(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      if Self.initialSceneConnected { resolve(Self.initialBrowserURL); return }
      let id = UUID(); Self.initialURLReaders[id] = resolve
      // Background notification launches need not create a scene.
      DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
        Self.initialURLReaders.removeValue(forKey: id)?(Self.initialBrowserURL)
      }
    }
  }
  @objc(networkDiagnosticsForTab:resolver:rejecter:)
  func networkDiagnosticsForTab(_ tabId: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      // This legacy diagnostic is not a lease-bound MCP call. Background
      // network inspection uses the authorized Vitre evaluate route instead.
      guard UIApplication.shared.applicationState == .active else { reject("vitre_execution", "Return to Aglit for this browser action", nil); return }
      guard let view = MobileVitreView.tab(tabId) else { reject("unavailable", "Browser tab is closed", nil); return }
      view.networkDiagnostics(resolve, reject: reject)
    }
  }
  @objc(deleteProfiles:identifiers:resolver:rejecter:)
  func deleteProfiles(_ computer: String, identifiers: [String], resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard computer.range(of: "^mobile-[a-f0-9-]{36}$", options: .regularExpression) != nil, identifiers.count <= 64, identifiers.allSatisfy({ UUID(uuidString: $0) != nil && (MobileBrowserProfiles.owner($0) == nil || MobileBrowserProfiles.owner($0) == computer) }) else { reject("profile", "Owned browser profiles required", nil); return }
      MobileVitreView.deleteProfiles(Set(identifiers))
      if #available(iOS 17.0, *) {
        // Query identifiers without constructing a new store during deletion.
        WKWebsiteDataStore.fetchAllDataStoreIdentifiers { existing in
          guard identifiers.compactMap(UUID.init(uuidString:)).filter({ existing.contains($0) }).allSatisfy({ MobileBrowserProfiles.owner($0.uuidString.lowercased()) == computer || MobileBrowserProfiles.owner($0.uuidString) == computer }) else {
            reject("profile", "Open this employee's browser once to verify its saved profile before deleting it", nil); return
          }
          let group = DispatchGroup()
          var failure: Error?
          for id in identifiers.compactMap(UUID.init(uuidString:)) where existing.contains(id) {
            group.enter()
            WKWebsiteDataStore.remove(forIdentifier: id) { error in
              if let error { failure = error }
              else {
                MobileBrowserProfiles.remove(id.uuidString.lowercased(), computer)
                MobileBrowserProfiles.remove(id.uuidString, computer)
              }
              group.leave()
            }
          }
          group.notify(queue: .main) {
            if let failure { reject("profile", "Browser data could not be removed; retry deletion", failure) }
            else { resolve(nil) }
          }
        }
      } else { resolve(nil) } // Older builds use nonpersistent stores, released above.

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
    let appBound = !(Bundle.main.object(forInfoDictionaryKey: "WKAppBoundDomains") as? [String] ?? []).isEmpty
    #if AGLIT_VITRE_EMBEDDED
    return ["available": true, "renderAvailable": true, "mcpAvailable": true, "persistentProfiles": persistent, "appBoundDomains": appBound, "accountSessionBridgeAvailable": true]
    #else
    return ["available": false, "renderAvailable": true, "mcpAvailable": false, "persistentProfiles": persistent, "appBoundDomains": appBound, "accountSessionBridgeAvailable": true]
    #endif
  }
  @objc(replyAccountForTab:scopeId:viewId:generation:document:script:resolver:rejecter:)
  func replyAccountForTab(_ tabId: String, scopeId: String, viewId: String, generation: NSNumber, document: String, script: String,
      resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let view = MobileVitreView.tab(tabId) else { reject("unavailable", "Browser tab is closed", nil); return }
      view.replyAccount(scopeId, viewId: viewId, generation: generation.doubleValue, document: document, script: script) { error in
        if let error { reject("browser_account", "Native browser document changed", error) } else { resolve(nil) }
      }
    }
  }
  @objc(navigateForTab:address:resolver:rejecter:)
  func navigateForTab(_ tabId: String, address: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard UIApplication.shared.applicationState == .active else { reject("vitre_execution", "Return to Aglit for this browser action", nil); return }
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
      guard UIApplication.shared.applicationState == .active else { reject("vitre_execution", "Return to Aglit for this browser action", nil); return }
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
  @objc(exchangeForTabWithLease:identifier:message:lease:resolver:rejecter:)
  func exchangeForTabWithLease(_ tabId: String, identifier: String, message: String, lease: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let view = MobileVitreView.tab(tabId) else { reject("unavailable", "Browser tab is closed", nil); return }
      view.afterAccountCookies { [weak view] in
        guard let view, MobileVitreView.tab(tabId) === view else { reject("unavailable", "Browser tab is closed", nil); return }
        view.exchange(identifier, message: message, lease: lease, resolve: resolve, reject: reject)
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
      guard UIApplication.shared.applicationState == .active else { reject("vitre_execution", "Return to Aglit for this browser action", nil); return }
      guard let view = MobileVitreView.tab(tabId) else { reject("unavailable", "Browser tab is closed", nil); return }
      view.back(); resolve(nil)
    }
  }
  @objc(backForTabWithLease:lease:resolver:rejecter:)
  func backForTabWithLease(_ tabId: String, lease: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard MobileComputerExecutionModule.current?.allowsBrowserWork(lease) == true else { reject("vitre_execution", "Computer work lease ended or app is inactive", nil); return }
      guard let view = MobileVitreView.tab(tabId), view.bindExecution(lease) else { reject("unavailable", "Browser tab or execution is unavailable", nil); return }
      view.back(); resolve(nil)
    }
  }
  @objc(loopbackForTab:address:resolver:rejecter:)
  func loopbackForTab(_ tabId: String, address: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard UIApplication.shared.applicationState == .active else { reject("vitre_execution", "Return to Aglit for this browser action", nil); return }
      guard let view = MobileVitreView.tab(tabId) else { reject("unavailable", "Browser tab is closed", nil); return }
      do { try view.navigateLoopback(address) { error in
        if let error { reject("loopback", error.localizedDescription, error) } else { resolve(nil) }
      } } catch { reject("loopback", error.localizedDescription, error) }
    }
  }
  @objc(previewForTab:message:resolver:rejecter:) func previewForTab(_ tabId: String, message: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard UIApplication.shared.applicationState == .active else { reject("vitre_execution", "Return to Aglit for this browser action", nil); return }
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
  @objc(approve:allow:) func approve(_ id: NSNumber, allow: Bool) { DispatchQueue.main.async { MobileVitreView.current?.approve(id.int64Value, allow: allow && UIApplication.shared.applicationState == .active) } }
  @objc(back:rejecter:) func back(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard UIApplication.shared.applicationState == .active else { reject("vitre_execution", "Return to Aglit for this browser action", nil); return }
      MobileVitreView.current?.back(); resolve(nil)
    }
  }
  @objc(preview:resolver:rejecter:) func preview(_ message: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard UIApplication.shared.applicationState == .active else { reject("vitre_execution", "Return to Aglit for this browser action", nil); return }
      guard let view = MobileVitreView.current else { reject("unavailable", "Open the browser first", nil); return }
      do {
        try view.preview(message) { error in
          if let error { reject("preview", error.localizedDescription, error) } else { resolve(nil) }
        }
      } catch { reject("preview", error.localizedDescription, error) }
    }
  }
}


// Temporary, signed-Info opt-in. The production bundle can never enable it.
final class CRDDevTelemetry: NSObject, WKScriptMessageHandler, URLSessionTaskDelegate {
  static let handlerName = "aglitCRDProbe"
  private let expires: TimeInterval
  private let snapshot: (@escaping ([String: Any]?) -> Void) -> Void
  private var remaining = 8
  private var last = -Double.infinity
  private var pending = false
  private func makeSession() -> URLSession {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.urlCredentialStorage = nil
    config.urlCache = nil
    config.timeoutIntervalForRequest = 5
    config.timeoutIntervalForResource = 8
    return URLSession(configuration: config, delegate: self, delegateQueue: nil)
  }

  static func enabled(bundleID: String?, info: [String: Any], now: TimeInterval) -> TimeInterval? {
    guard bundleID == "ai.aglit.mobile.dev",
          let value = info["AglitCRDProbeExpiresAt"] as? NSNumber,
          CFGetTypeID(value) != CFBooleanGetTypeID(), value.doubleValue.isFinite,
          value.doubleValue > now, value.doubleValue <= now + 48 * 3600 else { return nil }
    return value.doubleValue
  }

  init?(bundle: Bundle = .main, snapshot: @escaping (@escaping ([String: Any]?) -> Void) -> Void) {
    guard let expiry = Self.enabled(bundleID: bundle.bundleIdentifier, info: bundle.infoDictionary ?? [:], now: Date().timeIntervalSince1970) else { return nil }
    expires = expiry; self.snapshot = snapshot
    super.init()
  }

  // Script body is a trigger only. Origin comes from WebKit, never from JS.
  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    let origin = message.frameInfo.securityOrigin
    guard message.name == Self.handlerName, message.frameInfo.isMainFrame,
          origin.protocol == "https", origin.host == "remotedesktop.google.com",
          origin.port == 0 || origin.port == 443,
          message.body is NSNull, Date().timeIntervalSince1970 < expires,
          remaining > 0, !pending, ProcessInfo.processInfo.systemUptime - last >= 1 else { return }
    pending = true; last = ProcessInfo.processInfo.systemUptime; remaining -= 1
    snapshot { [weak self] result in
      guard let self else { return }
      self.pending = false
      guard Date().timeIntervalSince1970 < self.expires, let result, let request = Self.request(result) else { return }
      let session = self.makeSession()
      session.dataTask(with: request) { _, _, _ in session.finishTasksAndInvalidate() }.resume()
    }
  }

  static func request(_ result: [String: Any]) -> URLRequest? {
    guard let aggregate = Self.aggregate(result),
            let bytes = try? JSONSerialization.data(withJSONObject: aggregate, options: [.sortedKeys]),
            let text = String(data: bytes, encoding: .utf8), text.utf8.count <= 2200,
            let body = try? JSONSerialization.data(withJSONObject: ["kind": "probe", "file": "crd-native", "message": "crd-v1:" + text]) else { return nil }
      var request = URLRequest(url: URL(string: "https://console.aglit.app/__aglit_dev_startup_error")!)
      request.httpMethod = "POST"; request.httpBody = body
      request.httpShouldHandleCookies = false
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      // Fixed collector origin required by the existing dev gateway; never copy page headers.
      request.setValue("https://console.aglit.app", forHTTPHeaderField: "Origin")
    return request
  }

  static func domAggregate(_ dom: [String: Any]) -> [String: Int]? {
    var result: [String: Int] = [:]
    for key in ["row_count", "name_present_count", "online_label_count", "offline_label_count"] {
      guard let n = dom[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
            n.doubleValue.isFinite, n.doubleValue >= 0, n.doubleValue <= 5000,
            n.doubleValue.rounded() == n.doubleValue else { return nil }
      result[key] = n.intValue
    }
    guard let rows = result["row_count"], result["name_present_count"]! <= rows,
          result["online_label_count"]! + result["offline_label_count"]! <= rows else { return nil }
    return result
  }

  // Second projection of the existing native-sanitized result. No generic
  // network entries, script paths, origins, history, identities or auth fields.
  static func aggregate(_ result: [String: Any]) -> [String: Any]? {
    guard let crd = result["crd"] as? [String: Any] else { return nil }
    func count(_ value: Any?, max: Int = 5000) -> Int? {
      guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
            n.doubleValue.isFinite, n.doubleValue >= 0, n.doubleValue <= Double(max),
            n.doubleValue.rounded() == n.doubleValue else { return nil }
      return n.intValue
    }
    var output: [String: Any] = [:]
    if let dom = crd["dom"] as? [String: Any], let counts = Self.domAggregate(dom) { output["dom"] = counts }
    if let document = crd["document"] as? [String: Any] {
      var state: [String: Any] = [:]
      for (key, allowed) in [("ready_state", ["loading", "interactive", "complete"]), ("visibility_state", ["hidden", "visible"])] {
        if let value = document[key] as? String, allowed.contains(value) { state[key] = value }
      }
      if let value = document["has_focus"] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID() { state["has_focus"] = value.boolValue }
      output["document"] = state
    }
    let outcomes = ["host-summary", "rpc-error", "missing-payload", "unknown-host-shape", "target-rpc-missing", "unknown-envelope", "body-limit", "body-unavailable", "body-timeout", "reader-limit", "redirected", "transport-error"]
    output["rpc"] = (crd["rpc"] as? [[String: Any]] ?? []).suffix(3).compactMap { item -> [String: Any]? in
      guard let rpc = item["rpc"] as? String, ["PTh6kb", "jh3iPd"].contains(rpc),
            let outcome = item["outcome"] as? String, outcomes.contains(outcome),
            let status = count(item["http_status"], max: 599) else { return nil }
      var record: [String: Any] = ["rpc": rpc, "outcome": outcome, "http_status": status]
      if outcome == "rpc-error", let code = count(item["rpc_error_code"], max: 16), code > 0 { record["rpc_error_code"] = code }
      if outcome == "host-summary" {
        guard let hosts = count(item["host_count"]), let histogram = item["status_histogram"] as? [String: Any] else { return nil }
        var statuses: [String: Int] = [:]
        for key in ["unset", "offline", "online", "other"] {
          guard let value = count(histogram[key], max: hosts) else { return nil }; statuses[key] = value
        }
        guard statuses.values.reduce(0, +) == hosts else { return nil }
        record["host_count"] = hosts; record["status_histogram"] = statuses
        for key in ["name_present_count", "timestamps_present_count", "timestamps_equal_count", "version_present_count"] {
          guard let value = count(item[key], max: hosts) else { return nil }; record[key] = value
        }
      }
      return record
    }
    let classes = ["unknown", "Error", "TypeError", "ReferenceError", "SyntaxError", "RangeError", "EvalError", "URIError", "AggregateError", "DOMException", "ModuleLoadFailure"]
    output["errors"] = (crd["errors"] as? [[String: Any]] ?? []).suffix(5).compactMap { item -> String? in
      guard let category = item["error_class"] as? String, classes.contains(category) else { return nil }; return category
    }
    return output
  }

  // Never forward this unauthenticated diagnostic to a redirected destination.
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}
