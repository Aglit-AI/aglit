import AppKit
import ApplicationServices
import CoreGraphics
import CoreImage
import CoreMedia
import Foundation
import ScreenCaptureKit
import Security
import LocalAuthentication
import os

@_silgen_name("_AXUIElementGetWindow")
private func _AXUIElementGetWindow(
    _ element: AXUIElement,
    _ windowID: UnsafeMutablePointer<CGWindowID>
) -> AXError

private let sckVerbose = ProcessInfo.processInfo.environment["AGLIT_SCK_HELPER_VERBOSE"] == "1"
private let sckLogPath = ProcessInfo.processInfo.environment["AGLIT_SCK_LOG_PATH"]
private let sckLogHandle: FileHandle? = {
    guard let path = sckLogPath, !path.isEmpty else { return nil }
    let url = URL(fileURLWithPath: path)
    if !FileManager.default.fileExists(atPath: url.path) {
        FileManager.default.createFile(atPath: url.path, contents: nil)
    }
    guard let handle = try? FileHandle(forWritingTo: url) else { return nil }
    try? handle.seekToEnd()
    return handle
}()

private func sckLog(_ message: String, force: Bool = false) {
    guard force || sckVerbose else { return }
    let line = "[ScreenCaptureHelper] \(message)\n"
    if let data = line.data(using: .utf8) {
        FileHandle.standardError.write(data)
        sckLogHandle?.write(data)
    }
}

private func sckLogSlow(_ label: String, start: CFAbsoluteTime, thresholdMs: Double = 500) {
    let elapsedMs = (CFAbsoluteTimeGetCurrent() - start) * 1000
    if elapsedMs >= thresholdMs {
        sckLog("\(label) took \(String(format: "%.0f", elapsedMs))ms", force: true)
    }
}

private func ensureInputTrusted() throws {
    if AXIsProcessTrusted() {
        return
    }
    throw HelperError.inputFailed("macOS Accessibility permission is required for remote desktop input")
}

private func currentCursorShape() -> String {
    let cursor = NSCursor.current
    if cursor === NSCursor.iBeam || cursor === NSCursor.iBeamCursorForVerticalLayout { return "text" }
    if cursor === NSCursor.pointingHand { return "pointer" }
    if cursor === NSCursor.crosshair { return "crosshair" }
    if cursor === NSCursor.openHand { return "grab" }
    if cursor === NSCursor.closedHand { return "grabbing" }
    if cursor === NSCursor.operationNotAllowed { return "not-allowed" }
    if cursor === NSCursor.resizeLeft || cursor === NSCursor.resizeRight || cursor === NSCursor.resizeLeftRight {
        return "ew-resize"
    }
    if cursor === NSCursor.resizeUp || cursor === NSCursor.resizeDown || cursor === NSCursor.resizeUpDown {
        return "ns-resize"
    }

    guard AXIsProcessTrusted(), let event = CGEvent(source: nil) else { return "default" }
    let location = event.location
    let systemWide = AXUIElementCreateSystemWide()
    var rawElement: AXUIElement?
    guard AXUIElementCopyElementAtPosition(systemWide, Float(location.x), Float(location.y), &rawElement) == .success,
          let element = rawElement else { return "default" }
    func copyString(_ attribute: String) -> String? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else {
            return nil
        }
        return value as? String
    }
    let searchable = [
        copyString(kAXRoleAttribute),
        copyString(kAXSubroleAttribute),
        copyString(kAXRoleDescriptionAttribute),
    ].compactMap { $0 }.joined(separator: " ").lowercased()
    if ["textfield", "textarea", "searchfield", "combo box", "editable text"].contains(where: searchable.contains) {
        return "text"
    }
    var actionNames: CFArray?
    let actions = AXUIElementCopyActionNames(element, &actionNames) == .success
        ? (actionNames as? [String] ?? [])
        : []
    let role = copyString(kAXRoleAttribute) ?? ""
    if ["AXButton", "AXLink", "AXMenuItem", "AXPopUpButton", "AXCheckBox", "AXRadioButton"].contains(role)
        || actions.contains("AXPress") {
        return "pointer"
    }
    return "default"
}

struct CaptureCommand: Decodable {
    enum Target: String, Decodable {
        case window
        case display
    }

    let type: String
    let requestId: String
    let target: Target
    let windowNumber: UInt32?
    let displayId: UInt32?
    let width: Int?
    let height: Int?
    let timeoutMs: Int?
    let keepAlive: Bool?
    let sessionKey: String?
}

struct ReleaseCommand: Decodable {
    let type: String
    let requestId: String
    let sessionKey: String?
}

struct ListWindowsCommand: Decodable {
    let type: String
    let requestId: String
    let includeOffScreen: Bool?
    let fresh: Bool?
}

struct InputModifiers: Decodable {
    let shift: Bool?
    let control: Bool?
    let option: Bool?
    let command: Bool?
}

struct InputCommand: Decodable {
    let type: String
    let requestId: String
    let action: String
    let appId: String?
    let pid: Int32?
    let windowNumber: UInt32?
    let x: Double?
    let y: Double?
    let fromX: Double?
    let fromY: Double?
    let toX: Double?
    let toY: Double?
    let deltaX: Double?
    let deltaY: Double?
    let gestureType: String?
    let clickType: String?
    let forceHid: Bool?
    let credentialInput: Bool?
    let clickAuthorized: Bool?
    let globalSeatAuthorized: Bool?
    let pressEnter: Bool?
    let text: String?
    let key: String?
    let keyCode: UInt16?
    let keyEvent: String?
    let holdMs: Int?
    let modifiers: InputModifiers?
    // Set only by the authorized app dispatcher, never by a viewer-supplied PID.
    let heldAppKeyOwner: String?
    let keyHoldId: String?
    let keyHoldRenew: Bool?
    let keyHoldDeadlineEpochMs: Double?
}

struct RawCommand: Decodable {
    let type: String
    let requestId: String?
}

struct CaptureResult: Encodable {
    let type: String = "result"
    let requestId: String
    let format: String
    let width: Int
    let height: Int
    let data: String
    let windowStatus: String? // "visible", "minimized", "off_screen"
}

struct AckResponse: Encodable {
    let type: String = "ack"
    let requestId: String
}

struct CursorResponse: Encodable {
    let type: String = "cursor"
    let requestId: String
    let x: Double
    let y: Double
    let cursorShape: String
}

struct ReadyResponse: Encodable {
    let type: String = "ready"
    let heldAppKeysVersion: Int = 1
    let credentialInputVersion: Int = 1
    let protectedPromptObservationVersion: Int = 1
    let systemAudioVersion: Int = 1
    let servicePid: Int32?
}

struct ErrorResponse: Encodable {
    let type: String = "error"
    let requestId: String
    let error: ErrorPayload

    struct ErrorPayload: Encodable {
        let message: String
    }
}

struct WindowInfoPayload: Encodable {
    let windowNumber: UInt32
    let title: String?
    let appName: String?
    let appBundleId: String?
    let appPid: Int32?
    let isOnScreen: Bool
    let zOrderIndex: Int?
    let bounds: WindowBounds?

    struct WindowBounds: Encodable {
        let x: Int
        let y: Int
        let width: Int
        let height: Int
    }
}

struct ListWindowsResult: Encodable {
    let type: String = "windows"
    let requestId: String
    let windows: [WindowInfoPayload]
    let appIcons: [String: String] // bundleId -> base64 PNG icon
}

enum HelperError: LocalizedError {
    case invalidCommand(String)
    case missingWindow(UInt32)
    case missingDisplay(UInt32)
    case captureFailed(String)
    case timeout
    case inputFailed(String)

    var errorDescription: String? {
        switch self {
        case .invalidCommand(let message):
            return "Invalid command: \(message)"
        case .missingWindow(let windowNumber):
            return "Window \(windowNumber) was not found"
        case .missingDisplay(let displayId):
            return "Display \(displayId) was not found"
        case .captureFailed(let message):
            return "Capture failed: \(message)"
        case .timeout:
            return "Operation timed out"
        case .inputFailed(let message):
            return "Input failed: \(message)"
        }
    }
}

private func requiredInputPoint(_ x: Double?, _ y: Double?) throws -> CGPoint {
    guard let x = x, let y = y else {
        throw HelperError.inputFailed("Missing point")
    }
    return CGPoint(x: x, y: y)
}

private func inputEventSource() throws -> CGEventSource {
    if let source = CGEventSource(stateID: .hidSystemState) {
        return source
    }
    if let source = CGEventSource(stateID: .combinedSessionState) {
        return source
    }
    throw HelperError.inputFailed("Unable to create event source")
}

private func moveMouse(_ point: CGPoint, _ source: CGEventSource) throws {
    CGWarpMouseCursorPosition(point)
    CGAssociateMouseAndMouseCursorPosition(boolean_t(1))
    guard let event = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left) else {
        throw HelperError.inputFailed("Failed to create move event")
    }
    event.post(tap: .cghidEventTap)
}

private func postMouseEvent(_ event: CGEvent, pid: Int32?) {
    if let pid = pid, pid > 0 {
        event.postToPid(pid_t(pid))
    } else {
        event.post(tap: .cghidEventTap)
    }
}

private func postMouseMove(_ point: CGPoint, _ source: CGEventSource, pid: Int32?) throws {
    guard let event = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left) else {
        throw HelperError.inputFailed("Failed to create move event")
    }
    postMouseEvent(event, pid: pid)
}

private func copyAXStringAttribute(_ element: AXUIElement, _ attribute: CFString) -> String? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute, &value) == .success else {
        return nil
    }
    return value as? String
}

private func copyAXElementAttribute(_ element: AXUIElement, _ attribute: CFString) -> AXUIElement? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute, &value) == .success else {
        return nil
    }
    guard let value = value, CFGetTypeID(value) == AXUIElementGetTypeID() else {
        return nil
    }
    return (value as! AXUIElement)
}

private func copyAXElementArrayAttribute(_ element: AXUIElement, _ attribute: CFString) -> [AXUIElement] {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute, &value) == .success,
          let values = value as? [CFTypeRef] else {
        return []
    }
    return values.compactMap { value in
        guard CFGetTypeID(value) == AXUIElementGetTypeID() else {
            return nil
        }
        return (value as! AXUIElement)
    }
}

private func copyAXFrame(_ element: AXUIElement) -> CGRect? {
    var positionValue: CFTypeRef?
    var sizeValue: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, kAXPositionAttribute as CFString, &positionValue) == .success,
          AXUIElementCopyAttributeValue(element, kAXSizeAttribute as CFString, &sizeValue) == .success,
          let positionAXValue = positionValue,
          let sizeAXValue = sizeValue else {
        return nil
    }

    var position = CGPoint.zero
    var size = CGSize.zero
    guard AXValueGetValue(positionAXValue as! AXValue, .cgPoint, &position),
          AXValueGetValue(sizeAXValue as! AXValue, .cgSize, &size) else {
        return nil
    }
    return CGRect(origin: position, size: size)
}

private func canAXPress(_ element: AXUIElement) -> Bool {
    var actions: CFArray?
    guard AXUIElementCopyActionNames(element, &actions) == .success,
          let actionNames = actions as? [String] else {
        return false
    }
    return actionNames.contains(kAXPressAction as String)
}

private func tryPressAXElement(_ element: AXUIElement, point: CGPoint, source: String) -> Bool {
    let role = copyAXStringAttribute(element, kAXRoleAttribute as CFString)
    let title = copyAXStringAttribute(element, kAXTitleAttribute as CFString)
    guard role == (kAXButtonRole as String) || canAXPress(element) else {
        return false
    }

    let result = AXUIElementPerformAction(element, kAXPressAction as CFString)
    if result == .success {
        sckLog("Pressed accessibility element via \(source) at \(Int(point.x)),\(Int(point.y)) role=\(role ?? "unknown") title=\(title ?? "")", force: true)
        return true
    }
    sckLog("Accessibility press failed via \(source) at \(Int(point.x)),\(Int(point.y)) role=\(role ?? "unknown") title=\(title ?? "") error=\(result.rawValue)", force: true)
    return false
}

private func pressAXAncestor(from element: AXUIElement, point: CGPoint) -> Bool {
    var current: AXUIElement? = element
    var depth = 0
    while let candidate = current, depth < 8 {
        if tryPressAXElement(candidate, point: point, source: "ancestor-\(depth)") {
            return true
        }
        current = copyAXElementAttribute(candidate, kAXParentAttribute as CFString)
        depth += 1
    }
    return false
}

private func pressAXDescendant(containing point: CGPoint, from root: AXUIElement) -> Bool {
    var queue: [(AXUIElement, Int)] = [(root, 0)]
    var visited = 0
    while !queue.isEmpty && visited < 250 {
        let (element, depth) = queue.removeFirst()
        visited += 1

        let frame = copyAXFrame(element)
        // A missing AX frame is not evidence that the element is under the requested point.
        // Electron's accessibility tree contains frame-less proxy nodes; treating those as a hit
        // can press an unrelated control in the right process but the wrong part of the window.
        let containsPoint = frame.map { $0.insetBy(dx: -2, dy: -2).contains(point) } ?? false
        if containsPoint, tryPressAXElement(element, point: point, source: "descendant-\(depth)") {
            return true
        }

        guard depth < 8 else {
            continue
        }
        for child in copyAXElementArrayAttribute(element, kAXChildrenAttribute as CFString) {
            if let childFrame = copyAXFrame(child), !childFrame.insetBy(dx: -2, dy: -2).contains(point) {
                continue
            }
            queue.append((child, depth + 1))
        }
    }
    return false
}

private func setAXInsertionPoint(_ element: AXUIElement, at point: CGPoint) -> Bool {
    var mutablePoint = point
    guard let pointValue = AXValueCreate(.cgPoint, &mutablePoint) else {
        return false
    }
    var rangeValue: CFTypeRef?
    guard AXUIElementCopyParameterizedAttributeValue(
        element,
        kAXRangeForPositionParameterizedAttribute as CFString,
        pointValue,
        &rangeValue
    ) == .success, let rangeValue else {
        return false
    }
    return AXUIElementSetAttributeValue(
        element,
        kAXSelectedTextRangeAttribute as CFString,
        rangeValue
    ) == .success
}

private struct ProcessWindowKey: Hashable {
    let pid: Int32
    let windowNumber: UInt32
}

private let processInputElementLock = NSLock()
private var processInputElements: [ProcessWindowKey: AXUIElement] = [:]

private struct PointerButtonLatch {
    var point: CGPoint
    var clickType: String
    var pid: Int32?
}

private let pointerButtonLatchLock = NSLock()
private var pointerButtonLatch: PointerButtonLatch?

private func isRightClickType(_ clickType: String?) -> Bool {
    (clickType ?? "").lowercased() == "right"
}

private func normalizedPointerClickType(_ clickType: String?) -> String {
    isRightClickType(clickType) ? "right" : "left"
}

private func notePointerButtonLatch(point: CGPoint, clickType: String?, pid: Int32?) {
    pointerButtonLatchLock.lock()
    pointerButtonLatch = PointerButtonLatch(
        point: point,
        clickType: normalizedPointerClickType(clickType),
        pid: pid
    )
    pointerButtonLatchLock.unlock()
}

private func takePointerButtonLatch() -> PointerButtonLatch? {
    pointerButtonLatchLock.lock()
    let latch = pointerButtonLatch
    pointerButtonLatch = nil
    pointerButtonLatchLock.unlock()
    return latch
}

private func currentPointerButtonLatch() -> PointerButtonLatch? {
    pointerButtonLatchLock.lock()
    let latch = pointerButtonLatch
    pointerButtonLatchLock.unlock()
    return latch
}

private func releasePointerButtonLatchIfNeeded() throws {
    guard let latch = takePointerButtonLatch() else { return }
    try postMouseButton(
        latch.point,
        clickType: latch.clickType,
        down: false,
        pid: latch.pid,
        moveFirst: false
    )
    usleep(8_000)
}
private struct InputAuthorization {
    let pid: Int32
    let windowNumber: UInt32
    let authorizedAt: Date
}
private let inputAuthorizationLock = NSLock()
private var inputAuthorization: InputAuthorization?
private let inputAuthorizationLifetime: TimeInterval = 5 * 60

private func rememberInputAuthorization(for pid: Int32?, windowNumber: UInt32?) {
    let authorization: InputAuthorization?
    if let targetPid = pid, targetPid > 0, let windowNumber, windowNumber > 0 {
        authorization = InputAuthorization(
            pid: targetPid,
            windowNumber: windowNumber,
            authorizedAt: Date()
        )
    } else {
        authorization = nil
    }
    inputAuthorizationLock.lock()
    inputAuthorization = authorization
    inputAuthorizationLock.unlock()
}

