import XCTest
@testable import ScreenCaptureHelper

final class InputValidationTests: XCTestCase {
    struct Node {
        let pid: Int32?
        let window: UInt32?
        let isWindow: Bool
        var children: [Node] = []
    }
    func resolve(_ roots: [Node]) -> Node? {
        findExactInputWindow(roots: roots, targetPid: 42, targetWindow: 7,
            identity: { ($0.pid, $0.window) }, isWindow: { $0.isWindow }, children: { $0.children })
    }
    func testModalAbsentFromWindowListResolvesViaFocusedOrMainRoot() {
        let modal = Node(pid: 42, window: 7, isWindow: true)
        XCTAssertEqual(resolve([Node(pid: 42, window: 8, isWindow: true), modal])?.window, 7)
    }
    func testModalResolvesInsideApplicationChildren() {
        XCTAssertEqual(resolve([Node(pid: 42, window: nil, isWindow: false,
            children: [Node(pid: 42, window: 7, isWindow: true)])])?.window, 7)
    }
    func testRejectsWrongProcessWindowAndMissingIdentity() {
        XCTAssertNil(resolve([Node(pid: 43, window: 7, isWindow: true)]))
        XCTAssertNil(resolve([Node(pid: 42, window: 8, isWindow: true)]))
        XCTAssertNil(resolve([Node(pid: nil, window: nil, isWindow: true)]))
        XCTAssertNil(resolve([Node(pid: 42, window: 7, isWindow: false)]))
    }
    func testSearchRemainsBounded() {
        var nested = Node(pid: 42, window: 7, isWindow: true)
        for _ in 0..<9 { nested = Node(pid: 42, window: nil, isWindow: false, children: [nested]) }
        XCTAssertNil(resolve([nested]))
        let wide = Array(repeating: Node(pid: 42, window: nil, isWindow: false), count: 250)
        XCTAssertNil(resolve(wide + [Node(pid: 42, window: 7, isWindow: true)]))
    }
    func testMaskedPasswordAcknowledgesInsertionWithoutPlaintext() {
        XCTAssertTrue(acknowledgesAXTextMutation(actualValue: "•••••",
            actualRange: CFRange(location: 5, length: 0), expectedValue: "abcde",
            expectedRange: CFRange(location: 5, length: 0), secure: true))
    }
    func testPlainTextAndStaleSecureEvidenceFailClosed() {
        for secure in [false, true] {
            XCTAssertFalse(acknowledgesAXTextMutation(actualValue: "wrong",
                actualRange: CFRange(location: 5, length: 0), expectedValue: "abcde",
                expectedRange: CFRange(location: 5, length: 0), secure: secure))
        }
        for value in [nil, "", "••••"] as [String?] {
            XCTAssertFalse(acknowledgesAXTextMutation(actualValue: value,
                actualRange: CFRange(location: 5, length: 0), expectedValue: "abcde",
                expectedRange: CFRange(location: 5, length: 0), secure: true))
        }
        XCTAssertFalse(acknowledgesAXTextMutation(actualValue: "•••••",
            actualRange: CFRange(location: 0, length: 5), expectedValue: "abcde",
            expectedRange: CFRange(location: 5, length: 0), secure: true))
    }
}