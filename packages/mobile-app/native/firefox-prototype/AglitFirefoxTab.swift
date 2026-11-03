// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import Common
import UIKit
import WebKit

/// Prototype adapter compiled inside Firefox's WebEngine target. The actual
/// Firefox webview/provider remain upstream source, rather than a lookalike.
/// Aglit retains navigation/MCP policy and supplies its isolated data store.
@MainActor
public final class AglitFirefoxTab: NSObject, WKEngineWebViewDelegate {
    public let webView: WKWebView
    private let engineView: WKEngineWebView

    public init(configuration: WKWebViewConfiguration) throws {
        let provider = AglitConfigurationProvider(configuration: configuration)
        guard let view = DefaultWKWebViewProvider().createWebview(
            configurationProvider: provider, parameters: WKWebViewParameters()
        ), let native = view as? WKWebView else {
            throw EngineError.sessionNotCreated
        }
        engineView = view
        webView = native
        super.init()
        view.delegate = self
    }

    public func close() { engineView.close() }
    func tabWebView(_ webView: WKEngineWebView, findInPageSelection: String) {}
    func tabWebView(_ webView: WKEngineWebView, searchSelection: String) {}
    func tabWebViewInputAccessoryView(_ webView: WKEngineWebView) -> EngineInputAccessoryView { .default }
    func webViewPropertyChanged(_ property: WKEngineWebViewProperty) {}
    func webViewNeedsReload() { _ = webView.reload() }
}

@MainActor
private struct AglitConfigurationProvider: WKEngineConfigurationProvider {
    let configuration: WKWebViewConfiguration

    func createConfiguration(parameters: WKWebViewParameters) -> WKEngineConfiguration {
        // Preserve the caller's cookie partition, scripts and workspace scheme.
        // Firefox's default provider replaces these with application-wide stores.
        configuration.allowsInlineMediaPlayback = true
        configuration.ignoresViewportScaleLimits = true
        configuration.dataDetectorTypes = [.phoneNumber]
        return DefaultEngineConfiguration(webViewConfiguration: configuration)
    }

    func endPrivateBrowsingSession() {
        // The containing Aglit browser scope owns storage lifetime.
    }
}