private func rememberProcessInputElement(
    _ element: AXUIElement,
    pid: Int32,
    windowNumber: UInt32
) {
    processInputElementLock.lock()
    processInputElements[ProcessWindowKey(pid: pid, windowNumber: windowNumber)] = element
    processInputElementLock.unlock()
}

private func rememberedProcessInputElement(pid: Int32, windowNumber: UInt32) -> AXUIElement? {
    processInputElementLock.lock()
    let element = processInputElements[ProcessWindowKey(pid: pid, windowNumber: windowNumber)]
    processInputElementLock.unlock()
    return element
}

private func hasSecureTextFieldSubrole(_ element: AXUIElement?) -> Bool {
    guard let element else { return false }
    var subroleValue: CFTypeRef?
    guard AXUIElementCopyAttributeValue(
        element,
        kAXSubroleAttribute as CFString,
        &subroleValue
    ) == .success, let subrole = subroleValue as? String else {
        return false
    }
    return subrole == (kAXSecureTextFieldSubrole as String)
}

private func rememberInputAuthorization(at point: CGPoint) {
    let systemWide = AXUIElementCreateSystemWide()
    var hitElement: AXUIElement?
    let hitResult = AXUIElementCopyElementAtPosition(
        systemWide,
        Float(point.x),
        Float(point.y),
        &hitElement
    )
    if hitResult == .success, let hitElement {
        var targetPid: pid_t = 0
        if AXUIElementGetPid(hitElement, &targetPid) == .success, targetPid > 0 {
            // This lookup follows a real global HID click and is bookkeeping
            // only. Mutating AX focus here races the click itself and can
            // activate a different window from the one under the pointer.
            // Exact PID/window background input performs its own scoped AX
            // focus in clickMouse's targeted branch above.
            rememberInputAuthorization(
                for: Int32(targetPid),
                windowNumber: copyAXWindowNumber(hitElement)
            )
            return
        }
    }
    rememberInputAuthorization(for: nil, windowNumber: nil)
}

private func hasRecentInputAuthorization(for pid: Int32, windowNumber: UInt32) -> Bool {
    inputAuthorizationLock.lock()
    defer { inputAuthorizationLock.unlock() }
    guard let authorization = inputAuthorization,
          authorization.pid == pid,
          authorization.windowNumber == windowNumber,
          Date().timeIntervalSince(authorization.authorizedAt) <= inputAuthorizationLifetime else {
        inputAuthorization = nil
        return false
    }
    return true
}

private func copyAXWindowNumber(_ element: AXUIElement) -> UInt32? {
    var current: AXUIElement? = element
    var depth = 0
    while let candidate = current, depth < 12 {
        var windowID: CGWindowID = 0
        if _AXUIElementGetWindow(candidate, &windowID) == .success, windowID > 0 {
            return windowID
        }
        current = copyAXElementAttribute(candidate, kAXParentAttribute as CFString)
        depth += 1
    }
    return nil
}

private func exactAXWindow(pid: Int32, windowNumber: UInt32) -> AXUIElement? {
    let app = AXUIElementCreateApplication(pid)
    var roots = copyAXElementArrayAttribute(app, kAXWindowsAttribute as CFString)
    for attribute in [kAXFocusedWindowAttribute, kAXMainWindowAttribute] {
        if let window = copyAXElementAttribute(app, attribute as CFString) {
            roots.append(window)
        }
    }
    roots.append(contentsOf: copyAXElementArrayAttribute(app, kAXChildrenAttribute as CFString))
    return findExactInputWindow(
        roots: roots, targetPid: pid, targetWindow: windowNumber,
        identity: { element in
            var owner: pid_t = 0
            let error = AXUIElementGetPid(element, &owner)
            return (error == .success ? owner : nil, copyAXWindowNumber(element))
        },
        isWindow: { copyAXStringAttribute($0, kAXRoleAttribute as CFString) == (kAXWindowRole as String) },
        children: { copyAXElementArrayAttribute($0, kAXChildrenAttribute as CFString) }
    )
}

private func isEditableAXElement(_ element: AXUIElement) -> Bool {
    let role = copyAXStringAttribute(element, kAXRoleAttribute as CFString)
    if role == (kAXTextAreaRole as String) || role == (kAXTextFieldRole as String) {
        return true
    }
    var selectedTextSettable = DarwinBoolean(false)
    if AXUIElementIsAttributeSettable(
        element,
        kAXSelectedTextAttribute as CFString,
        &selectedTextSettable
    ) == .success, selectedTextSettable.boolValue {
        return true
    }
    var valueSettable = DarwinBoolean(false)
    return AXUIElementIsAttributeSettable(
        element,
        kAXValueAttribute as CFString,
        &valueSettable
    ) == .success && valueSettable.boolValue
}

private func editableAXDescendant(from root: AXUIElement) -> AXUIElement? {
    var queue: [(AXUIElement, Int)] = [(root, 0)]
    var bestEditable: (element: AXUIElement, score: Int, area: CGFloat)?
    var visited = 0
    while !queue.isEmpty && visited < 250 {
        let (element, depth) = queue.removeFirst()
        visited += 1
        if isEditableAXElement(element) {
            let role = copyAXStringAttribute(element, kAXRoleAttribute as CFString)
            var focusedValue: CFTypeRef?
            let isFocused = AXUIElementCopyAttributeValue(
                element,
                kAXFocusedAttribute as CFString,
                &focusedValue
            ) == .success && (focusedValue as? Bool) == true
            let roleScore = role == (kAXTextAreaRole as String)
                ? 30
                : role == (kAXTextFieldRole as String) ? 20 : 10
            let score = roleScore + (isFocused ? 100 : 0)
            let frame = copyAXFrame(element)
            let area = frame.map { $0.width * $0.height } ?? 0
            if bestEditable == nil
                || score > bestEditable!.score
                || (score == bestEditable!.score && area > bestEditable!.area) {
                bestEditable = (element, score, area)
            }
        }
        guard depth < 8 else { continue }
        for child in copyAXElementArrayAttribute(element, kAXChildrenAttribute as CFString) {
            queue.append((child, depth + 1))
        }
    }
    return bestEditable?.element
}

private func copyAXTextRange(_ element: AXUIElement) -> CFRange? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(
        element,
        kAXSelectedTextRangeAttribute as CFString,
        &value
    ) == .success, let value, CFGetTypeID(value) == AXValueGetTypeID() else {
        return nil
    }
    var range = CFRange()
    guard AXValueGetValue(value as! AXValue, .cfRange, &range) else {
        return nil
    }
    return range
}

private func verifyAXTextMutation(
    pid: Int32,
    windowNumber: UInt32,
    expectedValue: String,
    expectedRange: CFRange
) -> Bool {
    var actualValue: String?
    var actualRange: CFRange?
    var consecutiveMatches = 0
    for attempt in 0..<12 {
        if attempt == 0 {
            usleep(100_000)
        }
        guard let window = exactAXWindow(pid: pid, windowNumber: windowNumber),
              let element = rememberedProcessInputElement(pid: pid, windowNumber: windowNumber)
                ?? editableAXDescendant(from: window),
              copyAXWindowNumber(element) == windowNumber else {
            consecutiveMatches = 0
            if attempt < 11 {
                usleep(100_000)
            }
            continue
        }
        var value: CFTypeRef?
        if AXUIElementCopyAttributeValue(
            element,
            kAXValueAttribute as CFString,
            &value
        ) == .success {
            actualValue = value as? String
        }
        actualRange = copyAXTextRange(element)
        let secure = copyAXStringAttribute(element, kAXSubroleAttribute as CFString)
            == (kAXSecureTextFieldSubrole as String)
        if acknowledgesAXTextMutation(
            actualValue: actualValue, actualRange: actualRange,
            expectedValue: expectedValue, expectedRange: expectedRange, secure: secure
        ) {
            consecutiveMatches += 1
            if consecutiveMatches >= 2 {
                rememberProcessInputElement(element, pid: pid, windowNumber: windowNumber)
                return true
            }
        } else {
            consecutiveMatches = 0
        }
        if attempt < 11 {
            usleep(100_000)
        }
    }
    sckLog(
        "Accessibility mutation mismatch expectedLength=\(expectedValue.utf16.count) actualLength=\(actualValue?.utf16.count ?? -1) expectedRange=\(expectedRange.location):\(expectedRange.length) actualRange=\(actualRange?.location ?? -1):\(actualRange?.length ?? -1)",
        force: true
    )
    return false
}

private func focusAXDescendant(
    containing point: CGPoint,
    from root: AXUIElement,
    pid: Int32,
    windowNumber: UInt32
) -> AXUIElement? {
    var queue: [(AXUIElement, Int)] = [(root, 0)]
    var candidates: [(AXUIElement, Int)] = []
    var visited = 0

    while !queue.isEmpty && visited < 250 {
        let (element, depth) = queue.removeFirst()
        visited += 1

        let frame = copyAXFrame(element)
        // Fail closed when AX cannot locate an editable element. Frame-less Electron proxy
        // elements must never become the fallback target for an exact-coordinate click.
        let containsPoint = frame.map { $0.insetBy(dx: -2, dy: -2).contains(point) } ?? false
        if containsPoint {
            candidates.append((element, depth))
        }

        guard depth < 8 else {
            continue
        }
        for child in copyAXElementArrayAttribute(element, kAXChildrenAttribute as CFString) {
            if let childFrame = copyAXFrame(child), !childFrame.insetBy(dx: -2, dy: -2).contains(point) {
                continue
            }
            queue.append((child, depth + 1))
        }
    }

    for (element, depth) in candidates.sorted(by: { $0.1 > $1.1 }) {
        guard isEditableAXElement(element) else {
            continue
        }
        let positionedCaret = setAXInsertionPoint(element, at: point)
        rememberProcessInputElement(element, pid: pid, windowNumber: windowNumber)
        let role = copyAXStringAttribute(element, kAXRoleAttribute as CFString)
        sckLog(
            "Resolved editable accessibility element at \(Int(point.x)),\(Int(point.y)) depth=\(depth) role=\(role ?? "unknown") caret=\(positionedCaret)",
            force: true
        )
        return element
    }

    return nil
}

private func pressAccessibilityElement(at point: CGPoint, pid: Int32? = nil) -> Bool {
    if let pid = pid, pid > 0 {
        let app = AXUIElementCreateApplication(pid)
        if pressAXDescendant(containing: point, from: app) {
            return true
        }
        sckLog("No pressable accessibility element found for pid=\(pid) at \(Int(point.x)),\(Int(point.y))", force: true)
        return false
    }

    let trusted = AXIsProcessTrusted()
    let systemWide = AXUIElementCreateSystemWide()
    var element: AXUIElement?
    let error = AXUIElementCopyElementAtPosition(
        systemWide,
        Float(point.x),
        Float(point.y),
        &element
    )
    guard error == .success, let element = element else {
        sckLog("Accessibility hit test failed at \(Int(point.x)),\(Int(point.y)) trusted=\(trusted) error=\(error.rawValue)", force: true)
        return false
    }

    let role = copyAXStringAttribute(element, kAXRoleAttribute as CFString)
    let title = copyAXStringAttribute(element, kAXTitleAttribute as CFString)
    sckLog("Accessibility hit test at \(Int(point.x)),\(Int(point.y)) trusted=\(trusted) role=\(role ?? "unknown") title=\(title ?? "")", force: true)

    if tryPressAXElement(element, point: point, source: "hit") {
        return true
    }
    if pressAXDescendant(containing: point, from: element) {
        return true
    }
    if pressAXAncestor(from: element, point: point) {
        return true
    }
    sckLog("No pressable accessibility element found at \(Int(point.x)),\(Int(point.y)) role=\(role ?? "unknown") title=\(title ?? "")", force: true)
    return false
}

private func clickMouse(
    _ point: CGPoint,
    clickType: String?,
    pid: Int32? = nil,
    windowNumber: UInt32? = nil,
    forceHid: Bool = false,
    registeredApp: InputCommand? = nil
) throws {
    let source = try inputEventSource()
    if let pid = pid, pid > 0 {
        guard let windowNumber else {
            throw HelperError.inputFailed("Background click requires an exact window number")
        }
        guard let window = exactAXWindow(pid: pid, windowNumber: windowNumber) else {
            throw HelperError.inputFailed("Window \(windowNumber) was not found in pid \(pid)")
        }
        if let registeredApp {
            // Hit-based input activates the exact control that was streamed.
            // Accessibility action fallback can activate a parent control.
            try focusExactAppWindow(registeredApp)
            try requireRegisteredPointerHit(point, command: registeredApp)
        } else {
            if clickType != "right", pressAXDescendant(containing: point, from: window) {
                return
            }
            if clickType != "right",
               focusAXDescendant(
                   containing: point,
                   from: window,
                   pid: pid,
                   windowNumber: windowNumber
               ) != nil {
                // The caller supplied an exact PID/window and the editable
                // element focused through Accessibility belongs to that window.
                rememberInputAuthorization(for: pid, windowNumber: windowNumber)
                return
            }
            throw HelperError.inputFailed(
                "Background click was not acknowledged in window \(windowNumber) for pid \(pid)"
            )
        }
    }

    try moveMouse(point, source)
    usleep(8_000)
    // A real global click is the authorization boundary for subsequent HID
    // keyboard delivery. Record the hit process before Accessibility handling
    // can return early for editable web/native controls.
    if pid == nil { rememberInputAuthorization(at: point) }
    if pid == nil, !forceHid, clickType != "right", pressAccessibilityElement(at: point) {
        return
    }
    let rightClick = clickType == "right"
    let clickCount = clickType == "double" ? 2 : 1
    let button: CGMouseButton = rightClick ? .right : .left
    let downType: CGEventType = rightClick ? .rightMouseDown : .leftMouseDown
    let upType: CGEventType = rightClick ? .rightMouseUp : .leftMouseUp
    for index in 0..<clickCount {
        guard let down = CGEvent(mouseEventSource: source, mouseType: downType, mouseCursorPosition: point, mouseButton: button),
              let up = CGEvent(mouseEventSource: source, mouseType: upType, mouseCursorPosition: point, mouseButton: button) else {
            throw HelperError.inputFailed("Failed to create click event")
        }
        down.setIntegerValueField(.mouseEventClickState, value: Int64(index + 1))
        up.setIntegerValueField(.mouseEventClickState, value: Int64(index + 1))
        if let registeredApp {
            try requireRegisteredPointerHit(point, command: registeredApp)
        }
        // The HID fallback uses the verified on-screen hit, including apps
        // that do not respond to an event posted directly to their process.
        postMouseEvent(down, pid: registeredApp == nil ? pid : nil)
        usleep(18_000)
        postMouseEvent(up, pid: registeredApp == nil ? pid : nil)
        if registeredApp != nil {
            rememberInputAuthorization(for: pid, windowNumber: windowNumber)
        }
        if index < clickCount - 1 {
            usleep(35_000)
        }
    }
}

private func pointBelongsToFocusedWindow(_ point: CGPoint, pid: pid_t, windowNumber: UInt32) -> Bool {
    guard hasExactFocusedAppKeyWindow(pid: pid, windowNumber: windowNumber),
          let window = exactAXWindow(pid: pid, windowNumber: windowNumber),
          let frame = copyAXFrame(window) else { return false }
    return frame.contains(point)
}

private func accessibilityHitIsInWindow(_ point: CGPoint, pid: pid_t, windowNumber: UInt32) -> Bool {
    var hit: AXUIElement?
    var owner: pid_t = 0
    return AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &hit) == .success
        && hit.map {
            AXUIElementGetPid($0, &owner) == .success && owner == pid &&
                copyAXWindowNumber($0) == windowNumber
        } == true
}

private func requireRegisteredPointerHit(_ point: CGPoint, command: InputCommand) throws {
    guard let pid = command.pid, let windowNumber = command.windowNumber,
          pointBelongsToFocusedWindow(point, pid: pid, windowNumber: windowNumber),
          accessibilityHitIsInWindow(point, pid: pid, windowNumber: windowNumber) else {
        throw HelperError.inputFailed("The registered app window no longer owns the pointer position")
    }
}

