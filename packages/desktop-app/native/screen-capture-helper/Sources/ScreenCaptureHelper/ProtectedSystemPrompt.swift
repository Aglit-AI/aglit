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
    let tree: ProtectedPromptNode?
    let passwordWindowState: String?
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
    private enum PasswordWindow {
        case locked(ProtectedPromptNode)
        case unlocked
    }

    /// Read roles first. Never traverse account lists, toolbars, editable values
    /// or vault entry details. A role-only vault observation carries no tree.
    private func passwordWindow(_ root: AXUIElement) throws -> PasswordWindow {
        var count = 0
        var secure: [AXUIElement] = []
        var labels: [AXUIElement] = []
        var buttons: [AXUIElement] = []
        var split = false
        var vaultList = false
        func scan(_ current: AXUIElement, _ depth: Int, inSplit: Bool) throws {
            count += 1
            guard count <= 100, depth <= 9 else {
                throw HelperError.inputFailed("Protected Passwords structure exceeds observation limits")
            }
            let role = try string(current, "AXRole"), subrole = try string(current, "AXSubrole")
            if subrole == "AXSecureTextField" { secure.append(current); return }
            if role == "AXStaticText" { labels.append(current); return }
            if role == "AXButton" { buttons.append(current); return }
            if ["AXToolbar", "AXTextArea", "AXTextField", "AXImage",
                "AXMenu", "AXMenuBar", "AXMenuButton"].contains(role) { return }
            if ["AXTable", "AXOutline", "AXList", "AXCollection"].contains(role) {
                if inSplit { vaultList = true }
                return
            }
            if role == "AXSplitGroup" { split = true }
            guard ["AXWindow", "AXGroup", "AXScrollArea", "AXLayoutArea", "AXSplitGroup"].contains(role) else { return }
            for child in try elements(current, "AXChildren", maximum: 40) {
                try scan(child, depth + 1, inSplit: inSplit || role == "AXSplitGroup")
            }
        }
        try scan(root, 0, inSplit: false)
        if split && vaultList && secure.isEmpty { return .unlocked }
        guard !vaultList, secure.count == 1 else {
            throw HelperError.inputFailed("Protected Passwords window has no unique secure field or verified vault layout")
        }
        var lockTitle = false
        let localAccounts = [NSUserName(), NSFullUserName()]
        let namedAccount = try NSRegularExpression(
            pattern: #"^Enter the password for the user\s+[“"]([^”"]+)[”"]"#, options: .caseInsensitive)
        for label in labels {
            for attributeName in ["AXValue", "AXTitle", "AXDescription"] {
                let text = try string(label, attributeName).trimmingCharacters(in: .whitespacesAndNewlines)
                if text.caseInsensitiveCompare("Passwords Is Locked") == .orderedSame {
                    lockTitle = true
                } else if let match = namedAccount.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
                          let account = Range(match.range(at: 1), in: text),
                          !localAccounts.contains(where: { $0.caseInsensitiveCompare(String(text[account])) == .orderedSame }) {
                    throw HelperError.inputFailed("Protected Passwords requests a different local account")
                }
            }
        }
        guard lockTitle else { throw HelperError.inputFailed("Protected Passwords lock title is unavailable") }
        let title = ProtectedPromptNode(role: "AXStaticText", subrole: "", title: "Passwords Is Locked",
            identifier: "", enabled: nil, frame: nil, children: [])
        lockedField = secure[0]
        let field = ProtectedPromptNode(role: "AXTextField", subrole: "AXSecureTextField", title: "",
            identifier: "", enabled: try attribute(secure[0], "AXEnabled") as? Bool,
            frame: try frame(secure[0]), children: [])
        var children = [title, field]
        for button in buttons {
            let title = try string(button, "AXTitle")
            if ["Unlock", "OK", "Cancel"].contains(title) {
                children.append(ProtectedPromptNode(role: "AXButton", subrole: "", title: title,
                    identifier: "", enabled: try attribute(button, "AXEnabled") as? Bool,
                    frame: try frame(button), children: []))
            }
        }
        return .locked(ProtectedPromptNode(role: "AXWindow", subrole: "", title: "",
            identifier: "", enabled: nil, frame: try frame(root), children: children))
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
        let leaf = subrole == "AXSecureTextField"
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
        let secureFocus: Bool? = originalApplication == false ? false : try focused.flatMap {
            guard originalFocus else { return false }
            guard let subrole = try attribute($0, "AXSubrole") as? String else { return nil }
            return subrole == "AXSecureTextField"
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
    static func passwordInputGuard(pid: Int32, windowNumber: UInt32) throws -> () throws -> Void {
        let command = ProtectedPromptCommand(type: "system_prompt", requestId: "", action: "observe",
            appId: "com.apple.Passwords", pid: pid, windowNumber: windowNumber, maxDepth: 3)
        let proof = try ProtectedSystemPrompt(command).run()
        let changed = HelperError.inputFailed("Credential delivery requires the exact focused secure field")
        guard proof.passwordWindowState == "locked" else { throw changed }
        return {
            // Recheck global focus before each HID event. AX sometimes omits a
            // focus value while the target is processing the preceding event.
            let observer = ProtectedSystemPrompt(command)
            let app = AXUIElementCreateApplication(pid)
            let deadline = ProcessInfo.processInfo.systemUptime + 0.45
            repeat {
                let focus = try observer.readiness(app)
                guard focus.frontmostProcessMatches, focus.focusedWindowMatches != false,
                    focus.secureFieldSystemFocused != false, focus.secureFieldWindowMatches != false else { throw changed }
                if focus.focusedWindowMatches == true, focus.secureFieldSystemFocused == true,
                    focus.secureFieldWindowMatches == true { return }
                Thread.sleep(forTimeInterval: 0.025)
            } while ProcessInfo.processInfo.systemUptime < deadline
            throw HelperError.inputFailed("Credential delivery secure focus observation timed out")
        }
    }

    func run() throws -> ProtectedPromptResult {
        let running = try identity()
        let app = AXUIElementCreateApplication(command.pid)
        let window = try exactWindow(app)
        let tree: ProtectedPromptNode?
        let passwordWindowState: String?
        if command.appId == "com.apple.Passwords" {
            switch try passwordWindow(window) {
            case .locked(let prompt):
                tree = prompt
                passwordWindowState = "locked"
            case .unlocked:
                guard command.action == "observe" else { throw failure }
                tree = nil
                passwordWindowState = "unlocked"
            }
        } else {
            tree = try node(window, 1)
            passwordWindowState = nil
        }
        if command.action == "focus" {
            _ = try identity()
            guard windowMatches(try exactWindow(app)) else { throw failure }
            // Match the shared exact-window focus path: activation alone can
            // leave a background app inactive. Readback remains authoritative.
            _ = running.activate(options: [])
            _ = AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
            _ = AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
            _ = AXUIElementSetAttributeValue(app, kAXFocusedWindowAttribute as CFString, window)
            _ = AXUIElementPerformAction(window, kAXRaiseAction as CFString)
            _ = try identity()
            guard windowMatches(try exactWindow(app)) else { throw failure }
            let end = min(deadline, ProcessInfo.processInfo.systemUptime + 1.5)
            var focused = false
            while ProcessInfo.processInfo.systemUptime < end {
                let state = try readiness(app)
                if state.frontmostProcessMatches && state.focusedWindowMatches == true {
                    focused = true
                    break
                }
                Thread.sleep(forTimeInterval: 0.025)
            }
            guard focused else { throw failure }
        }
        _ = try identity()
        guard windowMatches(try exactWindow(app)) else { throw failure }
        return ProtectedPromptResult(requestId: command.requestId, appId: command.appId, pid: command.pid,
            windowId: command.windowNumber, tree: tree, passwordWindowState: passwordWindowState,
            readiness: try readiness(app),
            localAccount: .init(username: NSUserName(), fullName: NSFullUserName()))
    }
}
