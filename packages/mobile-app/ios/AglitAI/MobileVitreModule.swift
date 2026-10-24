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

@objc(MobileVitreView)
final class MobileVitreView: UIView, WKNavigationDelegate {
  static weak var current: MobileVitreView?
  let web: WKWebView
  private var vitreDelegate: WKNavigationDelegate?
  @objc var onChange: RCTBubblingEventBlock?
  #if AGLIT_VITRE_EMBEDDED
  private var host: AglitVitreHost?
  private var calls: [String: Int64] = [:]
  #endif

  override init(frame: CGRect) {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
    web = WKWebView(frame: .zero, configuration: configuration)
    super.init(frame: frame)
    addSubview(web)
    Self.current = self
    #if AGLIT_VITRE_EMBEDDED
    host = AglitVitreHost(webView: web, onApproval: { [weak self] message in
      guard let data = message.data(using: .utf8), var request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
      request["website"] = self?.web.url?.host ?? "this website"
      guard let payload = try? JSONSerialization.data(withJSONObject: request), let encoded = String(data: payload, encoding: .utf8) else { return }
      MobileVitreModule.current?.approval(encoded)
    })
    vitreDelegate = web.navigationDelegate
    #endif
    web.navigationDelegate = self
    web.load(URLRequest(url: URL(string: "https://example.com/")!))
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) unavailable") }
  override func layoutSubviews() { super.layoutSubviews(); web.frame = bounds }
  deinit {
    #if AGLIT_VITRE_EMBEDDED
    host?.close()
    #endif
  }
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard mobileWebsite(action.request.url) else { decisionHandler(.cancel); return }
    if let delegate = vitreDelegate, delegate.responds(to: NSSelectorFromString("webView:decidePolicyForNavigationAction:decisionHandler:")) {
      delegate.webView?(webView, decidePolicyFor: action, decisionHandler: decisionHandler)
    } else { decisionHandler(.allow) }
  }
  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    vitreDelegate?.webView?(webView, didStartProvisionalNavigation: navigation)
    changed()
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    vitreDelegate?.webView?(webView, didFinish: navigation)
    changed()
  }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    vitreDelegate?.webView?(webView, didFail: navigation, withError: error)
    changed(error.localizedDescription)
  }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    vitreDelegate?.webView?(webView, didFailProvisionalNavigation: navigation, withError: error)
    changed(error.localizedDescription)
  }
  private func changed(_ error: String = "") { onChange?(["url": web.url?.absoluteString ?? "", "title": web.title ?? "", "error": error]) }
  func exchange(_ id: String, message: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    #if AGLIT_VITRE_EMBEDDED
    guard let host else { reject("unavailable", "Vitre is unavailable", nil); return }
    var finished = false
    let call = host.exchange(message: message, completion: { [weak self] result, error in
      finished = true
      self?.calls.removeValue(forKey: id)
      if let error { reject("vitre", error, nil) } else { resolve(result ?? "") }
    })
    if !finished { calls[id] = call }
    #else
    reject("unavailable", "Build the Vitre framework to enable browser MCP", nil)
    #endif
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

@objc(MobileVitreViewManager)
final class MobileVitreViewManager: RCTViewManager {
  override static func requiresMainQueueSetup() -> Bool { true }
  override func view() -> UIView! { MobileVitreView(frame: .zero) }
}

@objc(MobileVitreModule)
final class MobileVitreModule: RCTEventEmitter {
  static weak var current: MobileVitreModule?
  private var listening = false
  override init() { super.init(); Self.current = self }
  override static func requiresMainQueueSetup() -> Bool { true }
  override func supportedEvents() -> [String]! { ["MobileVitreApproval"] }
  override func startObserving() { listening = true }
  override func stopObserving() { listening = false }
  override func constantsToExport() -> [AnyHashable: Any]! {
    #if AGLIT_VITRE_EMBEDDED
    return ["available": true]
    #else
    return ["available": false]
    #endif
  }
  func approval(_ message: String) { if listening { sendEvent(withName: "MobileVitreApproval", body: message) } }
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
    DispatchQueue.main.async { MobileVitreView.current?.web.goBack(); resolve(nil) }
  }
}