private func dragMouse(from start: CGPoint, to end: CGPoint, command: InputCommand) throws {
    let source = try inputEventSource()
    let registered = command.appId != nil
    let pid = registered ? nil : command.pid
    if registered {
        try focusExactAppWindow(command)
        try requireRegisteredPointerHit(end, command: command)
        try requireRegisteredPointerHit(start, command: command)
    }
    if let pid, pid > 0 {
        try postMouseMove(start, source, pid: pid)
    } else {
        try moveMouse(start, source)
    }
    usleep(20_000)
    guard let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: start, mouseButton: .left),
          let up = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: end, mouseButton: .left) else {
        throw HelperError.inputFailed("Failed to create drag event")
    }
    if registered { try requireRegisteredPointerHit(start, command: command) }
    down.setIntegerValueField(.mouseEventClickState, value: 1)
    up.setIntegerValueField(.mouseEventClickState, value: 1)
    var lastPoint = start
    postMouseEvent(down, pid: pid)
    defer {
        up.location = lastPoint
        postMouseEvent(up, pid: pid)
    }
    usleep(35_000)

    let distance = hypot(end.x - start.x, end.y - start.y)
    let steps = max(4, min(24, Int(distance / 24.0)))
    for step in 1...steps {
        let progress = CGFloat(step) / CGFloat(steps)
        let point = CGPoint(
            x: start.x + ((end.x - start.x) * progress),
            y: start.y + ((end.y - start.y) * progress)
        )
        guard let drag = CGEvent(mouseEventSource: source, mouseType: .leftMouseDragged, mouseCursorPosition: point, mouseButton: .left) else {
            throw HelperError.inputFailed("Failed to create drag event")
        }
        if registered { try requireRegisteredPointerHit(point, command: command) }
        drag.setIntegerValueField(.mouseEventClickState, value: 1)
        postMouseEvent(drag, pid: pid)
        lastPoint = point
        usleep(12_000)
    }
}

private func postMouseButton(
    _ point: CGPoint,
    clickType: String?,
    down: Bool,
    pid: Int32? = nil,
    moveFirst: Bool? = nil
) throws {
    let source = try inputEventSource()
    // Never warp the cursor before a leftover mouseUp. A recovery let-go from a
    // later click would move the still-held resize to the new cursor and shrink it.
    let shouldMoveFirst = moveFirst ?? down
    if shouldMoveFirst {
        if let pid = pid, pid > 0 {
            try postMouseMove(point, source, pid: pid)
        } else {
            try moveMouse(point, source)
        }
    }
    let rightClick = isRightClickType(clickType)
    let button: CGMouseButton = rightClick ? .right : .left
    let eventType: CGEventType
    if rightClick {
        eventType = down ? .rightMouseDown : .rightMouseUp
    } else {
        eventType = down ? .leftMouseDown : .leftMouseUp
    }
    guard let event = CGEvent(mouseEventSource: source, mouseType: eventType, mouseCursorPosition: point, mouseButton: button) else {
        throw HelperError.inputFailed("Failed to create mouse button event")
    }
    event.setIntegerValueField(.mouseEventClickState, value: 1)
    postMouseEvent(event, pid: pid)
}

private func postMouseDragMove(_ point: CGPoint, clickType: String?, pid: Int32? = nil) throws {
    let source = try inputEventSource()
    let rightClick = clickType == "right"
    let button: CGMouseButton = rightClick ? .right : .left
    let eventType: CGEventType = rightClick ? .rightMouseDragged : .leftMouseDragged
    guard let event = CGEvent(mouseEventSource: source, mouseType: eventType, mouseCursorPosition: point, mouseButton: button) else {
        throw HelperError.inputFailed("Failed to create mouse dragged event")
    }
    event.setIntegerValueField(.mouseEventClickState, value: 1)
    postMouseEvent(event, pid: pid)
}

private func postKeyboardEvent(_ event: CGEvent, pid: Int32?, forceHid: Bool = false) {
    if forceHid {
        event.post(tap: .cghidEventTap)
    } else if let pid = pid, pid > 0 {
        event.postToPid(pid_t(pid))
    } else {
        event.post(tap: .cghidEventTap)
    }
}

// HID delivery is required for secure/native fields, but the previous 8 ms pause on both sides
// of every key capped remote typing at roughly 62 characters per second before video latency.
// A 2 ms phase interval preserves distinct down/up events while keeping fast typing responsive.
private let hidTypingKeyPhaseDelayMicroseconds: useconds_t = 2_000

private let literalTypingCharacterDelayMicroseconds: useconds_t = 2_000

private func typeText(_ text: String, pid: Int32? = nil, forceHid: Bool = false,
                      phaseDelayMicroseconds: useconds_t = hidTypingKeyPhaseDelayMicroseconds) {
    let source = forceHid ? try? inputEventSource() : nil
    for scalar in text.unicodeScalars {
        if forceHid,
           let source,
           let stroke = hardwareKeyStroke(for: String(scalar)) {
            if let down = CGEvent(keyboardEventSource: source, virtualKey: stroke.keyCode, keyDown: true) {
                down.flags = stroke.flags
                postKeyboardEvent(down, pid: nil, forceHid: true)
            }
            usleep(phaseDelayMicroseconds)
            if let up = CGEvent(keyboardEventSource: source, virtualKey: stroke.keyCode, keyDown: false) {
                up.flags = stroke.flags
                postKeyboardEvent(up, pid: nil, forceHid: true)
            }
            usleep(phaseDelayMicroseconds)
            continue
        }
        let characters = Array(String(scalar).utf16)
        characters.withUnsafeBufferPointer { buffer in
            guard let baseAddress = buffer.baseAddress else { return }
            if let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true) {
                // Literal text must not inherit flags from a preceding synthetic chord.
                down.flags = []
                down.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: baseAddress)
                postKeyboardEvent(down, pid: pid, forceHid: forceHid)
            }
            if let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false) {
                up.flags = []
                up.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: baseAddress)
                postKeyboardEvent(up, pid: pid, forceHid: forceHid)
            }
        }
        // Events posted back to back overflow the receiving app's queue and a
        // character is lost about every 52 ("~/.local/bin" arrived as "~/.local/bn"
        // in a Production demo guest on 2026-12-13). Give each one time to land.
        usleep(literalTypingCharacterDelayMicroseconds)
    }
}

// Password delivery has its own admission. Generic app text input must not be
// used for credentials: its focus and recent-click fallbacks are broader.
private func systemPromptPassword(_ command: InputCommand) throws {
    let unavailable = HelperError.inputFailed("Secure system prompt is unavailable or changed")
    var modelSize = 0
    guard sysctlbyname("hw.model", nil, &modelSize, nil, 0) == 0, modelSize > 0 else { throw unavailable }
    var model = [CChar](repeating: 0, count: modelSize)
    guard sysctlbyname("hw.model", &model, &modelSize, nil, 0) == 0,
          String(cString: model).hasPrefix("VirtualMac"),
          let pid = command.pid, pid > 0,
          let windowNumber = command.windowNumber, windowNumber > 0,
          NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == "com.apple.SecurityAgent"
    else { throw unavailable }
    var code: SecCode?
    var requirement: SecRequirement?
    guard SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: pid] as CFDictionary, [], &code) == errSecSuccess,
          let code,
          SecRequirementCreateWithString("anchor apple and identifier com.apple.SecurityAgent" as CFString, [], &requirement) == errSecSuccess,
          let requirement, SecCodeCheckValidity(code, [], requirement) == errSecSuccess else { throw unavailable }
    try ensureInputTrusted()

    func promptFrame() -> CGRect? {
        guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]],
              let window = windows.first(where: {
                  ($0[kCGWindowNumber as String] as? NSNumber)?.uint32Value == windowNumber &&
                  ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid
              }), let bounds = window[kCGWindowBounds as String] as? [String: Any] else { return nil }
        return CGRect(dictionaryRepresentation: bounds as CFDictionary)
    }
    func matchesWindow(_ element: AXUIElement) -> Bool {
        if let number = copyAXWindowNumber(element) { return number == windowNumber && promptFrame() != nil }
        // SecurityAgent can omit its AX window ID. Accept only its sole window
        // whose geometry matches the on-screen CG window supplied by inspection.
        let windows = copyAXElementArrayAttribute(AXUIElementCreateApplication(pid), kAXWindowsAttribute as CFString)
        guard windows.count == 1, let frame = copyAXFrame(windows[0]), let expected = promptFrame() else { return false }
        var current: AXUIElement? = element
        var belongs = false
        for _ in 0..<12 {
            guard let candidate = current else { break }
            if CFEqual(candidate, windows[0]) { belongs = true; break }
            current = copyAXElementAttribute(candidate, kAXParentAttribute as CFString)
        }
        return belongs && abs(frame.minX - expected.minX) <= 2 && abs(frame.minY - expected.minY) <= 2 &&
            abs(frame.width - expected.width) <= 2 && abs(frame.height - expected.height) <= 2
    }
    func requireSecureFocus() throws {
        guard let focused = copyAXElementAttribute(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute as CFString),
              hasSecureTextFieldSubrole(focused) else { throw unavailable }
        var focusedPid: pid_t = 0
        guard AXUIElementGetPid(focused, &focusedPid) == .success, focusedPid == pid,
              matchesWindow(focused) else { throw unavailable }
    }
    try requireSecureFocus()
    let text = try command.text ?? enrolledSystemPromptPassword()
    guard !text.isEmpty, text.utf8.count <= 1024,
          !text.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) else { throw unavailable }
    try requireSecureFocus()
    let source = try inputEventSource()
    // Replace existing bullets rather than appending to a previous attempt.
    for (key, flags): (CGKeyCode, CGEventFlags) in [(0, .maskCommand), (51, [])] {
        try requireSecureFocus()
        guard let down = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: false) else { throw unavailable }
        down.flags = flags; up.flags = flags
        postKeyboardEvent(down, pid: nil, forceHid: true)
        postKeyboardEvent(up, pid: nil, forceHid: true)
    }
    for scalar in text.unicodeScalars {
        try requireSecureFocus()
        typeText(String(scalar), forceHid: true)
    }
    try requireSecureFocus()
}

private func isSecureTextInputTarget(pid: Int32?, windowNumber: UInt32?) -> Bool {
    guard let pid, pid > 0, let windowNumber, windowNumber > 0 else {
        return false
    }
    let systemWide = AXUIElementCreateSystemWide()
    var systemFocusedValue: CFTypeRef?
    if AXUIElementCopyAttributeValue(
        systemWide,
        kAXFocusedUIElementAttribute as CFString,
        &systemFocusedValue
    ) == .success, let systemFocusedValue {
        let focusedElement = systemFocusedValue as! AXUIElement
        if hasSecureTextFieldSubrole(focusedElement) {
            var focusedPid: pid_t = 0
            if AXUIElementGetPid(focusedElement, &focusedPid) == .success, focusedPid > 0 {
                let normalizedFocusedPid = Int32(focusedPid)
                if normalizedFocusedPid == pid,
                   copyAXWindowNumber(focusedElement) == windowNumber,
                   hasRecentInputAuthorization(for: pid, windowNumber: windowNumber) {
                    return true
                }
            }
        }
    }

    // Secure fields cannot be mutated through Accessibility, so delivery must
    // use global HID events. Never infer permission from a process-local
    // focused element: HID goes to the system-focused window, which may now be
    // a different app or a sibling window owned by the same process.
    return false
}

private func isRecentlyAuthorizedFocusedEditableInputTarget(
    pid: Int32?,
    windowNumber: UInt32?
) -> Bool {
    guard let pid, pid > 0,
          let windowNumber,
          windowNumber > 0,
          hasRecentInputAuthorization(for: pid, windowNumber: windowNumber) else {
        return false
    }

    let systemWide = AXUIElementCreateSystemWide()
    var focusedValue: CFTypeRef?
    guard AXUIElementCopyAttributeValue(
        systemWide,
        kAXFocusedUIElementAttribute as CFString,
        &focusedValue
    ) == .success, let focusedValue else {
        return false
    }
    let focusedElement = focusedValue as! AXUIElement
    var focusedPid: pid_t = 0
    guard AXUIElementGetPid(focusedElement, &focusedPid) == .success,
          Int32(focusedPid) == pid,
          isEditableAXElement(focusedElement) else {
        return false
    }
    return copyAXWindowNumber(focusedElement) == windowNumber
}

// Protected SecurityAgent dialogs can own the system-focused secure field while
// NSWorkspace still reports the requesting application as frontmost.
private func isOriginalSecurityAgent(pid: Int32?) -> Bool {
    guard let pid, let app = NSRunningApplication(processIdentifier: pid) else { return false }
    return app.bundleIdentifier == "com.apple.SecurityAgent" &&
        app.executableURL?.path == "/System/Library/Frameworks/Security.framework/Versions/A/MachServices/SecurityAgent.bundle/Contents/MacOS/SecurityAgent"
}

private func isFrontmostExactInputWindow(pid: Int32?, windowNumber: UInt32?) -> Bool {
    guard let pid, pid > 0,
          let windowNumber,
          NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else {
        return false
    }
    let app = AXUIElementCreateApplication(pid)
    var focusedWindowValue: CFTypeRef?
    guard AXUIElementCopyAttributeValue(
        app,
        kAXFocusedWindowAttribute as CFString,
        &focusedWindowValue
    ) == .success, let focusedWindowValue else {
        return false
    }
    return copyAXWindowNumber(focusedWindowValue as! AXUIElement) == windowNumber
}

private func replaceSelectedTextUsingAccessibility(
    _ text: String,
    pid: Int32?,
    windowNumber: UInt32?
) -> Bool {
    guard let pid = pid, pid > 0,
          let windowNumber,
          let window = exactAXWindow(pid: pid, windowNumber: windowNumber) else {
        return false
    }

    let focused = rememberedProcessInputElement(pid: pid, windowNumber: windowNumber)
        ?? editableAXDescendant(from: window)
    guard let focused else {
        return false
    }

    var currentValue: CFTypeRef?
    guard AXUIElementCopyAttributeValue(
        focused,
        kAXValueAttribute as CFString,
        &currentValue
    ) == .success, let currentText = currentValue as? String,
          let selectedRange = copyAXTextRange(focused) else {
        return false
    }

    let replacementRange = NSRange(location: selectedRange.location, length: selectedRange.length)
    let mutableText = NSMutableString(string: currentText)
    guard replacementRange.location >= 0,
          replacementRange.length >= 0,
          NSMaxRange(replacementRange) <= mutableText.length else {
        return false
    }
    mutableText.replaceCharacters(in: replacementRange, with: text)
    let expectedValue = mutableText.copy() as! String
    var expectedRange = CFRange(
        location: selectedRange.location + text.utf16.count,
        length: 0
    )

    var selectedTextSettable = DarwinBoolean(false)
    if AXUIElementIsAttributeSettable(
        focused,
        kAXSelectedTextAttribute as CFString,
        &selectedTextSettable
    ) == .success, selectedTextSettable.boolValue {
        let result = AXUIElementSetAttributeValue(
            focused,
            kAXSelectedTextAttribute as CFString,
            text as CFString
        )
        if result == .success {
            let verified = verifyAXTextMutation(
                pid: pid,
                windowNumber: windowNumber,
                expectedValue: expectedValue,
                expectedRange: expectedRange
            )
            sckLog("Inserted selected text in window \(windowNumber) verified=\(verified)", force: true)
            if verified {
                return true
            }
        }
    }

    var valueSettable = DarwinBoolean(false)
    guard AXUIElementIsAttributeSettable(
        focused,
        kAXValueAttribute as CFString,
        &valueSettable
    ) == .success, valueSettable.boolValue,
          AXUIElementSetAttributeValue(
              focused,
              kAXValueAttribute as CFString,
              expectedValue as CFString
          ) == .success,
          let updatedRangeValue = AXValueCreate(.cfRange, &expectedRange),
          AXUIElementSetAttributeValue(
              focused,
              kAXSelectedTextRangeAttribute as CFString,
              updatedRangeValue
          ) == .success else {
        return false
    }

    let verified = verifyAXTextMutation(
        pid: pid,
        windowNumber: windowNumber,
        expectedValue: expectedValue,
        expectedRange: expectedRange
    )
    sckLog("Replaced accessibility value in window \(windowNumber) verified=\(verified)", force: true)
    return verified
}

