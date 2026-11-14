import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import OpenComputerUseKit

// OpenComputerUseKit is statically linked from the pinned, licensed source.
// No upstream executable, permission agent or Locked Use broker is launched.
@available(macOS 14.0, *)
enum ScreenControlMCP {
    private static let allowedTools: Set<String> = [
        "list_apps", "get_app_state", "click", "perform_secondary_action", "scroll",
        "drag", "type_text", "press_key", "set_value", "select_text", "query"
    ]

    static func run() {
        guard CaptureService.allowsComputerUseSession else { exit(1) }
        let application = NSApplication.shared
        application.setActivationPolicy(.prohibited)
        let parent = getppid()
        let watcher = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .global())
        watcher.setEventHandler { exit(0) }
        watcher.resume()
        defer { watcher.cancel() }
        guard getppid() == parent else { exit(1) }
        DispatchQueue.global(qos: .userInitiated).async {
            let server = StdioMCPServer()
            defer { server.endSession() }
            while let line = readLine(strippingNewline: true) {
                autoreleasepool {
                    let response = rejection(line) ?? server.handle(line: line)
                    if let response {
                        FileHandle.standardOutput.write(Data((response + "\n").utf8))
                    }
                }
            }
            exit(0)
        }
        application.run()
    }

    private static func rejection(_ line: String) -> String? {
        guard let payload = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
              payload["method"] as? String == "tools/call" else { return nil }
        let params = payload["params"] as? [String: Any] ?? [:]
        let tool = params["name"] as? String ?? ""
        let message: String
        if !allowedTools.contains(tool) {
            message = "Unsupported Screen Control tool."
        } else if !AXIsProcessTrusted() || !CGPreflightScreenCaptureAccess() {
            message = "Screen Control requires its own Accessibility and Screen Recording grants."
        } else {
            return nil
        }
        let result: [String: Any] = [
            "jsonrpc": "2.0", "id": payload["id"] ?? NSNull(),
            "result": ["content": [["type": "text", "text": message]], "isError": true]
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: result) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }
}
