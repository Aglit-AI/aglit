import AppKit
import ApplicationServices
import Foundation
import Security

@_silgen_name("_AXUIElementGetWindow")
private func promptAXWindow(_ element: AXUIElement, _ number: UnsafeMutablePointer<CGWindowID>) -> AXError

struct ProtectedPromptCommand: Decodable {
    let type: String
    let requestId: String
    let action: String
    let appId: String
    let pid: Int32
    let windowNumber: UInt32
    let maxDepth: Int
}
struct ProtectedPromptNode: Encodable {
    let role: String
    let subrole: String
    let title: String
    let identifier: String
    let enabled: Bool?
    let frame: ProtectedPromptFrame?
    let children: [ProtectedPromptNode]
}
struct ProtectedPromptFrame: Encodable { let x: Double; let y: Double; let width: Double; let height: Double }
struct ProtectedPromptReadiness: Encodable {
    let frontmostProcessMatches: Bool
    let focusedWindowMatches: Bool?
    let secureFieldSystemFocused: Bool?
    let secureFieldWindowMatches: Bool?
    let secureFieldHasValue: Bool?
}
struct ProtectedPromptResult: Encodable {
    let type = "system_prompt"
    let requestId: String
    let appId: String
    let pid: Int32
    let windowId: UInt32
    let tree: ProtectedPromptNode
    let readiness: ProtectedPromptReadiness
    let localAccount: Account
    struct Account: Encodable { let username: String; let fullName: String }
}

/// Only the existing authorized input connection may call this fixed protocol.
/// Never evaluates scripts or reads editable/secure AXValue.
final class ProtectedSystemPrompt {
    private let command: ProtectedPromptCommand
    private let deadline = ProcessInfo.processInfo.systemUptime + 3.5
    private var visited = 0
    private var lockedField: AXUIElement?
    private let failure = HelperError.inputFailed("Original protected system prompt unavailable")
    init(_ command: ProtectedPromptCommand) { self.command = command }