private func replaceEntireFocusedTextUsingAccessibility(
    _ text: String,
    pid: Int32?,
    windowNumber: UInt32?
) -> Bool {
    guard let pid = pid, pid > 0,
          let windowNumber, windowNumber > 0 else {
        return false
    }

    let app = AXUIElementCreateApplication(pid)
    var focusedValue: CFTypeRef?
    guard AXUIElementCopyAttributeValue(
        app,
        kAXFocusedUIElementAttribute as CFString,
        &focusedValue
    ) == .success, let focusedValue else {
        return false
    }

    let focused = focusedValue as! AXUIElement
    guard copyAXWindowNumber(focused) == windowNumber,
          isEditableAXElement(focused) else {
        return false
    }

    var currentValue: CFTypeRef?
    guard AXUIElementCopyAttributeValue(
        focused,
        kAXValueAttribute as CFString,
        &currentValue
    ) == .success, let currentText = currentValue as? String else {
        return false
    }

    var fullRange = CFRange(location: 0, length: currentText.utf16.count)
    guard let fullRangeValue = AXValueCreate(.cfRange, &fullRange),
          AXUIElementSetAttributeValue(
              focused,
              kAXSelectedTextRangeAttribute as CFString,
              fullRangeValue
          ) == .success,
          let selectedRange = copyAXTextRange(focused),
          selectedRange.location == 0,
          selectedRange.length == currentText.utf16.count else {
        return false
    }

    rememberProcessInputElement(focused, pid: pid, windowNumber: windowNumber)
    return replaceSelectedTextUsingAccessibility(
        text,
        pid: pid,
        windowNumber: windowNumber
    )
}

private func browserAddressAXDescendant(from window: AXUIElement) -> AXUIElement? {
    guard let windowFrame = copyAXFrame(window) else {
        return nil
    }

    var queue: [(AXUIElement, Int)] = [(window, 0)]
    var best: (element: AXUIElement, score: CGFloat)?
    var visited = 0
    while !queue.isEmpty && visited < 350 {
        let (element, depth) = queue.removeFirst()
        visited += 1

        let role = copyAXStringAttribute(element, kAXRoleAttribute as CFString)
        if role == (kAXTextFieldRole as String), let frame = copyAXFrame(element) {
            let insideTopChrome =
                frame.minX >= windowFrame.minX
                && frame.maxX <= windowFrame.maxX
                && frame.minY >= windowFrame.minY
                && frame.maxY <= windowFrame.minY + 180
                && frame.width >= 200
                && frame.height <= 80
            if insideTopChrome {
                let label = [
                    copyAXStringAttribute(element, kAXDescriptionAttribute as CFString),
                    copyAXStringAttribute(element, kAXTitleAttribute as CFString),
                    copyAXStringAttribute(element, kAXHelpAttribute as CFString),
                ]
                    .compactMap { $0 }
                    .joined(separator: " ")
                    .lowercased()
                let semanticBonus =
                    label.contains("address") || label.contains("search") || label.contains("location")
                    ? CGFloat(10_000)
                    : CGFloat(0)
                let score = semanticBonus + frame.width - abs(frame.minY - windowFrame.minY)
                if best == nil || score > best!.score {
                    best = (element, score)
                }
            }
        }

        guard depth < 10 else { continue }
        for child in copyAXElementArrayAttribute(element, kAXChildrenAttribute as CFString) {
            queue.append((child, depth + 1))
        }
    }
    return best?.element
}

private func replaceBrowserAddressUsingAccessibility(
    _ text: String,
    pid: Int32?,
    windowNumber: UInt32?
) -> Bool {
    guard let pid = pid, pid > 0,
          let windowNumber, windowNumber > 0,
          let window = exactAXWindow(pid: pid, windowNumber: windowNumber),
          let addressField = browserAddressAXDescendant(from: window) else {
        return false
    }

    _ = AXUIElementSetAttributeValue(
        addressField,
        kAXFocusedAttribute as CFString,
        kCFBooleanTrue
    )

    var currentValue: CFTypeRef?
    guard AXUIElementCopyAttributeValue(
        addressField,
        kAXValueAttribute as CFString,
        &currentValue
    ) == .success, let currentText = currentValue as? String else {
        return false
    }

    var fullRange = CFRange(location: 0, length: currentText.utf16.count)
    guard let fullRangeValue = AXValueCreate(.cfRange, &fullRange),
          AXUIElementSetAttributeValue(
              addressField,
              kAXSelectedTextRangeAttribute as CFString,
              fullRangeValue
          ) == .success else {
        return false
    }

    rememberProcessInputElement(addressField, pid: pid, windowNumber: windowNumber)
    let verified = replaceSelectedTextUsingAccessibility(
        text,
        pid: pid,
        windowNumber: windowNumber
    )
    sckLog("Replaced browser address in window \(windowNumber) verified=\(verified)", force: true)
    return verified
}

private func keyCodeFor(_ rawKey: String) -> CGKeyCode? {
    let key = rawKey.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let map: [String: CGKeyCode] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5,
        "z": 6, "x": 7, "c": 8, "v": 9, "b": 11,
        "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
        "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23,
        "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29,
        "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35,
        "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42,
        ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "`": 50,
        "enter": 36, "return": 36, "tab": 48, "escape": 53, "esc": 53,
        "backspace": 51, "delete": 117, "forwarddelete": 117,
        "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
        "up": 126, "arrowup": 126, "down": 125, "arrowdown": 125,
        "left": 123, "arrowleft": 123, "right": 124, "arrowright": 124,
        "space": 49, " ": 49,
        "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97,
        "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
        "command": 55, "cmd": 55, "shift": 56, "option": 58, "alt": 58,
        "control": 59, "ctrl": 59, "right_shift": 60, "right_option": 61,
        "right_alt": 61, "right_control": 62
    ]
    if let mapped = map[key] {
        return mapped
    }
    if key.count == 1 {
        return nil
    }
    return nil
}

private func hardwareKeyStroke(for rawCharacter: String) -> (keyCode: CGKeyCode, flags: CGEventFlags)? {
    guard rawCharacter.count == 1 else { return nil }
    let shiftedCharacters: [String: String] = [
        "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6",
        "&": "7", "*": "8", "(": "9", ")": "0", "_": "-", "+": "=",
        "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'",
        "<": ",", ">": ".", "?": "/", "~": "`"
    ]
    if let base = shiftedCharacters[rawCharacter], let code = keyCodeFor(base) {
        return (code, .maskShift)
    }
    let lowercase = rawCharacter.lowercased()
    guard let code = keyCodeFor(lowercase) else { return nil }
    let needsShift = rawCharacter != lowercase
    return (code, needsShift ? .maskShift : [])
}

private func flagsFor(_ modifiers: InputModifiers?) -> CGEventFlags {
    var raw: UInt64 = 0
    if modifiers?.shift == true { raw |= CGEventFlags.maskShift.rawValue }
    if modifiers?.control == true { raw |= CGEventFlags.maskControl.rawValue }
    if modifiers?.option == true { raw |= CGEventFlags.maskAlternate.rawValue }
    if modifiers?.command == true { raw |= CGEventFlags.maskCommand.rawValue }
    return CGEventFlags(rawValue: raw)
}

private func modifierKeyCodes(_ modifiers: InputModifiers?) -> [CGKeyCode] {
    var codes: [CGKeyCode] = []
    if modifiers?.command == true { codes.append(55) }
    if modifiers?.option == true { codes.append(58) }
    if modifiers?.control == true { codes.append(59) }
    if modifiers?.shift == true { codes.append(56) }
    return codes
}

private func postModifierKey(
    _ code: CGKeyCode,
    keyDown: Bool,
    flags: CGEventFlags,
    pid: Int32? = nil,
    forceHid: Bool = false
) throws {
    let source = forceHid ? try inputEventSource() : nil
    guard let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: keyDown) else {
        throw HelperError.inputFailed("Failed to create modifier key event")
    }
    event.flags = flags
    postKeyboardEvent(event, pid: pid, forceHid: forceHid)
}

private func postKey(
    _ key: String,
    keyDown: Bool,
    modifiers: InputModifiers?,
    pid: Int32? = nil,
    forceHid: Bool = false
) throws {
    let source = forceHid ? try inputEventSource() : nil
    let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.count == 1,
       keyCodeFor(trimmed) == nil,
       modifiers == nil || (modifiers?.shift != true && modifiers?.control != true && modifiers?.option != true && modifiers?.command != true) {
        let characters = Array(trimmed.utf16)
        characters.withUnsafeBufferPointer { buffer in
            guard let baseAddress = buffer.baseAddress else { return }
            if let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: keyDown) {
                event.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: baseAddress)
                postKeyboardEvent(event, pid: pid, forceHid: forceHid)
            }
        }
        return
    }

    guard let code = keyCodeFor(trimmed) else {
        if trimmed.count == 1 {
            let characters = Array(trimmed.utf16)
            characters.withUnsafeBufferPointer { buffer in
                guard let baseAddress = buffer.baseAddress else { return }
                if let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: keyDown) {
                    event.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: baseAddress)
                    postKeyboardEvent(event, pid: pid, forceHid: forceHid)
                }
            }
            return
        }
        throw HelperError.inputFailed("Unsupported key: \(key)")
    }
    guard let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: keyDown) else {
        throw HelperError.inputFailed("Failed to create key event")
    }
    event.flags = flagsFor(modifiers)
    postKeyboardEvent(event, pid: pid, forceHid: forceHid)
}

private func pressKey(
    _ key: String,
    modifiers: InputModifiers?,
    pid: Int32? = nil,
    holdMs: Int? = nil,
    forceHid: Bool = false
) throws {
    if key.trimmingCharacters(in: .whitespacesAndNewlines).count == 1,
       keyCodeFor(key) == nil,
       modifiers == nil || (modifiers?.shift != true && modifiers?.control != true && modifiers?.option != true && modifiers?.command != true) {
        typeText(key, pid: pid, forceHid: forceHid)
        return
    }
    let modifierCodes = modifierKeyCodes(modifiers)
    if modifierCodes.isEmpty {
        try postKey(key, keyDown: true, modifiers: modifiers, pid: pid, forceHid: forceHid)
        usleep(useconds_t(max(0, holdMs ?? 18) * 1000))
        try postKey(key, keyDown: false, modifiers: modifiers, pid: pid, forceHid: forceHid)
        return
    }

    let modifierFlags = flagsFor(modifiers)
    for code in modifierCodes {
        try postModifierKey(code, keyDown: true, flags: modifierFlags, pid: pid, forceHid: forceHid)
    }
    usleep(2_000)
    do {
        try postKey(key, keyDown: true, modifiers: modifiers, pid: pid, forceHid: forceHid)
        usleep(useconds_t(max(0, holdMs ?? 18) * 1000))
        try postKey(key, keyDown: false, modifiers: modifiers, pid: pid, forceHid: forceHid)
    } catch {
        for code in modifierCodes.reversed() {
            try? postModifierKey(code, keyDown: false, flags: [], pid: pid, forceHid: forceHid)
        }
        throw error
    }
    usleep(2_000)
    for code in modifierCodes.reversed() {
        try postModifierKey(code, keyDown: false, flags: [], pid: pid, forceHid: forceHid)
    }
}

private func selectAllFocusedText(pid: Int32?) -> Bool {
    guard let pid = pid, pid > 0 else { return false }
    let app = AXUIElementCreateApplication(pid)
    var focusedValue: CFTypeRef?
    guard AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &focusedValue) == .success,
          let focusedValue else {
        return false
    }

    let focused = focusedValue as! AXUIElement
    var textValue: CFTypeRef?
    let valueLength: Int
    if AXUIElementCopyAttributeValue(focused, kAXValueAttribute as CFString, &textValue) == .success,
       let text = textValue as? String {
        valueLength = text.utf16.count
    } else {
        valueLength = Int.max / 2
    }

    var range = CFRange(location: 0, length: valueLength)
    guard let axRange = AXValueCreate(.cfRange, &range) else {
        return false
    }
    return AXUIElementSetAttributeValue(focused, kAXSelectedTextRangeAttribute as CFString, axRange) == .success
}

private struct HeldAppKey {
    let code: CGKeyCode
    let holdId: String
    let modifiers: InputModifiers?
    var expiresAt: TimeInterval
}

private struct HeldAppKeyboard {
    let owner: String
    let pid: Int32
    let processBirth: Date
    let windowNumber: UInt32
    var keys: [CGKeyCode: HeldAppKey]
}

// Native state owns both halves of held input. The stdin reader is serial;
// this lock also serializes its mutations with expiry, EOF and parent exit.
private let heldAppKeyLock = NSLock()
private var heldAppKeyboards: [Int32: HeldAppKeyboard] = [:]
private var retiredAppKeyHolds: [String: TimeInterval] = [:]
private var heldAppKeyClosing = false
private var lastAppKeyReleaseWarning: TimeInterval = 0
private let heldAppKeyLifetime: TimeInterval = 2
private let retiredAppKeyLifetime: TimeInterval = 10
private let maximumHeldAppKeyboards = 16
private let maximumHeldAppKeys = 32
private let maximumAppKeyHoldIds = 512

private func withHeldAppKeyLock<T>(_ operation: () throws -> T) rethrows -> T {
    heldAppKeyLock.lock()
    defer { heldAppKeyLock.unlock() }
    return try operation()
}

private func validHeldAppKeyOwner(_ value: String?) -> String? {
    guard let value, value.utf8.count == 64,
          value.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
        return nil
    }
    return value
}

private func appKeyHoldIdentity(owner: String, holdId: String) -> String {
    return owner + ":" + holdId
}

private func appKeyProcessBirth(_ pid: Int32) -> Date? {
    guard let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated else { return nil }
    return app.launchDate
}

private func isOriginalAppKeyProcess(_ keyboard: HeldAppKeyboard) -> Bool {
    return appKeyProcessBirth(keyboard.pid) == keyboard.processBirth
}

