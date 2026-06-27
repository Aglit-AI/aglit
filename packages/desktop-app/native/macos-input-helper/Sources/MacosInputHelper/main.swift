import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

private let inputVerbose = ProcessInfo.processInfo.environment["AGLIT_MAC_INPUT_HELPER_VERBOSE"] == "1"
private let inputLogPath = ProcessInfo.processInfo.environment["AGLIT_MAC_INPUT_HELPER_LOG_PATH"]
private let inputLogHandle: FileHandle? = {
    guard let path = inputLogPath, !path.isEmpty else { return nil }
    let url = URL(fileURLWithPath: path)
    if !FileManager.default.fileExists(atPath: url.path) {
        FileManager.default.createFile(atPath: url.path, contents: nil)
    }
    guard let handle = try? FileHandle(forWritingTo: url) else { return nil }
    try? handle.seekToEnd()
    return handle
}()

private func inputLog(_ message: String, force: Bool = false) {
    guard force || inputVerbose else { return }
    let line = "[MacosInputHelper] \(message)\n"
    if let data = line.data(using: .utf8) {
        FileHandle.standardError.write(data)
        inputLogHandle?.write(data)
    }
}

private func inputLogSlow(_ label: String, start: CFAbsoluteTime, thresholdMs: Double = 500) {
    let elapsedMs = (CFAbsoluteTimeGetCurrent() - start) * 1000
    if elapsedMs >= thresholdMs {
        inputLog("\(label) took \(String(format: "%.0f", elapsedMs))ms", force: true)
    }
}

private func ensureInputTrusted() throws {
    if AXIsProcessTrusted() {
        return
    }
    throw HelperError.inputFailed("macOS Accessibility permission is required for remote desktop input")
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
    let pid: Int32?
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
    let text: String?
    let key: String?
    let keyEvent: String?
    let holdMs: Int?
    let modifiers: InputModifiers?
}

struct RawCommand: Decodable {
    let type: String
    let requestId: String?
}

struct AckResponse: Encodable {
    let type: String = "ack"
    let requestId: String
}

struct ReadyResponse: Encodable {
    let type: String = "ready"
}

struct ErrorResponse: Encodable {
    let type: String = "error"
    let requestId: String
    let error: ErrorPayload

    struct ErrorPayload: Encodable {
        let message: String
    }
}

enum HelperError: LocalizedError {
    case invalidCommand(String)
    case inputFailed(String)

    var errorDescription: String? {
        switch self {
        case .invalidCommand(let message), .inputFailed(let message):
            return message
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
        inputLog("Pressed accessibility element via \(source) at \(Int(point.x)),\(Int(point.y)) role=\(role ?? "unknown") title=\(title ?? "")", force: true)
        return true
    }
    inputLog("Accessibility press failed via \(source) at \(Int(point.x)),\(Int(point.y)) role=\(role ?? "unknown") title=\(title ?? "") error=\(result.rawValue)", force: true)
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
        let containsPoint = frame.map { $0.insetBy(dx: -2, dy: -2).contains(point) } ?? true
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

private func pressAccessibilityElement(at point: CGPoint) -> Bool {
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
        inputLog("Accessibility hit test failed at \(Int(point.x)),\(Int(point.y)) trusted=\(trusted) error=\(error.rawValue)", force: true)
        return false
    }

    let role = copyAXStringAttribute(element, kAXRoleAttribute as CFString)
    let title = copyAXStringAttribute(element, kAXTitleAttribute as CFString)
    inputLog("Accessibility hit test at \(Int(point.x)),\(Int(point.y)) trusted=\(trusted) role=\(role ?? "unknown") title=\(title ?? "")", force: true)

    if tryPressAXElement(element, point: point, source: "hit") {
        return true
    }
    if pressAXDescendant(containing: point, from: element) {
        return true
    }
    if pressAXAncestor(from: element, point: point) {
        return true
    }
    inputLog("No pressable accessibility element found at \(Int(point.x)),\(Int(point.y)) role=\(role ?? "unknown") title=\(title ?? "")", force: true)
    return false
}

private func clickMouse(_ point: CGPoint, clickType: String?, pid: Int32? = nil, forceHid: Bool = false) throws {
    let source = try inputEventSource()
    if let pid = pid, pid > 0 {
        try postMouseMove(point, source, pid: pid)
    } else {
        try moveMouse(point, source)
    }
    usleep(8_000)
    // WebRTC desktop stream clicks pass forceHid so the remote click is delivered
    // as mouse movement/down/up CGEvents instead of an Accessibility AXPress.
    if !forceHid, pid == nil, clickType != "right", pressAccessibilityElement(at: point) {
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
        postMouseEvent(down, pid: pid)
        usleep(18_000)
        postMouseEvent(up, pid: pid)
        if index < clickCount - 1 {
            usleep(35_000)
        }
    }
}

private func dragMouse(from start: CGPoint, to end: CGPoint, pid: Int32? = nil) throws {
    let source = try inputEventSource()
    if let pid = pid, pid > 0 {
        try postMouseMove(start, source, pid: pid)
    } else {
        try moveMouse(start, source)
    }
    usleep(20_000)
    guard let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: start, mouseButton: .left),
          let up = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: end, mouseButton: .left) else {
        throw HelperError.inputFailed("Failed to create drag event")
    }
    down.setIntegerValueField(.mouseEventClickState, value: 1)
    postMouseEvent(down, pid: pid)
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
        drag.setIntegerValueField(.mouseEventClickState, value: 1)
        postMouseEvent(drag, pid: pid)
        usleep(12_000)
    }

    up.setIntegerValueField(.mouseEventClickState, value: 1)
    postMouseEvent(up, pid: pid)
}

