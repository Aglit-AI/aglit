import Foundation

// Modal windows may be absent from AXWindows. Search only the requested app's
// observed roots; a candidate must still prove both its PID and window number.
func findExactInputWindow<Element>(
    roots: [Element],
    targetPid: Int32,
    targetWindow: UInt32,
    identity: (Element) -> (pid: Int32?, window: UInt32?),
    isWindow: (Element) -> Bool,
    children: (Element) -> [Element]
) -> Element? {
    guard targetPid > 0, targetWindow > 0 else { return nil }
    var queue = roots.map { ($0, 0) }
    var cursor = 0
    while cursor < queue.count && cursor < 250 {
        let (element, depth) = queue[cursor]
        cursor += 1
        let candidate = identity(element)
        if isWindow(element), candidate.pid == targetPid,
           candidate.window == targetWindow {
            return element
        }
        if depth < 8 {
            queue.append(contentsOf: children(element).map { ($0, depth + 1) })
        }
    }
    return nil
}

// Secure fields expose a mask, not plaintext. Acknowledgement proves insertion
// length and caret only; the subsequent authentication proves the credential.
func acknowledgesAXTextMutation(
    actualValue: String?, actualRange: CFRange?, expectedValue: String,
    expectedRange: CFRange, secure: Bool
) -> Bool {
    guard let actualValue, let actualRange,
          actualRange.location == expectedRange.location,
          actualRange.length == expectedRange.length else { return false }
    if actualValue == expectedValue { return true }
    return secure && actualValue.utf16.count == expectedValue.utf16.count
        && actualValue.allSatisfy { $0 == "•" || $0 == "●" || $0 == "*" }
}