private func ownsExactAppKeyWindow(pid: Int32, windowNumber: UInt32) -> Bool {
    guard let windows = CGWindowListCopyWindowInfo(.optionIncludingWindow, windowNumber) as? [[String: Any]] else { return false }
    return windows.contains { window in
        (window[kCGWindowNumber as String] as? NSNumber)?.uint32Value == windowNumber
            && (window[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid
    }
}

private func hasExactFocusedAppKeyWindow(pid: Int32, windowNumber: UInt32) -> Bool {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return false }
    let app = AXUIElementCreateApplication(pid)
    guard AXUIElementSetMessagingTimeout(app, 0.05) == .success,
          let focused = copyAXElementAttribute(app, kAXFocusedWindowAttribute as CFString),
          AXUIElementSetMessagingTimeout(focused, 0.05) == .success else { return false }
    var focusedNumber: CGWindowID = 0
    return _AXUIElementGetWindow(focused, &focusedNumber) == .success && focusedNumber == windowNumber
        && NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
}

private func focusExactAppWindow(_ command: InputCommand) throws {
    let failure = HelperError.inputFailed("Could not focus the requested app window")
    guard let pid = command.pid, pid > 0,
          let windowNumber = command.windowNumber, windowNumber > 0,
          let appId = command.appId, !appId.isEmpty,
          appId != "com.apple.Passwords", appId != "com.apple.SecurityAgent",
          let running = NSRunningApplication(processIdentifier: pid),
          let launchDate = running.launchDate else { throw failure }

    func isCurrent() -> Bool {
        guard let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated,
              app.launchDate == launchDate, app.bundleIdentifier == appId else { return false }
        return ownsExactAppKeyWindow(pid: pid, windowNumber: windowNumber)
    }

    guard isCurrent() else { throw failure }
    let app = AXUIElementCreateApplication(pid)
    guard AXUIElementSetMessagingTimeout(app, 0.15) == .success else { throw failure }
    let windows = copyAXElementArrayAttribute(app, kAXWindowsAttribute as CFString)
    guard windows.count <= 128 else { throw failure }
    let lookupDeadline = ProcessInfo.processInfo.systemUptime + 1
    for window in windows {
        guard ProcessInfo.processInfo.systemUptime < lookupDeadline else { break }
        var owner: pid_t = 0
        var number: CGWindowID = 0
        guard AXUIElementSetMessagingTimeout(window, 0.15) == .success,
              AXUIElementGetPid(window, &owner) == .success, owner == pid,
              _AXUIElementGetWindow(window, &number) == .success, number == windowNumber else { continue }
        guard isCurrent() else { throw failure }
        if hasExactFocusedAppKeyWindow(pid: pid, windowNumber: windowNumber) { return }
        if running.isHidden {
            _ = running.unhide()
        }
        guard isCurrent() else { throw failure }
        _ = AXUIElementSetAttributeValue(window, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
        _ = AXUIElementPerformAction(window, kAXRaiseAction as CFString)
        guard isCurrent() else { throw failure }
        _ = running.activate(options: [])
        _ = AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
        _ = AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
        _ = AXUIElementSetAttributeValue(app, kAXFocusedWindowAttribute as CFString, window)
        _ = AXUIElementPerformAction(window, kAXRaiseAction as CFString)
        let verifyDeadline = ProcessInfo.processInfo.systemUptime + 1.5
        while ProcessInfo.processInfo.systemUptime < verifyDeadline, isCurrent() {
            if hasExactFocusedAppKeyWindow(pid: pid, windowNumber: windowNumber) { return }
            Thread.sleep(forTimeInterval: 0.025)
        }
        break
    }
    throw failure
}

private func postHeldAppKey(_ key: HeldAppKey, keyboard: HeldAppKeyboard, down: Bool) throws {
    guard isOriginalAppKeyProcess(keyboard) else {
        if down { throw HelperError.inputFailed("The held app key process changed") }
        return
    }
    guard let event = CGEvent(keyboardEventSource: nil, virtualKey: key.code, keyDown: down) else {
        throw HelperError.inputFailed("Failed to create owned app key event")
    }
    event.flags = flagsFor(key.modifiers)
    // Cleanup never resolves a replacement window, focuses an app or uses HID.
    event.postToPid(pid_t(keyboard.pid))
}

// Caller holds heldAppKeyLock. Active keys reserve their future tombstone slot.
private func retireAppKeyHold(_ key: HeldAppKey, owner: String, now: TimeInterval) {
    let identity = appKeyHoldIdentity(owner: owner, holdId: key.holdId)
    retiredAppKeyHolds[identity] = max(retiredAppKeyHolds[identity] ?? 0, now + retiredAppKeyLifetime)
}

private func expireHeldAppKeys(now: TimeInterval) {
    retiredAppKeyHolds = retiredAppKeyHolds.filter { $0.value > now }
    for pid in Array(heldAppKeyboards.keys) {
        guard var keyboard = heldAppKeyboards[pid] else { continue }
        let originalProcess = isOriginalAppKeyProcess(keyboard)
        for code in Array(keyboard.keys.keys) {
            guard let key = keyboard.keys[code], !originalProcess || key.expiresAt <= now else { continue }
            do {
                if originalProcess { try postHeldAppKey(key, keyboard: keyboard, down: false) }
                retireAppKeyHold(key, owner: keyboard.owner, now: now)
                keyboard.keys.removeValue(forKey: code)
            } catch {
                // Keep ownership if a native release could not be emitted; a
                // later tick may retry, but another viewer cannot take it over.
                if now - lastAppKeyReleaseWarning >= 5 {
                    sckLog("Owned app key release is pending", force: true)
                    lastAppKeyReleaseWarning = now
                }
            }
        }
        heldAppKeyboards[pid] = keyboard.keys.isEmpty ? nil : keyboard
    }
}

private func heldAppKeyCount() -> Int {
    return heldAppKeyboards.values.reduce(0) { $0 + $1.keys.count }
}

private func dispatchHeldAppKey(_ command: InputCommand, event: String) throws {
    guard let owner = validHeldAppKeyOwner(command.heldAppKeyOwner),
          let rawHoldId = command.keyHoldId, rawHoldId.utf8.count == 36,
          let holdUuid = UUID(uuidString: rawHoldId),
          let keyName = command.key, !keyName.isEmpty, keyName.utf8.count <= 64,
          command.keyCode == nil, let code = keyCodeFor(keyName),
          command.keyHoldRenew == nil || (command.keyHoldRenew == true && event == "down"),
          command.forceHid != true, command.globalSeatAuthorized != true else {
        throw HelperError.inputFailed("Held keys require an authorized app owner, hold ID and mapped key")
    }
    let holdId = holdUuid.uuidString.lowercased()
    let identity = appKeyHoldIdentity(owner: owner, holdId: holdId)
    let now = ProcessInfo.processInfo.systemUptime
    expireHeldAppKeys(now: now)

    if event == "up" {
        // An up may arrive after the app window or signaling lease disappeared.
        // Its only effect is undoing the exact native mutation already recorded.
        if let pid = heldAppKeyboards.first(where: { $0.value.owner == owner && $0.value.keys.values.contains(where: { $0.holdId == holdId }) })?.key {
            guard var keyboard = heldAppKeyboards[pid], let key = keyboard.keys[code], key.holdId == holdId,
                  command.pid == nil || command.pid == keyboard.pid,
                  command.windowNumber == nil || command.windowNumber == keyboard.windowNumber else {
                throw HelperError.inputFailed("App key release does not match its captured hold")
            }
            try postHeldAppKey(key, keyboard: keyboard, down: false)
            retireAppKeyHold(key, owner: owner, now: now)
            keyboard.keys.removeValue(forKey: code)
            heldAppKeyboards[pid] = keyboard.keys.isEmpty ? nil : keyboard
        } else {
            // Remember an early up too, so a delayed down cannot resurrect it.
            guard retiredAppKeyHolds[identity] != nil || retiredAppKeyHolds.count + heldAppKeyCount() < maximumAppKeyHoldIds else {
                throw HelperError.inputFailed("App key hold history is full")
            }
            retiredAppKeyHolds[identity] = max(retiredAppKeyHolds[identity] ?? 0, now + retiredAppKeyLifetime)
        }
        return
    }

    guard event == "down", !heldAppKeyClosing, retiredAppKeyHolds[identity] == nil,
          let deadline = command.keyHoldDeadlineEpochMs, deadline.isFinite,
          deadline > Date().timeIntervalSince1970 * 1000,
          let pid = command.pid, pid > 0,
          let windowNumber = command.windowNumber, windowNumber > 0,
          let birth = appKeyProcessBirth(pid), ownsExactAppKeyWindow(pid: pid, windowNumber: windowNumber) else {
        throw HelperError.inputFailed("Held key target is unavailable or its hold has ended")
    }
    guard deadline > Date().timeIntervalSince1970 * 1000 else {
        throw HelperError.inputFailed("Held key input expired during native target admission")
    }
    if var keyboard = heldAppKeyboards[pid] {
        guard keyboard.owner == owner, keyboard.processBirth == birth, keyboard.windowNumber == windowNumber else {
            throw HelperError.inputFailed("App input is owned by another active viewer")
        }
        if var key = keyboard.keys[code] {
            guard key.holdId == holdId, key.expiresAt > now else {
                throw HelperError.inputFailed("App key already has another or expired hold")
            }
            if command.keyHoldRenew == true {
                key.expiresAt = now + heldAppKeyLifetime
                keyboard.keys[code] = key
                heldAppKeyboards[pid] = keyboard
            }
            return
        }
    }
    // A renewal cannot recreate an expired/released hold, even after its
    // bounded replay tombstone is pruned. Only an initial down creates state.
    guard command.keyHoldRenew != true,
          heldAppKeyboards[pid] != nil || heldAppKeyboards.count < maximumHeldAppKeyboards,
          heldAppKeyCount() < maximumHeldAppKeys,
          retiredAppKeyHolds.count + heldAppKeyCount() < maximumAppKeyHoldIds,
          !heldAppKeyboards.values.contains(where: { $0.owner == owner && $0.keys.values.contains(where: { $0.holdId == holdId }) }) else {
        throw HelperError.inputFailed("App key ownership or hold history limit reached")
    }
    var keyboard = heldAppKeyboards[pid] ?? HeldAppKeyboard(owner: owner, pid: pid, processBirth: birth, windowNumber: windowNumber, keys: [:])
    let key = HeldAppKey(code: code, holdId: holdId, modifiers: command.modifiers, expiresAt: now + heldAppKeyLifetime)
    try postHeldAppKey(key, keyboard: keyboard, down: true)
    keyboard.keys[code] = key
    heldAppKeyboards[pid] = keyboard
}

private func guardHeldAppInputOwner(_ command: InputCommand) throws {
    if command.heldAppKeyOwner != nil && validHeldAppKeyOwner(command.heldAppKeyOwner) == nil {
        throw HelperError.inputFailed("Invalid app input owner")
    }
    if let key = command.key, key.utf8.count > 64 { throw HelperError.inputFailed("App key name is too large") }
    if (command.pid == nil || command.forceHid == true || command.globalSeatAuthorized == true) && !heldAppKeyboards.isEmpty &&
        ["key", "type", "systemPromptPassword", "replaceText", "replaceBrowserAddress", "gesture"].contains(command.action) {
        throw HelperError.inputFailed("Global keyboard input must wait for owned app keys to be released")
    }
    guard let pid = command.pid, let keyboard = heldAppKeyboards[pid] else { return }
    guard command.heldAppKeyOwner == keyboard.owner, command.windowNumber == keyboard.windowNumber else {
        throw HelperError.inputFailed("App input is owned by another active viewer")
    }
    if command.action == "type" || command.action == "systemPromptPassword" || command.action == "replaceText" || command.action == "replaceBrowserAddress" {
        throw HelperError.inputFailed("Text input must wait for owned app keys to be released")
    }
    if command.action == "key" {
        // Unicode fallback emits virtual key zero, while modified presses may
        // also emit modifier down/up. Neither may clear an already-owned key.
        let code = command.keyCode ?? keyCodeFor(command.key ?? "") ?? 0
        let affectedCodes = [code] + modifierKeyCodes(command.modifiers)
        if affectedCodes.contains(where: { keyboard.keys[$0] != nil }) {
            throw HelperError.inputFailed("A complete press cannot interrupt an owned held key")
        }
    }
}

private func finishOwnedAppKeys() {
    withHeldAppKeyLock {
        heldAppKeyClosing = true
        let now = ProcessInfo.processInfo.systemUptime
        for keyboard in heldAppKeyboards.values {
            for key in keyboard.keys.values {
                do { try postHeldAppKey(key, keyboard: keyboard, down: false) }
                catch { sckLog("Could not emit an owned app key release during helper exit", force: true) }
                retireAppKeyHold(key, owner: keyboard.owner, now: now)
            }
        }
        heldAppKeyboards.removeAll()
    }
}

private func resetInputAfterDisconnect() {
    finishOwnedAppKeys()
    try? releasePointerButtonLatchIfNeeded()
    rememberInputAuthorization(for: nil, windowNumber: nil)
    processInputElementLock.lock()
    processInputElements.removeAll()
    processInputElementLock.unlock()
    withHeldAppKeyLock {
        retiredAppKeyHolds.removeAll()
        heldAppKeyClosing = false
    }
}

private func startHeldAppKeyExpiry() -> DispatchSourceTimer {
    let timer = DispatchSource.makeTimerSource(queue: .global(qos: .userInitiated))
    timer.schedule(deadline: .now() + .milliseconds(100), repeating: .milliseconds(100), leeway: .milliseconds(20))
    timer.setEventHandler {
        withHeldAppKeyLock { expireHeldAppKeys(now: ProcessInfo.processInfo.systemUptime) }
    }
    timer.resume()
    return timer
}

private func sendKeyCommand(_ command: InputCommand) throws {
    guard (command.keyEvent ?? "press").lowercased() == "press" else {
        throw HelperError.inputFailed("Partial key input requires native app ownership")
    }
    let secureTarget = isSecureTextInputTarget(
        pid: command.pid,
        windowNumber: command.windowNumber
    )
    let focusedEditableTarget = isRecentlyAuthorizedFocusedEditableInputTarget(
        pid: command.pid,
        windowNumber: command.windowNumber
    )
    let frontmostExactWindow = isFrontmostExactInputWindow(
        pid: command.pid,
        windowNumber: command.windowNumber
    )
    let recentlyAuthorizedTarget: Bool
    if let pid = command.pid, pid > 0,
       let windowNumber = command.windowNumber, windowNumber > 0 {
        recentlyAuthorizedTarget = hasRecentInputAuthorization(
            for: pid,
            windowNumber: windowNumber
        )
    } else {
        recentlyAuthorizedTarget = false
    }
    let dispatcherAuthorizedTarget = command.clickAuthorized == true
        && command.pid.map { $0 > 0 } == true
        && command.windowNumber.map { $0 > 0 } == true
    let globalSeatAuthorized = command.globalSeatAuthorized == true
        && command.pid == nil
        && command.windowNumber == nil
    let forceHid = command.forceHid == true
        && (globalSeatAuthorized || secureTarget || focusedEditableTarget || frontmostExactWindow || recentlyAuthorizedTarget || dispatcherAuthorizedTarget)
    if forceHid {
        let targetKind = globalSeatAuthorized
            ? "global desktop seat"
            : secureTarget
            ? "secure"
            : focusedEditableTarget
                ? "focused editable"
                : frontmostExactWindow
                    ? "frontmost exact-window"
                    : recentlyAuthorizedTarget ? "recently click-authorized" : "dispatcher click-authorized"
        sckLog("Delivering authorized \(targetKind) key through HID system events", force: true)
    }
    if let keyCode = command.keyCode {
        let flags = flagsFor(command.modifiers)
        let event = (command.keyEvent ?? "press").lowercased()
        func post(_ keyDown: Bool) throws {
            let source = forceHid ? try inputEventSource() : nil
            guard let keyEvent = CGEvent(
                keyboardEventSource: source,
                virtualKey: CGKeyCode(keyCode),
                keyDown: keyDown
            ) else {
                throw HelperError.inputFailed("Failed to create key event")
            }
            keyEvent.flags = flags
            postKeyboardEvent(keyEvent, pid: command.pid, forceHid: forceHid)
        }
        switch event {
        case "down":
            try post(true)
        case "up":
            try post(false)
        case "press":
            try post(true)
            usleep(useconds_t(max(0, command.holdMs ?? 18) * 1000))
            try post(false)
        default:
            throw HelperError.inputFailed("Unsupported key event: \(event)")
        }
        return
    }

    let key = command.key ?? ""
    let event = (command.keyEvent ?? "press").lowercased()
    if event == "press",
       key.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "a",
       command.modifiers?.command == true,
       selectAllFocusedText(pid: command.pid) {
        return
    }
    switch event {
    case "down":
        try postKey(
            key,
            keyDown: true,
            modifiers: command.modifiers,
            pid: command.pid,
            forceHid: forceHid
        )
    case "up":
        try postKey(
            key,
            keyDown: false,
            modifiers: command.modifiers,
            pid: command.pid,
            forceHid: forceHid
        )
    case "press":
        try pressKey(
            key,
            modifiers: command.modifiers,
            pid: command.pid,
            holdMs: command.holdMs,
            forceHid: forceHid
        )
    default:
        throw HelperError.inputFailed("Unsupported key event: \(event)")
    }
}

private func scrollInput(_ command: InputCommand) throws {
    let source = try inputEventSource()
    let registered = command.appId != nil
    if registered {
        let point = try requiredInputPoint(command.x, command.y)
        try focusExactAppWindow(command)
        try requireRegisteredPointerHit(point, command: command)
        try moveMouse(point, source)
        try requireRegisteredPointerHit(point, command: command)
    } else if command.pid == nil, let x = command.x, let y = command.y {
        try moveMouse(CGPoint(x: x, y: y), source)
    }
    let vertical = Int32(max(-2000, min(2000, -(command.deltaY ?? 0))))
    let horizontal = Int32(max(-2000, min(2000, -(command.deltaX ?? 0))))
    guard let event = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: vertical, wheel2: horizontal, wheel3: 0) else {
        throw HelperError.inputFailed("Failed to create scroll event")
    }
    if let x = command.x, let y = command.y {
        event.location = CGPoint(x: x, y: y)
    }
    postMouseEvent(event, pid: registered ? nil : command.pid)
}

private func touchpadExpandInput(_ command: InputCommand) throws {
    let source = try inputEventSource()
    let point = try requiredInputPoint(command.x, command.y)
    try moveMouse(point, source)
    let timestamp = ProcessInfo.processInfo.systemUptime
    guard let smartEvent = NSEvent.otherEvent(
        with: .smartMagnify,
        location: point,
        modifierFlags: [],
        timestamp: timestamp,
        windowNumber: 0,
        context: nil,
        subtype: 0,
        data1: 0,
        data2: 0
    ) else {
        throw HelperError.inputFailed("Failed to create smart magnify event")
    }
    guard let event = smartEvent.cgEvent else {
        throw HelperError.inputFailed("Failed to convert smart magnify event")
    }
    event.post(tap: .cghidEventTap)
}

private func gestureInput(_ command: InputCommand) throws {
    switch (command.gestureType ?? "").lowercased() {
    case "touchpad_expand":
        try touchpadExpandInput(command)
    case "show_desktop":
        try pressKey("f11", modifiers: nil)
    default:
        throw HelperError.inputFailed("Unsupported gesture: \(command.gestureType ?? "")")
    }
}

private func dispatchInput(_ command: InputCommand) throws {
    let event = (command.keyEvent ?? "press").lowercased()
    if command.action == "key", event == "down" || event == "up" {
        if event == "down" {
            guard let deadline = command.keyHoldDeadlineEpochMs, deadline.isFinite,
                  deadline > Date().timeIntervalSince1970 * 1000 else {
                throw HelperError.inputFailed("Held key input expired before native target admission")
            }
            try ensureInputTrusted()
            // AX can wait on an unresponsive app. Keep this bounded admission
            // outside the ownership lock so native expiry/exit can release keys.
            guard let pid = command.pid, pid > 0, let window = command.windowNumber, window > 0,
                  hasExactFocusedAppKeyWindow(pid: pid, windowNumber: window) else {
                throw HelperError.inputFailed("Held keys require the exact focused app window")
            }
        }
        try withHeldAppKeyLock { try dispatchHeldAppKey(command, event: event) }
        return
    }
    if command.keyHoldId != nil { throw HelperError.inputFailed("A hold ID requires an owned app down/up event") }
    try withHeldAppKeyLock {
        expireHeldAppKeys(now: ProcessInfo.processInfo.systemUptime)
        try guardHeldAppInputOwner(command)
    }
    if command.action != "systemPromptPassword" { try ensureInputTrusted() }
    // A registered peripheral sends keyboard input to its exact admitted
    // window. A previous click cannot authorize typing into the current
    // foreground after focus has moved to another application.
    if command.appId != nil && (command.action == "type" || command.action == "key") {
        try focusExactAppWindow(command)
    }
    switch command.action {
    case "focusWindow":
        try focusExactAppWindow(command)
    case "move":
        try releasePointerButtonLatchIfNeeded()
        let point = try requiredInputPoint(command.x, command.y)
        let source = try inputEventSource()
        if let pid = command.pid, pid > 0 {
            try postMouseMove(point, source, pid: pid)
        } else {
            try moveMouse(point, source)
        }
    case "mouseDown":
        try releasePointerButtonLatchIfNeeded()
        let point = try requiredInputPoint(command.x, command.y)
        try postMouseButton(point, clickType: command.clickType, down: true, pid: command.pid)
        notePointerButtonLatch(point: point, clickType: command.clickType, pid: command.pid)
    case "mouseDrag":
        let point = try requiredInputPoint(command.x, command.y)
        if currentPointerButtonLatch() == nil {
            // A coalesced mouseDrag can outrun mouseUp. Keep the cursor following
            // as a plain move instead of dragging a button that is already up.
            let source = try inputEventSource()
            if let pid = command.pid, pid > 0 {
                try postMouseMove(point, source, pid: command.pid)
            } else {
                try moveMouse(point, source)
            }
            break
        }
        try postMouseDragMove(point, clickType: command.clickType, pid: command.pid)
        notePointerButtonLatch(point: point, clickType: command.clickType, pid: command.pid)
    case "mouseUp":
        if let latch = takePointerButtonLatch() {
            // Ignore the incoming let-go point. A later click/hover recovery uses
            // the current cursor and would shrink a completed resize into it.
            try postMouseButton(
                latch.point,
                clickType: latch.clickType,
                down: false,
                pid: latch.pid,
                moveFirst: false
            )
        } else {
            try postMouseButton(
                requiredInputPoint(command.x, command.y),
                clickType: command.clickType,
                down: false,
                pid: command.pid,
                moveFirst: false
            )
        }
    case "click":
        try releasePointerButtonLatchIfNeeded()
        try clickMouse(
            requiredInputPoint(command.x, command.y),
            clickType: command.clickType,
            pid: command.pid,
            windowNumber: command.windowNumber,
            forceHid: command.forceHid == true,
            registeredApp: command.appId == nil ? nil : command
        )
    case "drag":
        try releasePointerButtonLatchIfNeeded()
        try dragMouse(from: requiredInputPoint(command.fromX, command.fromY), to: requiredInputPoint(command.toX, command.toY), command: command)
    case "scroll":
        try scrollInput(command)
    case "gesture":
        try gestureInput(command)
    case "systemPromptPassword":
        guard withHeldAppKeyLock({ heldAppKeyboards.isEmpty }) else {
            throw HelperError.inputFailed("Secure text input must wait for owned app keys to be released")
        }
        try systemPromptPassword(command)
    case "type":
        let text = command.text ?? ""
        if command.credentialInput == true {
            // Passwords never use background AX replacement or broad HID fallbacks.
            // Recheck the exact globally focused secure field before each key event.
            let passwordInputGuard: (() throws -> Void)?
            if let pid = command.pid, let windowNumber = command.windowNumber,
                NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == "com.apple.Passwords" {
                passwordInputGuard = try ProtectedSystemPrompt.passwordInputGuard(pid: pid, windowNumber: windowNumber)
            } else {
                passwordInputGuard = nil
            }
            func requireCredentialTarget() throws {
                if let passwordInputGuard {
                    try passwordInputGuard()
                    return
                }
                guard command.pid != nil, command.windowNumber != nil,
                      isSecureTextInputTarget(pid: command.pid, windowNumber: command.windowNumber),
                      (isFrontmostExactInputWindow(pid: command.pid, windowNumber: command.windowNumber) ||
                       isOriginalSecurityAgent(pid: command.pid)) else {
                    throw HelperError.inputFailed("Credential delivery requires the exact focused secure field")
                }
            }
            try requireCredentialTarget()
            let selectAll = InputModifiers(shift: false, control: false, option: false, command: true)
            try pressKey("a", modifiers: selectAll, holdMs: 18, forceHid: true)
            // Secure fields can drop rapid synthetic events under host pressure.
            // Keep the ordinary typing rate, but pace this guarded credential path.
            usleep(20_000)
            for scalar in text.unicodeScalars {
                try requireCredentialTarget()
                typeText(String(scalar), forceHid: true, phaseDelayMicroseconds: 20_000)
            }
            if command.pressEnter == true {
                try requireCredentialTarget()
                try pressKey("return", modifiers: nil, holdMs: 18, forceHid: true)
            }
            break
        }
        let secureTarget = isSecureTextInputTarget(
            pid: command.pid,
            windowNumber: command.windowNumber
        )
        let focusedEditableTarget = isRecentlyAuthorizedFocusedEditableInputTarget(
            pid: command.pid,
            windowNumber: command.windowNumber
        )
        let frontmostExactWindow = isFrontmostExactInputWindow(
            pid: command.pid,
            windowNumber: command.windowNumber
        )
        let recentlyAuthorizedTarget: Bool
        if let pid = command.pid, pid > 0,
           let windowNumber = command.windowNumber, windowNumber > 0 {
            recentlyAuthorizedTarget = hasRecentInputAuthorization(
                for: pid,
                windowNumber: windowNumber
            )
        } else {
            recentlyAuthorizedTarget = false
        }
        let dispatcherAuthorizedTarget = command.clickAuthorized == true
            && command.pid.map { $0 > 0 } == true
            && command.windowNumber.map { $0 > 0 } == true
        let globalSeatAuthorized = command.globalSeatAuthorized == true
            && command.pid == nil
            && command.windowNumber == nil
        let forceHid = command.forceHid == true
            && (globalSeatAuthorized || secureTarget || focusedEditableTarget || frontmostExactWindow || recentlyAuthorizedTarget || dispatcherAuthorizedTarget)
        if forceHid {
            let targetKind = globalSeatAuthorized
                ? "global desktop seat"
                : secureTarget
                ? "secure"
                : focusedEditableTarget
                    ? "focused editable"
                    : frontmostExactWindow
                        ? "frontmost exact-window"
                        : recentlyAuthorizedTarget ? "recently click-authorized" : "dispatcher click-authorized"
            sckLog("Delivering authorized \(targetKind) text through HID system events", force: true)
            typeText(text, forceHid: true)
            break
        }
        if let pid = command.pid, pid > 0 {
            if replaceSelectedTextUsingAccessibility(
                text,
                pid: pid,
                windowNumber: command.windowNumber
            ) {
                return
            }
            throw HelperError.inputFailed(
                "Background text delivery was not verified for window \(command.windowNumber.map(String.init) ?? "unknown")"
            )
        } else {
            typeText(text)
        }
    case "replaceText":
        let text = command.text ?? ""
        guard replaceEntireFocusedTextUsingAccessibility(
            text,
            pid: command.pid,
            windowNumber: command.windowNumber
        ) else {
            throw HelperError.inputFailed(
                "Exact-window text replacement was not verified for window \(command.windowNumber.map(String.init) ?? "unknown")"
            )
        }
        if command.pressEnter == true {
            try postKey(
                "enter",
                keyDown: true,
                modifiers: nil,
                pid: command.pid
            )
            try postKey(
                "enter",
                keyDown: false,
                modifiers: nil,
                pid: command.pid
            )
        }
    case "replaceBrowserAddress":
        let text = command.text ?? ""
        guard replaceBrowserAddressUsingAccessibility(
            text,
            pid: command.pid,
            windowNumber: command.windowNumber
        ) else {
            throw HelperError.inputFailed(
                "Browser address replacement was not verified for window \(command.windowNumber.map(String.init) ?? "unknown")"
            )
        }
        if command.pressEnter == true {
            try postKey("enter", keyDown: true, modifiers: nil, pid: command.pid)
            try postKey("enter", keyDown: false, modifiers: nil, pid: command.pid)
        }
    case "key":
        try sendKeyCommand(command)
    default:
        throw HelperError.inputFailed("Unsupported input action: \(command.action)")
    }
}

@available(macOS 13.0, *)
final class FrameCollector: NSObject, SCStreamOutput {
    private var continuation: CheckedContinuation<CapturePayload, Error>?
    private var timeoutTask: DispatchWorkItem?
    private let queue = DispatchQueue(label: "ai.aglit.screen-capture-helper.frames")
    private let timeoutMs: Int
    // Reuse CIContext so we avoid paying GPU pipeline warmup cost on the first frame
    private let ciContext = CIContext(options: nil)

    init(timeoutMs: Int) {
        self.timeoutMs = timeoutMs
    }

    func awaitFirstFrame() async throws -> CapturePayload {
        try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation

            let workItem = DispatchWorkItem { [weak self] in
                guard let strongSelf = self else { return }
                strongSelf.continuation?.resume(throwing: HelperError.timeout)
                strongSelf.continuation = nil
            }

            DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: workItem)
            timeoutTask = workItem
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, let continuation = continuation else {
            return
        }

        guard let imageBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
            return
        }

        CVPixelBufferLockBaseAddress(imageBuffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(imageBuffer, .readOnly) }

        if isLikelyBlackFrame(imageBuffer) {
            return
        }

        let ciImage = CIImage(cvPixelBuffer: imageBuffer)
        let rect = CGRect(origin: .zero, size: ciImage.extent.size)

        guard let cgImage = ciContext.createCGImage(ciImage, from: rect) else {
            continuation.resume(throwing: HelperError.captureFailed("Failed to convert frame to CGImage"))
            self.continuation = nil
            return
        }

        let bitmap = NSBitmapImageRep(cgImage: cgImage)
        guard let pngData = bitmap.representation(using: .png, properties: [:]) else {
            continuation.resume(throwing: HelperError.captureFailed("Failed to encode PNG"))
            self.continuation = nil
            return
        }

        timeoutTask?.cancel()
        timeoutTask = nil
        self.continuation = nil

        let payload = CapturePayload(
            data: pngData,
            width: Int(rect.width),
            height: Int(rect.height),
            windowStatus: nil // Status is set at the capture level
        )
        continuation.resume(returning: payload)
    }

    /// Check if a pixel buffer is likely a black/empty frame by sampling pixels.
    private func isLikelyBlackFrame(_ pixelBuffer: CVPixelBuffer) -> Bool {
        let width = CVPixelBufferGetWidth(pixelBuffer)
        let height = CVPixelBufferGetHeight(pixelBuffer)
        let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)

        guard let baseAddress = CVPixelBufferGetBaseAddress(pixelBuffer) else {
            return false
        }

        let samplePoints: [(Int, Int)] = [
            (width / 4, height / 4),
            (width / 2, height / 4),
            (3 * width / 4, height / 4),
            (width / 4, height / 2),
            (width / 2, height / 2),
            (3 * width / 4, height / 2),
            (width / 4, 3 * height / 4),
            (width / 2, 3 * height / 4),
            (3 * width / 4, 3 * height / 4),
        ]

        let brightnessThreshold: UInt8 = 10

        for (x, y) in samplePoints {
            guard x >= 0 && x < width && y >= 0 && y < height else { continue }

            let offset = y * bytesPerRow + x * 4
            let pixel = baseAddress.advanced(by: offset)
            let b = pixel.load(fromByteOffset: 0, as: UInt8.self)
            let g = pixel.load(fromByteOffset: 1, as: UInt8.self)
            let r = pixel.load(fromByteOffset: 2, as: UInt8.self)

            if r > brightnessThreshold || g > brightnessThreshold || b > brightnessThreshold {
                return false
            }
        }

        return true
    }
}