    private func checkTime() throws {
        guard ProcessInfo.processInfo.systemUptime < deadline else { throw failure }
    }
    private func attribute(_ element: AXUIElement, _ name: String) throws -> CFTypeRef? {
        try checkTime()
        AXUIElementSetMessagingTimeout(element, 0.1)
        var value: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
    }
    private func string(_ element: AXUIElement, _ name: String) throws -> String {
        guard let text = try attribute(element, name) as? String else { return "" }
        guard text.utf8.count <= 16384, text.count <= 4096 else { throw failure }
        return text
    }
    private func element(_ parent: AXUIElement, _ name: String) throws -> AXUIElement? {
        guard let raw = try attribute(parent, name), CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
        return unsafeBitCast(raw, to: AXUIElement.self)
    }
    private func elements(_ parent: AXUIElement, _ name: String, maximum: Int) throws -> [AXUIElement] {
        guard let raw = try attribute(parent, name) else { return [] }
        guard CFGetTypeID(raw) == CFArrayGetTypeID(), let values = raw as? [AXUIElement],
              values.count <= maximum else { throw failure }
        return values
    }
    private func windowMatches(_ value: AXUIElement?) -> Bool {
        guard let value else { return false }
        var number: CGWindowID = 0
        return promptAXWindow(value, &number) == .success && number == command.windowNumber
    }
    private func ancestorWindowMatches(_ initial: AXUIElement?) throws -> Bool? {
        var next = initial
        var known = false
        for _ in 0..<12 {
            guard let current = next else { break }
            try checkTime()
            var number: CGWindowID = 0
            if promptAXWindow(current, &number) == .success && number > 0 {
                known = true
                if number == command.windowNumber { return true }
            }
            next = try element(current, "AXParent")
        }
        return known ? false : nil
    }
    private func identity() throws -> NSRunningApplication {
        try checkTime()
        let paths = [
            "com.apple.Passwords": "/System/Applications/Passwords.app/Contents/MacOS/Passwords",
            "com.apple.SecurityAgent": "/System/Library/Frameworks/Security.framework/Versions/A/MachServices/SecurityAgent.bundle/Contents/MacOS/SecurityAgent"
        ]
        guard command.pid > 1, command.windowNumber > 0,
              ["observe", "focus"].contains(command.action), (1...10).contains(command.maxDepth),
              AXIsProcessTrusted(), let executable = paths[command.appId],
              let app = NSRunningApplication(processIdentifier: command.pid),
              app.bundleIdentifier == command.appId, app.executableURL?.path == executable else { throw failure }
        var code: SecCode?
        var requirement: SecRequirement?
        guard SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: command.pid] as CFDictionary, [], &code) == errSecSuccess,
              let code,
              SecRequirementCreateWithString(("anchor apple and identifier \"" + command.appId + "\"") as CFString, [], &requirement) == errSecSuccess,
              let requirement, SecCodeCheckValidity(code, [], requirement) == errSecSuccess else { throw failure }
        let windows = CGWindowListCopyWindowInfo([.optionIncludingWindow], command.windowNumber) as? [[String: Any]] ?? []
        guard windows.filter({ ($0[kCGWindowNumber as String] as? NSNumber)?.uint32Value == command.windowNumber &&
            ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == command.pid }).count == 1 else { throw failure }
        return app
    }
    private func exactWindow(_ app: AXUIElement) throws -> AXUIElement {
        var matches = try elements(app, "AXWindows", maximum: 8).filter { windowMatches($0) }
        if matches.isEmpty {
            for name in ["AXFocusedWindow", "AXMainWindow"] {
                if let window = try element(app, name), windowMatches(window) { matches.append(window); break }
            }
        }
        guard matches.count == 1 else { throw failure }
        return matches[0]
    }
    private func frame(_ element: AXUIElement) throws -> ProtectedPromptFrame? {
        guard let p = try attribute(element, "AXPosition"), CFGetTypeID(p) == AXValueGetTypeID(),
              let s = try attribute(element, "AXSize"), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
        var point = CGPoint.zero, size = CGSize.zero
        guard AXValueGetValue(unsafeBitCast(p, to: AXValue.self), .cgPoint, &point),
              AXValueGetValue(unsafeBitCast(s, to: AXValue.self), .cgSize, &size),
              [point.x, point.y, size.width, size.height].allSatisfy({ $0.isFinite }) else { return nil }
        return ProtectedPromptFrame(x: Double(point.x), y: Double(point.y), width: Double(size.width), height: Double(size.height))
    }
    /// Admit only the three standard buttons of this locked window's chrome.
    /// No toolbar labels, editable values or arbitrary descendants are inspected.
    private func knownWindowChrome(_ toolbar: AXUIElement) throws -> Bool {
        let controls = try elements(toolbar, "AXChildren", maximum: 3)
        guard controls.count == 3 else { return false }
        let expected: Set<String> = ["AXCloseButton", "AXMinimizeButton", "AXFullScreenButton"]
        var seen = Set<String>()
        for control in controls {
            let role = try string(control, "AXRole"), subrole = try string(control, "AXSubrole")
            guard role == "AXButton", expected.contains(subrole), seen.insert(subrole).inserted,
                  try elements(control, "AXChildren", maximum: 0).isEmpty else { return false }
            var rawActions: CFArray?
            let allowed: Set<String> = subrole == "AXFullScreenButton" ? ["AXPress", "AXZoomWindow"] : ["AXPress"]
            guard AXUIElementCopyActionNames(control, &rawActions) == .success,
                  let actions = rawActions as? [String], actions.contains("AXPress"),
                  Set(actions).isSubset(of: allowed) else { return false }
        }
        return seen == expected
    }
    /// Prove the locked layout before traversing labels; an unlocked vault fails closed.
    private func lockLayout(_ root: AXUIElement) throws -> Bool {
        var count = 0, secure = 0, unsupported = false
        var labels: [AXUIElement] = []
        func visit(_ current: AXUIElement, _ depth: Int) throws {
            count += 1
            guard count <= 60 else { throw failure }
            let role = try string(current, "AXRole"), subrole = try string(current, "AXSubrole")
            if subrole == "AXSecureTextField" { secure += 1; lockedField = current; return }
            if role == "AXStaticText" { labels.append(current); return }
            if ["AXSplitGroup", "AXTable", "AXOutline", "AXCollection", "AXTextArea", "AXTextField"].contains(role) {
                unsupported = true; return
            }
            if ["AXButton", "AXImage"].contains(role) { return }
            if role == "AXToolbar" {
                guard depth == 1, try knownWindowChrome(current) else { unsupported = true; return }
                return
            }
            guard ["AXWindow", "AXGroup"].contains(role), depth < 7 else { unsupported = true; return }
            for child in try elements(current, "AXChildren", maximum: 40) { try visit(child, depth + 1) }
        }
        try visit(root, 0)
        guard !unsupported, secure == 1 else { return false }
        return try labels.contains { try string($0, "AXValue") == "Passwords Is Locked" }
    }
    private func node(_ current: AXUIElement, _ depth: Int) throws -> ProtectedPromptNode {
        visited += 1
        guard visited <= 160 else { throw failure }
        let role = try string(current, "AXRole"), subrole = try string(current, "AXSubrole")
        let title: String
        if role == "AXStaticText" { title = try string(current, "AXValue") }
        else {
            let name = try string(current, "AXTitle")
            title = name.isEmpty ? try string(current, "AXDescription") : name
        }
        let enabled = try attribute(current, "AXEnabled") as? Bool
        let leaf = subrole == "AXSecureTextField" || (command.appId == "com.apple.Passwords" && ["AXStaticText", "AXButton", "AXImage"].contains(role))
        let children = depth >= command.maxDepth || leaf ? [] : try elements(current, "AXChildren", maximum: 40).map { try node($0, depth + 1) }
        return ProtectedPromptNode(role: role, subrole: subrole, title: title,
            identifier: try string(current, "AXIdentifier"), enabled: enabled, frame: try frame(current), children: children)
    }
    private func readiness(_ app: AXUIElement) throws -> ProtectedPromptReadiness {
        let system = AXUIElementCreateSystemWide()
        let focusedApplication = try element(system, "AXFocusedApplication")
        var applicationPid: pid_t = 0
        let originalApplication: Bool? = focusedApplication.flatMap {
            AXUIElementGetPid($0, &applicationPid) == .success ? applicationPid == command.pid : nil
        }
        let focused = originalApplication == true ? try focusedApplication.flatMap { try element($0, "AXFocusedUIElement") } : nil
        var focusedPid: pid_t = 0
        let originalFocus = focused.map { AXUIElementGetPid($0, &focusedPid) == .success && focusedPid == command.pid } ?? false
        let secureFocus: Bool? = originalApplication == false ? false : try focused.map {
            guard originalFocus else { return false }
            return try string($0, "AXSubrole") == "AXSecureTextField"
        }
        // Presence only: never read secure AXValue or return its length.
        let characters = try lockedField.flatMap { try attribute($0, "AXNumberOfCharacters") as? NSNumber }
        return ProtectedPromptReadiness(
            frontmostProcessMatches: NSWorkspace.shared.frontmostApplication?.processIdentifier == command.pid,
            focusedWindowMatches: try ancestorWindowMatches(element(app, "AXFocusedWindow")),
            secureFieldSystemFocused: secureFocus,
            secureFieldWindowMatches: secureFocus == true ? try ancestorWindowMatches(focused) : secureFocus,
            secureFieldHasValue: characters.map { $0.intValue > 0 })
    }
    func run() throws -> ProtectedPromptResult {
        let running = try identity()
        let app = AXUIElementCreateApplication(command.pid)
        let window = try exactWindow(app)
        if command.appId == "com.apple.Passwords", try !lockLayout(window) { throw failure }
        // Read the complete bounded lock/prompt tree before optional focus diagnostics.
        let tree = try node(window, 1)
        if command.action == "focus" {
            _ = try identity()
            guard windowMatches(try exactWindow(app)),
                  AXUIElementPerformAction(window, kAXRaiseAction as CFString) == .success else { throw failure }
            guard running.activate(options: []) else { throw failure }
            let end = min(deadline, ProcessInfo.processInfo.systemUptime + 0.75)
            while ProcessInfo.processInfo.systemUptime < end {
                let state = try readiness(app)
                if state.frontmostProcessMatches && state.focusedWindowMatches == true { break }
                Thread.sleep(forTimeInterval: 0.025)
            }
        }
        _ = try identity()
        guard windowMatches(try exactWindow(app)) else { throw failure }
        return ProtectedPromptResult(requestId: command.requestId, appId: command.appId, pid: command.pid,
            windowId: command.windowNumber, tree: tree, readiness: try readiness(app),
            localAccount: .init(username: NSUserName(), fullName: NSFullUserName()))
    }
}