private func postMouseButton(_ point: CGPoint, clickType: String?, down: Bool, pid: Int32? = nil) throws {
    let source = try inputEventSource()
    if let pid = pid, pid > 0 {
        try postMouseMove(point, source, pid: pid)
    } else {
        try moveMouse(point, source)
    }
    let rightClick = clickType == "right"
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

private func postKeyboardEvent(_ event: CGEvent, pid: Int32?) {
    if let pid = pid, pid > 0 {
        event.postToPid(pid_t(pid))
    } else {
        event.post(tap: .cghidEventTap)
    }
}

private func typeText(_ text: String, pid: Int32? = nil) {
    for scalar in text.unicodeScalars {
        let characters = Array(String(scalar).utf16)
        characters.withUnsafeBufferPointer { buffer in
            guard let baseAddress = buffer.baseAddress else { return }
            if let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) {
                down.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: baseAddress)
                postKeyboardEvent(down, pid: pid)
            }
            if let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {
                up.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: baseAddress)
                postKeyboardEvent(up, pid: pid)
            }
        }
    }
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

private func postModifierKey(_ code: CGKeyCode, keyDown: Bool, flags: CGEventFlags, pid: Int32? = nil) throws {
    guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: keyDown) else {
        throw HelperError.inputFailed("Failed to create modifier key event")
    }
    event.flags = flags
    postKeyboardEvent(event, pid: pid)
}

private func postKey(_ key: String, keyDown: Bool, modifiers: InputModifiers?, pid: Int32? = nil) throws {
    let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.count == 1,
       keyCodeFor(trimmed) == nil,
       modifiers == nil || (modifiers?.shift != true && modifiers?.control != true && modifiers?.option != true && modifiers?.command != true) {
        let characters = Array(trimmed.utf16)
        characters.withUnsafeBufferPointer { buffer in
            guard let baseAddress = buffer.baseAddress else { return }
            if let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: keyDown) {
                event.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: baseAddress)
                postKeyboardEvent(event, pid: pid)
            }
        }
        return
    }

    guard let code = keyCodeFor(trimmed) else {
        if trimmed.count == 1 {
            let characters = Array(trimmed.utf16)
            characters.withUnsafeBufferPointer { buffer in
                guard let baseAddress = buffer.baseAddress else { return }
                if let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: keyDown) {
                    event.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: baseAddress)
                    postKeyboardEvent(event, pid: pid)
                }
            }
            return
        }
        throw HelperError.inputFailed("Unsupported key: \(key)")
    }
    guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: keyDown) else {
        throw HelperError.inputFailed("Failed to create key event")
    }
    event.flags = flagsFor(modifiers)
    postKeyboardEvent(event, pid: pid)
}