@available(macOS 13.0, *)
final class StreamFrameCollector: NSObject, SCStreamOutput {
    private struct PendingRequest {
        let id: UUID
        let continuation: CheckedContinuation<CapturePayload, Error>
        let timer: DispatchSourceTimer
    }

    private var pendingOrder: [UUID] = []
    private var pending: [UUID: PendingRequest] = [:]
    private let queue = DispatchQueue(label: "ai.aglit.screen-capture-helper.stream-collector")
    private let processingQueue = DispatchQueue(label: "ai.aglit.screen-capture-helper.stream-processing")
    private let ciContext = CIContext(options: nil)

    func nextFrame(timeoutMs: Int) async throws -> CapturePayload {
        return try await withCheckedThrowingContinuation { continuation in
            let id = UUID()
            queue.async {
                let timer = DispatchSource.makeTimerSource(queue: self.queue)
                timer.schedule(deadline: .now() + .milliseconds(max(500, timeoutMs)))
                timer.setEventHandler { [weak self] in
                    guard let self = self else { return }
                    if let pending = self.pending.removeValue(forKey: id) {
                        self.pendingOrder.removeAll { $0 == id }
                        pending.continuation.resume(throwing: HelperError.timeout)
                    }
                }
                let wrapper = PendingRequest(id: id, continuation: continuation, timer: timer)
                self.pending[id] = wrapper
                self.pendingOrder.append(id)
                timer.resume()
            }
        }
    }

    func cancelAll(with error: Error) {
        queue.async {
            for pending in self.pending.values {
                pending.timer.cancel()
                pending.continuation.resume(throwing: error)
            }
            self.pending.removeAll()
            self.pendingOrder.removeAll()
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen else {
            return
        }
        let hasPendingRequest = queue.sync {
            !self.pendingOrder.isEmpty
        }
        guard hasPendingRequest else {
            return
        }
        processingQueue.async {
            let pendingRequestStillExists = self.queue.sync {
                !self.pendingOrder.isEmpty
            }
            guard pendingRequestStillExists else {
                return
            }
            guard let payload = self.convert(sampleBuffer: sampleBuffer) else {
                return
            }
            self.queue.async {
                if let firstId = self.pendingOrder.first,
                   let pending = self.pending.removeValue(forKey: firstId) {
                    self.pendingOrder.removeFirst()
                    pending.timer.cancel()
                    pending.continuation.resume(returning: payload)
                }
            }
        }
    }

    private func convert(sampleBuffer: CMSampleBuffer) -> CapturePayload? {
        guard let imageBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
            return nil
        }

        CVPixelBufferLockBaseAddress(imageBuffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(imageBuffer, .readOnly) }

        if isLikelyBlackFrame(imageBuffer) {
            return nil
        }

        let ciImage = CIImage(cvPixelBuffer: imageBuffer)
        let rect = CGRect(origin: .zero, size: ciImage.extent.size)

        guard let cgImage = ciContext.createCGImage(ciImage, from: rect) else {
            return nil
        }

        let bitmap = NSBitmapImageRep(cgImage: cgImage)
        guard let pngData = bitmap.representation(using: .png, properties: [:]) else {
            return nil
        }

        return CapturePayload(
            data: pngData,
            width: Int(rect.width),
            height: Int(rect.height),
            windowStatus: nil // Status is set at the capture level
        )
    }

    /// Check if a pixel buffer is likely a black/empty frame by sampling pixels.
    /// Returns true if the frame appears to be all black (R=G=B=0 for sampled pixels).
    private func isLikelyBlackFrame(_ pixelBuffer: CVPixelBuffer) -> Bool {
        let width = CVPixelBufferGetWidth(pixelBuffer)
        let height = CVPixelBufferGetHeight(pixelBuffer)
        let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)

        guard let baseAddress = CVPixelBufferGetBaseAddress(pixelBuffer) else {
            return false
        }

        // Sample pixels at various positions to detect black frames
        // We check a grid of points to avoid edge cases (window borders, etc.)
        let samplePoints: [(Int, Int)] = [
            (width / 4, height / 4),
            (width / 2, height / 4),
            (3 * width / 4, height / 4),
            (width / 4, height / 2),
            (width / 2, height / 2),
            (3 * width / 4, height / 2),
            (width / 4, 3 * height / 4),
            (width / 2, 3 * height / 4),
            (3 * width / 4, 3 * height / 4),
        ]

        // Threshold for considering a pixel "not black" (allows for slight variations)
        let brightnessThreshold: UInt8 = 10

        for (x, y) in samplePoints {
            guard x >= 0 && x < width && y >= 0 && y < height else { continue }

            // ScreenCaptureKit typically outputs BGRA format
            let offset = y * bytesPerRow + x * 4
            let pixel = baseAddress.advanced(by: offset)
            let b = pixel.load(fromByteOffset: 0, as: UInt8.self)
            let g = pixel.load(fromByteOffset: 1, as: UInt8.self)
            let r = pixel.load(fromByteOffset: 2, as: UInt8.self)

            // If any sampled pixel has color above threshold, frame has content
            if r > brightnessThreshold || g > brightnessThreshold || b > brightnessThreshold {
                return false
            }
        }

        // All sampled pixels were black - likely a black frame
        return true
    }
}

@available(macOS 13.0, *)
final class StreamSession {
    let key: String
    let target: CaptureCommand.Target
    let stream: SCStream
    let collector: StreamFrameCollector
    private var windowStatus: String? // Track current window visibility status

    init(key: String, target: CaptureCommand.Target, stream: SCStream, collector: StreamFrameCollector, initialWindowStatus: String? = nil) {
        self.key = key
        self.target = target
        self.stream = stream
        self.collector = collector
        self.windowStatus = initialWindowStatus
    }

    func nextFrame(timeoutMs: Int) async throws -> CapturePayload {
        var payload = try await collector.nextFrame(timeoutMs: timeoutMs)
        // Apply the tracked window status to the payload
        payload = CapturePayload(
            data: payload.data,
            width: payload.width,
            height: payload.height,
            windowStatus: windowStatus
        )
        return payload
    }

    /// Update window status (called when window visibility changes)
    func updateWindowStatus(_ status: String?) {
        windowStatus = status
    }

    func stop() async {
        do {
            try await stream.stopCapture()
        } catch {
            // ignore errors during shutdown
        }
        do {
            try stream.removeStreamOutput(collector, type: .screen)
        } catch {
            // ignore cleanup errors
        }
        collector.cancelAll(with: HelperError.captureFailed("Stream stopped"))
    }
}

struct CapturePayload {
    let data: Data
    let width: Int
    let height: Int
    let windowStatus: String? // "visible", "minimized", "off_screen"
}

@available(macOS 13.0, *)
final class ScreenCaptureHelper {
    private let decoder = JSONDecoder()
    private let encoder = JSONEncoder()
    private let output: FileHandle
    private let serviceRole: CaptureService.Role?

    init(output: FileHandle = .standardOutput, serviceRole: CaptureService.Role? = nil) {
        self.output = output
        self.serviceRole = serviceRole
        encoder.outputFormatting = [.withoutEscapingSlashes]
    }
    private var streamSessions: [String: StreamSession] = [:]
    private var systemAudioSession: SystemAudioCapture?
    private let streamSessionsQueue = DispatchQueue(label: "ai.aglit.screen-capture-helper.stream-sessions", attributes: .concurrent)
    private var cachedContent: SCShareableContent?
    private var contentCacheTime: Date?
    private let contentCacheTTL: TimeInterval = 120.0 // Cache valid for 2 minutes
    private var appIconCache: [String: String] = [:] // bundleId -> base64 PNG icon

    /// Get shareable content with caching to avoid repeated slow enumeration
    /// Uses excludingDesktopWindows for faster enumeration by skipping desktop wallpaper windows
    private func getShareableContent(forceRefresh: Bool = false) async throws -> SCShareableContent {
        if !forceRefresh,
           let cached = cachedContent,
           let cacheTime = contentCacheTime,
           Date().timeIntervalSince(cacheTime) < contentCacheTTL {
            return cached
        }
        // Check consent only when enumerating content: cache hits must not repeat
        // synchronous TCC/signature work. This caches content, not authorization;
        // ScreenCaptureKit still enforces permission when starting real capture.
        // Background thumbnails and input-helper startup must never prompt.
        guard CGPreflightScreenCaptureAccess() else {
            throw HelperError.captureFailed("Screen Recording permission is required for Aglit Screen Capture Helper")
        }
        let start = CFAbsoluteTimeGetCurrent()
        // Use excludingDesktopWindows(true) for faster enumeration - skips desktop wallpaper windows
        // onScreenWindowsOnly: false to include minimized windows we may need to capture.
        // ScreenCaptureKit content enumeration must start on the main thread. Off the main
        // thread this call never returns while another stream is already capturing.
        let content = try await Task { @MainActor in
            try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
        }.value
        cachedContent = content
        contentCacheTime = Date()
        sckLogSlow("SCShareableContent.excludingDesktopWindows", start: start, thresholdMs: 750)
        return content
    }

    /// Invalidate the content cache to force fresh enumeration on next capture.
    /// Called when a window is not found in the cached content (newly created window).
    private func invalidateContentCache() {
        cachedContent = nil
        contentCacheTime = nil
    }

    /// Get app icon as base64 PNG for a bundle ID, using cache
    private func getAppIcon(bundleId: String) -> String? {
        // Check cache first
        if let cached = appIconCache[bundleId] {
            return cached.isEmpty ? nil : cached
        }

        // Find the app and get its icon
        guard let appURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) else {
            appIconCache[bundleId] = "" // Cache negative result
            return nil
        }

        let icon = NSWorkspace.shared.icon(forFile: appURL.path)

        // Resize to 64x64 for reasonable size
        let targetSize = NSSize(width: 64, height: 64)
        let resizedImage = NSImage(size: targetSize)
        resizedImage.lockFocus()
        icon.draw(in: NSRect(origin: .zero, size: targetSize),
                  from: NSRect(origin: .zero, size: icon.size),
                  operation: .copy,
                  fraction: 1.0)
        resizedImage.unlockFocus()

        // Convert to PNG
        guard let tiffData = resizedImage.tiffRepresentation,
              let bitmap = NSBitmapImageRep(data: tiffData),
              let pngData = bitmap.representation(using: .png, properties: [:]) else {
            appIconCache[bundleId] = "" // Cache negative result
            return nil
        }