private func pressKey(_ key: String, modifiers: InputModifiers?, pid: Int32? = nil, holdMs: Int? = nil) throws {
    if key.trimmingCharacters(in: .whitespacesAndNewlines).count == 1,
       keyCodeFor(key) == nil,
       modifiers == nil || (modifiers?.shift != true && modifiers?.control != true && modifiers?.option != true && modifiers?.command != true) {
        typeText(key, pid: pid)
        return
    }
    let modifierCodes = modifierKeyCodes(modifiers)
    if modifierCodes.isEmpty {
        try postKey(key, keyDown: true, modifiers: modifiers, pid: pid)
        usleep(useconds_t(max(0, holdMs ?? 18) * 1000))
        try postKey(key, keyDown: false, modifiers: modifiers, pid: pid)
        return
    }

    let modifierFlags = flagsFor(modifiers)
    for code in modifierCodes {
        try postModifierKey(code, keyDown: true, flags: modifierFlags, pid: pid)
    }
    usleep(2_000)
    do {
        try postKey(key, keyDown: true, modifiers: modifiers, pid: pid)
        usleep(useconds_t(max(0, holdMs ?? 18) * 1000))
        try postKey(key, keyDown: false, modifiers: modifiers, pid: pid)
    } catch {
        for code in modifierCodes.reversed() {
            try? postModifierKey(code, keyDown: false, flags: [], pid: pid)
        }
        throw error
    }
    usleep(2_000)
    for code in modifierCodes.reversed() {
        try postModifierKey(code, keyDown: false, flags: [], pid: pid)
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

private func sendKeyCommand(_ command: InputCommand) throws {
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
        try postKey(key, keyDown: true, modifiers: command.modifiers, pid: command.pid)
    case "up":
        try postKey(key, keyDown: false, modifiers: command.modifiers, pid: command.pid)
    case "press":
        try pressKey(key, modifiers: command.modifiers, pid: command.pid, holdMs: command.holdMs)
    default:
        throw HelperError.inputFailed("Unsupported key event: \(event)")
    }
}

private func scrollInput(_ command: InputCommand) throws {
    let source = try inputEventSource()
    if command.pid == nil, let x = command.x, let y = command.y {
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
    postMouseEvent(event, pid: command.pid)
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
    try ensureInputTrusted()
    switch command.action {
    case "move":
        try moveMouse(requiredInputPoint(command.x, command.y), inputEventSource())
    case "mouseDown":
        try postMouseButton(requiredInputPoint(command.x, command.y), clickType: command.clickType, down: true, pid: command.pid)
    case "mouseDrag":
        try postMouseDragMove(requiredInputPoint(command.x, command.y), clickType: command.clickType, pid: command.pid)
    case "mouseUp":
        try postMouseButton(requiredInputPoint(command.x, command.y), clickType: command.clickType, down: false, pid: command.pid)
    case "click":
        try clickMouse(requiredInputPoint(command.x, command.y), clickType: command.clickType, pid: command.pid, forceHid: command.forceHid == true)
    case "drag":
        try dragMouse(from: requiredInputPoint(command.fromX, command.fromY), to: requiredInputPoint(command.toX, command.toY), pid: command.pid)
    case "scroll":
        try scrollInput(command)
    case "gesture":
        try gestureInput(command)
    case "type":
        typeText(command.text ?? "", pid: command.pid)
    case "key":
        try sendKeyCommand(command)
    default:
        throw HelperError.inputFailed("Unsupported input action: \(command.action)")
    }
}



final class InputHelperServer {
    private let decoder = JSONDecoder()
    private let encoder = JSONEncoder()

    func run() {
        encoder.outputFormatting = [.withoutEscapingSlashes]
        while let line = readLine() {
            handle(line: line)
        }
    }

    func writeReady() {
        do {
            try write(ReadyResponse())
        } catch {
            let stderrMessage = "[MacosInputHelper] Failed to emit ready signal: \(error.localizedDescription)\n"
            FileHandle.standardError.write(Data(stderrMessage.utf8))
        }
    }

    private func handle(line: String) {
        guard let data = line.data(using: .utf8) else {
            writeError(message: "Invalid UTF-8 input", requestId: "unknown")
            return
        }

        do {
            let raw = try decoder.decode(RawCommand.self, from: data)
            guard let requestId = raw.requestId else {
                throw HelperError.invalidCommand("Missing requestId")
            }
            guard raw.type == "input" else {
                throw HelperError.invalidCommand("Unsupported command type: \(raw.type)")
            }
            let inputCommand = try decoder.decode(InputCommand.self, from: data)
            try dispatchInput(inputCommand)
            try writeAck(requestId: requestId)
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

    private func writeAck(requestId: String) throws {
        try write(AckResponse(requestId: requestId))
    }

    private func writeError(message: String, requestId: String) {
        do {
            try write(ErrorResponse(requestId: requestId, error: .init(message: message)))
        } catch {
            let stderrMessage = "[MacosInputHelper] Failed to emit error response: \(error.localizedDescription)\n"
            FileHandle.standardError.write(Data(stderrMessage.utf8))
        }
    }

    private func write<T: Encodable>(_ value: T) throws {
        let data = try encoder.encode(value)
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write(Data("\n".utf8))
    }
}

let server = InputHelperServer()
server.writeReady()
server.run()