        let base64 = "data:image/png;base64," + pngData.base64EncodedString()
        appIconCache[bundleId] = base64
        return base64
    }

    private func streamSession(for key: String) -> StreamSession? {
        streamSessionsQueue.sync {
            streamSessions[key]
        }
    }

    private func storeStreamSession(_ session: StreamSession, for key: String) {
        streamSessionsQueue.async(flags: .barrier) {
            self.streamSessions[key] = session
        }
    }

    private func removeStreamSession(for key: String) -> StreamSession? {
        var session: StreamSession?
        streamSessionsQueue.sync(flags: .barrier) {
            session = self.streamSessions.removeValue(forKey: key)
        }
        return session
    }

    func run(nextLine: () async -> String?) async {
        let ownsInput = serviceRole != .capture
        let expiry = ownsInput ? startHeldAppKeyExpiry() : nil
        while let line = await nextLine() {
            await handle(line: line)
        }

        if ownsInput {
            expiry?.cancel()
            resetInputAfterDisconnect()
        }
        let sessions = streamSessionsQueue.sync(flags: .barrier) {
            let sessions = Array(streamSessions.values)
            streamSessions.removeAll()
            return sessions
        }
        for session in sessions {
            await session.stop()
        }
        await systemAudioSession?.stop()
        systemAudioSession = nil
    }

    func writeReady() {
        do {
            try write(ReadyResponse(servicePid: serviceRole == nil ? nil : getpid()))
        } catch {
            let stderrMessage = "[ScreenCaptureHelper] Failed to emit ready signal: \(error.localizedDescription)\n"
            FileHandle.standardError.write(Data(stderrMessage.utf8))
        }
    }

    private func handle(line: String) async {
        guard let data = line.data(using: .utf8) else {
            writeError(message: "Invalid UTF-8 input", requestId: "unknown")
            return
        }

        do {
            let raw = try decoder.decode(RawCommand.self, from: data)
            guard let requestId = raw.requestId else {
                throw HelperError.invalidCommand("Missing requestId")
            }

            if let role = serviceRole {
                let allowed = role == .capture
                    ? ["capture", "release", "list_windows", "audio_start", "audio_read", "audio_stop"]
                    : ["input", "cursor", "system_prompt"]
                guard allowed.contains(raw.type) else {
                    throw HelperError.invalidCommand("Command is unavailable on this connection")
                }
            }

            switch raw.type {
            case "audio_start":
                let command = try decoder.decode(SystemAudioCommand.self, from: data)
                guard command.target == "display", let displayId = command.displayId, displayId > 0,
                      !command.sessionKey.isEmpty, command.sessionKey.utf8.count <= 128 else {
                    throw HelperError.invalidCommand("System audio requires an exact display and owned session key; window audio is unsupported")
                }
                guard CGPreflightScreenCaptureAccess() else {
                    await systemAudioSession?.stop()
                    systemAudioSession = nil
                    throw HelperError.captureFailed("Screen Control requires Screen Recording for system audio")
                }
                // Display 1 is the same primary-display alias used by WebRTC video.
                let captureDisplayId = displayId == 1 ? CGMainDisplayID() : displayId
                if let existing = systemAudioSession {
                    guard existing.sessionKey == command.sessionKey, existing.displayId == captureDisplayId else {
                        throw HelperError.invalidCommand("Stop the owned system audio session before changing its target")
                    }
                } else {
                    let content = try await getShareableContent()
                    guard let display = content.displays.first(where: { $0.displayID == captureDisplayId }) else {
                        throw HelperError.missingDisplay(captureDisplayId)
                    }
                    // The response echoes the admitted alias while capture uses the exact display.
                    let session = try SystemAudioCapture(sessionKey: command.sessionKey,
                        requestedDisplayId: displayId, display: display)
                    do { try await startStreamCapture(session.stream, timeoutMs: 5000) }
                    catch { await session.stop(); throw error }
                    systemAudioSession = session
                }
                try writeAck(requestId: requestId)
            case "audio_read":
                let command = try decoder.decode(SystemAudioCommand.self, from: data)
                guard let session = systemAudioSession, session.sessionKey == command.sessionKey,
                      let maxFrames = command.maxFrames, (1...4800).contains(maxFrames),
                      (0...1000).contains(command.timeoutMs ?? 0) else {
                    throw HelperError.invalidCommand("Invalid system audio read or session")
                }
                do {
                    guard CGPreflightScreenCaptureAccess() else {
                        throw HelperError.captureFailed("Screen Control system audio permission was revoked")
                    }
                    try write(session.read(requestId: requestId, maxFrames: maxFrames))
                } catch {
                    systemAudioSession = nil
                    await session.stop()
                    throw error
                }
            case "audio_stop":
                let command = try decoder.decode(SystemAudioCommand.self, from: data)
                if let session = systemAudioSession {
                    guard session.sessionKey == command.sessionKey else {
                        throw HelperError.invalidCommand("System audio session owner differs")
                    }
                    systemAudioSession = nil
                    await session.stop()
                }
                try writeAck(requestId: requestId)
            case "capture":
                sckLog("Received capture request \(requestId)")
                let command = try decoder.decode(CaptureCommand.self, from: data)
                let payload = try await capture(command: command)
                let response = CaptureResult(
                    requestId: command.requestId,
                    format: "png",
                    width: payload.width,
                    height: payload.height,
                    data: payload.data.base64EncodedString(),
                    windowStatus: payload.windowStatus
                )
                try write(response)
            case "release":
                sckLog("Received release request \(requestId)")
                let releaseCommand = try decoder.decode(ReleaseCommand.self, from: data)
                if let audio = systemAudioSession,
                   releaseCommand.sessionKey == nil || releaseCommand.sessionKey == audio.sessionKey {
                    systemAudioSession = nil
                    await audio.stop()
                }
                try await releaseStream(command: releaseCommand)
                try writeAck(requestId: requestId)
            case "list_windows":
                sckLog("Received list_windows request \(requestId)")
                let listCommand = try decoder.decode(ListWindowsCommand.self, from: data)
                let result = try await listWindows(command: listCommand)
                let response = ListWindowsResult(requestId: requestId, windows: result.windows, appIcons: result.appIcons)
                try write(response)
            case "system_prompt":
                guard serviceRole == .input else {
                    throw HelperError.invalidCommand("Protected observation requires the admitted Screen Control input connection")
                }
                let command = try decoder.decode(ProtectedPromptCommand.self, from: data)
                try write(ProtectedSystemPrompt(command).run())
            case "input":
                let inputCommand = try decoder.decode(InputCommand.self, from: data)
                if inputCommand.action == "focusWindow" && serviceRole != .input {
                    throw HelperError.invalidCommand("Window focus requires the Screen Control input connection")
                }
                try dispatchInput(inputCommand)
                try writeAck(requestId: requestId)
            case "cursor":
                let location = CGEvent(source: nil)?.location ?? .zero
                try write(CursorResponse(
                    requestId: requestId,
                    x: location.x,
                    y: location.y,
                    cursorShape: currentCursorShape()
                ))
            default:
                throw HelperError.invalidCommand("Unsupported command type: \(raw.type)")
            }
        } catch {
            let requestId: String
            if let command = try? decoder.decode(PartialCommand.self, from: data) {
                requestId = command.requestId ?? "unknown"
            } else {
                requestId = "unknown"
            }
            writeError(message: error.localizedDescription, requestId: requestId)
        }
    }

    private struct PartialCommand: Decodable {
        let requestId: String?
    }

    private func capture(command: CaptureCommand) async throws -> CapturePayload {
        let start = CFAbsoluteTimeGetCurrent()
        if command.keepAlive == true {
            guard let sessionKey = command.sessionKey, !sessionKey.isEmpty else {
                throw HelperError.invalidCommand("sessionKey is required when keepAlive is enabled")
            }

            // Try with cached content first, retry with fresh content on missingWindow
            do {
                let session = try await getOrCreateStreamSession(key: sessionKey, command: command)
                let timeout = command.timeoutMs ?? 5000
                let payload = try await session.nextFrame(timeoutMs: timeout)
                sckLogSlow("Stream capture \(command.target)", start: start, thresholdMs: 1000)
                return payload
            } catch HelperError.missingWindow(_) {
                // Window not in cache - remove stale session, invalidate cache, retry with fresh content
                if let staleSession = removeStreamSession(for: sessionKey) {
                    await staleSession.stop()
                }
                invalidateContentCache()
                let session = try await getOrCreateStreamSession(key: sessionKey, command: command)
                let timeout = command.timeoutMs ?? 5000
                let payload = try await session.nextFrame(timeoutMs: timeout)
                sckLogSlow("Stream capture retry \(command.target)", start: start, thresholdMs: 1000)
                return payload
            }
        }

        // Single frame capture with retry on missing window
        do {
            let payload = try await singleFrameCapture(command: command)
            sckLogSlow("Single capture \(command.target)", start: start, thresholdMs: 1000)
            return payload
        } catch HelperError.missingWindow(_) {
            // Window not in cache - invalidate and retry once with fresh content
            invalidateContentCache()
            let payload = try await singleFrameCapture(command: command)
            sckLogSlow("Single capture retry \(command.target)", start: start, thresholdMs: 1000)
            return payload
        }
    }

    /// Check the current visibility status of a window
    private func checkWindowStatus(windowNumber: UInt32) async throws -> String {
        let content = try await getShareableContent()
        guard let window = content.windows.first(where: { $0.windowID == windowNumber }) else {
            // Window no longer exists
            return "off_screen"
        }
        return window.isOnScreen ? "visible" : "minimized"
    }

    private func singleFrameCapture(command: CaptureCommand) async throws -> CapturePayload {
        let start = CFAbsoluteTimeGetCurrent()
        let content = try await getShareableContent()
        let configuration = SCStreamConfiguration()
        configuration.capturesAudio = false
        configuration.width = command.width ?? 1280
        configuration.height = command.height ?? 720
        configuration.showsCursor = true
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: 60)

        let filterStart = CFAbsoluteTimeGetCurrent()
        let filterResult = try buildContentFilter(command: command, content: content)
        sckLogSlow("Build content filter", start: filterStart, thresholdMs: 200)

        let timeoutMs = max(500, command.timeoutMs ?? 5000)
        let collector = FrameCollector(timeoutMs: timeoutMs)
        let stream = SCStream(filter: filterResult.filter, configuration: configuration, delegate: nil)
        try stream.addStreamOutput(collector, type: .screen, sampleHandlerQueue: DispatchQueue.global())
        let frameTask = Task { try await collector.awaitFirstFrame() }
        let startCaptureAt = CFAbsoluteTimeGetCurrent()
        try await startStreamCapture(stream, timeoutMs: timeoutMs)
        sckLogSlow("SCStream.startCapture", start: startCaptureAt, thresholdMs: 300)

        do {
            var payload = try await frameTask.value
            try await stream.stopCapture()
            // Apply window status from filter check
            payload = CapturePayload(
                data: payload.data,
                width: payload.width,
                height: payload.height,
                windowStatus: filterResult.windowStatus
            )
            sckLogSlow("SingleFrameCapture total", start: start, thresholdMs: 1000)
            return payload
        } catch {
            frameTask.cancel()
            try? await stream.stopCapture()
            throw error
        }
    }

    private func startStreamCapture(_ stream: SCStream, timeoutMs: Int) async throws {
        if serviceRole != nil {
            // A capture timeout must not interrupt another connection's input.
            // ScreenCaptureKit may complete after our deadline, so stop late streams.
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                let completed = OSAllocatedUnfairLock(initialState: false)
                let finish: @Sendable (Error?) -> Bool = { error in
                    let first = completed.withLock { finished in
                        guard !finished else { return false }
                        finished = true
                        return true
                    }
                    if first {
                        if let error { continuation.resume(throwing: error) }
                        else { continuation.resume() }
                    }
                    return first
                }
                DispatchQueue.main.async {
                    stream.startCapture { error in
                        if !finish(error), error == nil {
                            stream.stopCapture { _ in }
                        }
                    }
                }
                DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(timeoutMs)) {
                    _ = finish(HelperError.captureFailed("SCStream.startCapture timed out"))
                }
            }
            return
        }

        // The standalone stdio helper can exit if ScreenCaptureKit hangs.
        try await withThrowingTaskGroup(of: Void.self) { group in
            group.addTask { @MainActor in
                try await stream.startCapture()
            }
            group.addTask {
                let nanos = UInt64(max(timeoutMs, 1)) * 1_000_000
                try await Task.sleep(nanoseconds: nanos)
                let message = "SCStream.startCapture timed out after \(timeoutMs)ms\n"
                FileHandle.standardError.write(Data(message.utf8))
                exit(75)
            }
            defer { group.cancelAll() }
            try await group.next()
        }
    }

    private func getOrCreateStreamSession(key: String, command: CaptureCommand) async throws -> StreamSession {
        if let existing = streamSession(for: key) {
            return existing
        }
        let session = try await createStreamSession(key: key, command: command)
        storeStreamSession(session, for: key)
        return session
    }

    private func createStreamSession(key: String, command: CaptureCommand) async throws -> StreamSession {
        let start = CFAbsoluteTimeGetCurrent()
        let content = try await getShareableContent()
        let configuration = SCStreamConfiguration()
        configuration.capturesAudio = false
        configuration.width = command.width ?? 1280
        configuration.height = command.height ?? 720
        configuration.showsCursor = true
        // Keep stream sessions responsive for interactive remote desktop.
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: 30)

        let filterResult = try buildContentFilter(command: command, content: content)
        let collector = StreamFrameCollector()
        let stream = SCStream(filter: filterResult.filter, configuration: configuration, delegate: nil)
        try stream.addStreamOutput(collector, type: .screen, sampleHandlerQueue: DispatchQueue.global())
        let startCaptureAt = CFAbsoluteTimeGetCurrent()
        try await startStreamCapture(stream, timeoutMs: 8_000)
        sckLogSlow("SCStream.startCapture (stream session)", start: startCaptureAt, thresholdMs: 300)
        sckLogSlow("Create stream session", start: start, thresholdMs: 1000)
        return StreamSession(key: key, target: command.target, stream: stream, collector: collector, initialWindowStatus: filterResult.windowStatus)
    }

    private struct ContentFilterResult {
        let filter: SCContentFilter
        let windowStatus: String? // "visible", "minimized", "off_screen" for window targets; nil for display
    }

    private func buildContentFilter(command: CaptureCommand, content: SCShareableContent) throws -> ContentFilterResult {
        switch command.target {
        case .window:
            guard let windowNumber = command.windowNumber else {
                throw HelperError.invalidCommand("windowNumber is required for window target")
            }
            guard let window = content.windows.first(where: { $0.windowID == windowNumber }) else {
                throw HelperError.missingWindow(windowNumber)
            }
            // Check if window is visible on screen
            let windowStatus: String
            if window.isOnScreen {
                windowStatus = "visible"
            } else {
                // Window exists but is not on screen (minimized or hidden)
                windowStatus = "minimized"
            }
            return ContentFilterResult(
                filter: SCContentFilter(desktopIndependentWindow: window),
                windowStatus: windowStatus
            )
        case .display:
            guard let displayId = command.displayId else {
                throw HelperError.invalidCommand("displayId is required for display target")
            }
            guard let display = resolveDisplay(commandDisplayId: displayId, content: content) else {
                throw HelperError.missingDisplay(displayId)
            }
            return ContentFilterResult(
                filter: SCContentFilter(display: display, excludingApplications: [], exceptingWindows: []),
                windowStatus: nil
            )
        }
    }

    private func resolveDisplay(commandDisplayId: UInt32, content: SCShareableContent) -> SCDisplay? {
        if let direct = content.displays.first(where: { $0.displayID == commandDisplayId }) {
            return direct
        }

        // If callers pass a 1-based "display index" (e.g. 1 = main display), fall back
        // to selecting by position in the shareable content list (with main display first).
        let displays = content.displays
        guard !displays.isEmpty else {
            return nil
        }

        let index = Int(commandDisplayId) - 1
        guard index >= 0 && index < displays.count else {
            return nil
        }

        let ordered = orderDisplaysMainFirst(displays)
        return ordered[index]
    }

    private func orderDisplaysMainFirst(_ displays: [SCDisplay]) -> [SCDisplay] {
        guard let mainId = resolveMainDisplayId(),
              let mainIndex = displays.firstIndex(where: { $0.displayID == mainId }) else {
            return displays
        }

        if mainIndex == 0 {
            return displays
        }

        var ordered: [SCDisplay] = [displays[mainIndex]]
        for (index, display) in displays.enumerated() where index != mainIndex {
            ordered.append(display)
        }
        return ordered
    }

    private func resolveMainDisplayId() -> UInt32? {
        let key = NSDeviceDescriptionKey("NSScreenNumber")
        guard let number = NSScreen.main?.deviceDescription[key] as? NSNumber else {
            return nil
        }
        return number.uint32Value
    }

    private func releaseStream(command: ReleaseCommand) async throws {
        guard let sessionKey = command.sessionKey, !sessionKey.isEmpty else {
            return
        }
        guard let session = removeStreamSession(for: sessionKey) else {
            return
        }
        await session.stop()
    }

    private func getWindowOrderIndex(includeOffScreen: Bool) -> [UInt32: Int] {
        let options: CGWindowListOption = includeOffScreen ? [.optionAll] : [.optionOnScreenOnly]
        let listOptions = options.union(.excludeDesktopElements)
        guard let rawList = CGWindowListCopyWindowInfo(listOptions, kCGNullWindowID) as? [[String: Any]] else {
            return [:]
        }

        var orderMap: [UInt32: Int] = [:]
        for (index, info) in rawList.enumerated() {
            if let number = info[kCGWindowNumber as String] as? NSNumber {
                orderMap[number.uint32Value] = index
            } else if let number = info[kCGWindowNumber as String] as? UInt32 {
                orderMap[number] = index
            }
        }
        return orderMap
    }

    private func listWindows(command: ListWindowsCommand) async throws -> (windows: [WindowInfoPayload], appIcons: [String: String]) {
        let start = CFAbsoluteTimeGetCurrent()
        let content = try await getShareableContent(forceRefresh: command.fresh == true)
        let includeOffScreen = command.includeOffScreen ?? false
        let orderMap = getWindowOrderIndex(includeOffScreen: includeOffScreen)

        let windowsStart = CFAbsoluteTimeGetCurrent()
        var uniqueBundleIds = Set<String>()
        var windows = content.windows.compactMap { window -> WindowInfoPayload? in
            // Filter off-screen windows unless requested
            if !includeOffScreen && !window.isOnScreen {
                return nil
            }

            // Collect unique bundle IDs for icon fetching
            let bundleId = window.owningApplication?.bundleIdentifier ?? ""
            if !bundleId.isEmpty {
                uniqueBundleIds.insert(bundleId)
            }
            let appName = window.owningApplication?.applicationName ?? ""
            if bundleId.isEmpty && appName.isEmpty {
                return nil
            }

            let frame = window.frame
            if frame.size.width <= 1 || frame.size.height <= 1 {
                return nil
            }
            let bounds = WindowInfoPayload.WindowBounds(
                x: Int(frame.origin.x),
                y: Int(frame.origin.y),
                width: Int(frame.size.width),
                height: Int(frame.size.height)
            )

            return WindowInfoPayload(
                windowNumber: window.windowID,
                title: window.title,
                appName: appName,
                appBundleId: bundleId,
                appPid: window.owningApplication?.processID,
                isOnScreen: window.isOnScreen,
                zOrderIndex: orderMap[window.windowID],
                bounds: bounds
            )
        }
        sckLogSlow("list_windows build (count=\(windows.count))", start: windowsStart, thresholdMs: 500)
        windows.sort { (lhs, rhs) -> Bool in
            let left = lhs.zOrderIndex ?? Int.max
            let right = rhs.zOrderIndex ?? Int.max
            return left < right
        }

        // Fetch icons for all unique bundle IDs
        let iconStart = CFAbsoluteTimeGetCurrent()
        var appIcons: [String: String] = [:]
        for bundleId in uniqueBundleIds {
            if let icon = getAppIcon(bundleId: bundleId) {
                appIcons[bundleId] = icon
            }
        }
        sckLogSlow("list_windows icons (count=\(appIcons.count))", start: iconStart, thresholdMs: 500)

        sckLogSlow("list_windows (count=\(windows.count))", start: start, thresholdMs: 750)
        return (windows, appIcons)
    }

    private func write<T: Encodable>(_ value: T) throws {
        try output.write(contentsOf: encoder.encode(value) + Data([10]))
    }

    private func writeAck(requestId: String) throws {
        try write(AckResponse(requestId: requestId))
    }

    private func writeError(message: String, requestId: String) {
        let errorResponse = ErrorResponse(
            requestId: requestId,
            error: .init(message: message)
        )
        try? write(errorResponse)
        let stderrMessage = "[ScreenCaptureHelper] \(message)\n"
        FileHandle.standardError.write(Data(stderrMessage.utf8))
    }
}

@main
struct ScreenCaptureHelperMain {
    static func main() {
        if CommandLine.arguments.dropFirst().first == "--computer-use-session" {
            if #available(macOS 14.0, *) { ScreenControlMCP.run() }
            exit(1)
        }
        if #available(macOS 13.0, *) {
            if CommandLine.arguments.dropFirst().first == "--authenticate-owner" {
                let arguments = CommandLine.arguments
                guard arguments.count == 3,
                      arguments[2].range(of: "^(enable|disable) (Anywhere Access|Remote Control)( and require security codes| without requiring security codes)?$", options: .regularExpression) != nil else {
                    exit(1)
                }
                // A fresh OS-owned prompt supports Macs without enrolled Touch ID.
                // This process never receives or validates the user's password.
                _ = NSApplication.shared
                NSApp.setActivationPolicy(.accessory)
                // This helper is exec'd by Electron, not launched by Launch Services.
                // Finish AppKit launch and activate before asking the OS to present UI.
                NSApp.finishLaunching()
                if #available(macOS 14.0, *) {
                    NSApp.activate()
                } else {
                    NSApp.activate(ignoringOtherApps: true)
                }
                let reportFailure = { (stage: String, failure: NSError?) in
                    let record: [String: Any] = ["kind": "owner-authentication-error",
                        "stage": stage, "domain": failure?.domain ?? "unknown", "code": failure?.code ?? 0]
                    if let data = try? JSONSerialization.data(withJSONObject: record) {
                        FileHandle.standardError.write(data + Data([10]))
                    }
                }
                let context = LAContext()
                context.touchIDAuthenticationAllowableReuseDuration = 0
                var error: NSError?
                guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
                    reportFailure("availability", error)
                    exit(1)
                }
                let deadline = DispatchSource.makeTimerSource(queue: .main)
                deadline.schedule(deadline: .now() + 55)
                deadline.setEventHandler {
                    context.invalidate()
                    reportFailure("timeout", nil)
                    exit(1)
                }
                deadline.resume()
                DispatchQueue.main.async {
                    context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: arguments[2].replacingOccurrences(of: "Anywhere Access", with: "Remote Control")) { verified, failure in
                        DispatchQueue.main.async {
                            deadline.cancel()
                            if verified { print("verified") }
                            else { reportFailure("verification", failure as NSError?) }
                            exit(verified ? 0 : 1)
                        }
                    }
                }
                NSApp.run()
                exit(1)
            }
            if CommandLine.arguments.contains("--check-accessibility") {
                let trusted = AXIsProcessTrusted()
                print("{\"accessibilityTrusted\":\(trusted ? "true" : "false")}")
                exit(trusted ? 0 : 2)
            }

            signal(SIGPIPE, SIG_IGN)
            let arguments = Array(CommandLine.arguments.dropFirst())
            if arguments.count == 2, arguments[0] == "--capture-connect" {
                let roles: [String: CaptureService.Role] = [
                    "input": .input, "capture": .capture, "video": .video,
                    "permission-status": .permissionStatus,
                    "request-screen-recording": .requestScreenRecording,
                    "request-accessibility": .requestAccessibility,
                    "computer-use": .computerUse
                ]
                guard let role = roles[arguments[1]] else { exit(1) }
                do {
                    if try CaptureService.bridge(role) { return }
                    // Permission setup must report the persistent service's own grant;
                    // an app-owned fallback cannot answer on that service's behalf.
                    if role == .permissionStatus || role == .requestScreenRecording || role == .requestAccessibility || role == .computerUse || role == .video { exit(1) }
                } catch {
                    sckLog(error.localizedDescription, force: true)
                    exit(1)
                }
            }

            // ScreenCaptureKit work is queued onto this thread. The stdin loop must not
            // run here, or a capture can never start while another stream is open.
            _ = NSApplication.shared
            NSApp?.setActivationPolicy(.prohibited)
            let serviceLane = arguments.count == 2 && arguments[0] == "--capture-service" ? arguments[1] : nil
            let parentPid = getppid()
            sckLog("Helper starting (pid=\(ProcessInfo.processInfo.processIdentifier), parent=\(parentPid))", force: true)

            let exitSignals: [DispatchSourceSignal] = [SIGTERM, SIGINT].map { number in
                signal(number, SIG_IGN)
                let source = DispatchSource.makeSignalSource(signal: number, queue: .global(qos: .userInitiated))
                source.setEventHandler {
                    finishOwnedAppKeys()
                    try? releasePointerButtonLatchIfNeeded()
                    exit(0)
                }
                source.resume()
                return source
            }
            defer { exitSignals.forEach { $0.cancel() } }

            if let lane = serviceLane {
                do {
                    try CaptureService.listen(lane: lane)
                    NSApp.setActivationPolicy(.accessory)
                    NSApp.run()
                } catch {
                    sckLog(error.localizedDescription, force: true)
                    exit(1)
                }
                return
            }

            guard CaptureService.allowsLegacyStdio else {
                sckLog("Signed screen capture helper requires an Aglit Desktop parent", force: true)
                exit(1)
            }

            let helper = ScreenCaptureHelper()
            let parentSource = DispatchSource.makeProcessSource(identifier: parentPid, eventMask: .exit, queue: .global())
            parentSource.setEventHandler {
                sckLog("Parent process \(parentPid) exited — shutting down", force: true)
                finishOwnedAppKeys()
                try? releasePointerButtonLatchIfNeeded()
                exit(0)
            }
            parentSource.resume()

            helper.writeReady()
            DispatchQueue.global(qos: .userInitiated).async {
                Task {
                    await helper.run { readLine() }
                    DispatchQueue.main.async {
                        CFRunLoopStop(CFRunLoopGetMain())
                    }
                }
            }
            CFRunLoopRun()
        } else {
            let errorMessage = "ScreenCaptureKit requires macOS 13 or newer."
            FileHandle.standardError.write("\(errorMessage)\n".data(using: .utf8)!)
            exit(1)
        }
    }
}
