import AppKit
import Foundation
import ObjectiveC.runtime

struct ReadyResponse: Encodable {
    let type: String
    let displayId: UInt32
    let width: Int
    let height: Int
    let x: Int
    let y: Int
}

struct ErrorResponse: Encodable {
    let type: String
    let message: String
}

struct Command: Decodable {
    let type: String
}

final class VirtualDisplayController {
    private(set) var display: AnyObject
    private(set) var displayId: UInt32
    private(set) var bounds: CGRect

    init(width: Int, height: Int, name: String) throws {
        guard let descriptorClass = NSClassFromString("CGVirtualDisplayDescriptor") as? NSObject.Type else {
            throw NSError(domain: "VirtualDisplay", code: 1, userInfo: [NSLocalizedDescriptionKey: "CGVirtualDisplayDescriptor not available"])
        }
        guard let displayClass = NSClassFromString("CGVirtualDisplay") as? NSObject.Type else {
            throw NSError(domain: "VirtualDisplay", code: 2, userInfo: [NSLocalizedDescriptionKey: "CGVirtualDisplay not available"])
        }
        guard let settingsClass = NSClassFromString("CGVirtualDisplaySettings") as? NSObject.Type else {
            throw NSError(domain: "VirtualDisplay", code: 3, userInfo: [NSLocalizedDescriptionKey: "CGVirtualDisplaySettings not available"])
        }
        guard let modeClass = NSClassFromString("CGVirtualDisplayMode") as? NSObject.Type else {
            throw NSError(domain: "VirtualDisplay", code: 4, userInfo: [NSLocalizedDescriptionKey: "CGVirtualDisplayMode not available"])
        }

        let descriptor = descriptorClass.init()
        try VirtualDisplayController.sendMessageVoidInt(receiver: descriptor, selectorName: "setMaxPixelsWide:", value: width)
        try VirtualDisplayController.sendMessageVoidInt(receiver: descriptor, selectorName: "setMaxPixelsHigh:", value: height)
        try VirtualDisplayController.sendMessageVoidObject(receiver: descriptor, selectorName: "setName:", value: name as NSString)
        try VirtualDisplayController.sendMessageVoidInt(receiver: descriptor, selectorName: "setVendorID:", value: 0x1D0F)
        try VirtualDisplayController.sendMessageVoidInt(receiver: descriptor, selectorName: "setProductID:", value: 0xA9F1)
        try VirtualDisplayController.sendMessageVoidInt(receiver: descriptor, selectorName: "setSerialNumber:", value: 0x0001)
        let queue = DispatchQueue(label: "ai.aglit.virtual-display")
        if !VirtualDisplayController.trySendMessageVoidObject(receiver: descriptor, selectorName: "setQueue:", value: queue) {
            _ = VirtualDisplayController.trySendMessageVoidObject(receiver: descriptor, selectorName: "setDispatchQueue:", value: queue)
        }

        let initSelector = Selector(("initWithDescriptor:"))
        let displayInstance = try VirtualDisplayController.allocateInstance(of: displayClass)
        let displayObj = try VirtualDisplayController.sendMessageInitWithObject(
            receiver: displayInstance,
            selector: initSelector,
            object: descriptor
        )

        let settings = settingsClass.init()
        let modeSelector = Selector(("initWithWidth:height:refreshRate:"))
        let modeInstance = try VirtualDisplayController.allocateInstance(of: modeClass)
        let modeObj = try VirtualDisplayController.sendMessageInitWithDimensions(
            receiver: modeInstance,
            selector: modeSelector,
            width: CGFloat(width),
            height: CGFloat(height),
            refreshRate: 60.0
        )
        try VirtualDisplayController.sendMessageVoidObject(receiver: settings, selectorName: "setModes:", value: [modeObj] as NSArray)
        try VirtualDisplayController.sendMessageVoidBool(receiver: settings, selectorName: "setHiDPI:", value: false)

        let applySelector = Selector(("applySettings:"))
        VirtualDisplayController.sendMessageVoid(receiver: displayObj, selector: applySelector, object: settings)

        guard let idNumber = displayObj.value(forKey: "displayID") as? NSNumber else {
            throw NSError(domain: "VirtualDisplay", code: 5, userInfo: [NSLocalizedDescriptionKey: "displayID unavailable"])
        }

        self.display = displayObj
        self.displayId = idNumber.uint32Value
        self.bounds = VirtualDisplayController.resolveBounds(displayId: self.displayId) ?? CGRect(x: 0, y: 0, width: width, height: height)
    }

    private static func resolveBounds(displayId: UInt32) -> CGRect? {
        let screens = NSScreen.screens
        let key = NSDeviceDescriptionKey("NSScreenNumber")
        for screen in screens {
            if let number = screen.deviceDescription[key] as? NSNumber, number.uint32Value == displayId {
                return screen.frame
            }
        }
        return nil
    }

    private static func sendMessageInitWithObject(receiver: AnyObject, selector: Selector, object: AnyObject) throws -> AnyObject {
        typealias MsgSend = @convention(c) (AnyObject, Selector, AnyObject) -> Unmanaged<AnyObject>
        guard let method = class_getInstanceMethod(type(of: receiver), selector) else {
            throw NSError(domain: "VirtualDisplay", code: 6, userInfo: [NSLocalizedDescriptionKey: "Selector not available: \(NSStringFromSelector(selector))"])
        }
        let imp = method_getImplementation(method)
        let function = unsafeBitCast(imp, to: MsgSend.self)
        return function(receiver, selector, object).takeRetainedValue()
    }

    private static func sendMessageInitWithDimensions(receiver: AnyObject, selector: Selector, width: CGFloat, height: CGFloat, refreshRate: CGFloat) throws -> AnyObject {
        typealias MsgSend = @convention(c) (AnyObject, Selector, CGFloat, CGFloat, CGFloat) -> Unmanaged<AnyObject>
        guard let method = class_getInstanceMethod(type(of: receiver), selector) else {
            throw NSError(domain: "VirtualDisplay", code: 7, userInfo: [NSLocalizedDescriptionKey: "Selector not available: \(NSStringFromSelector(selector))"])
        }
        let imp = method_getImplementation(method)
        let function = unsafeBitCast(imp, to: MsgSend.self)
        return function(receiver, selector, width, height, refreshRate).takeRetainedValue()
    }

    private static func allocateInstance(of cls: AnyClass) throws -> AnyObject {
        let selector = Selector(("alloc"))
        guard let metaClass = object_getClass(cls) else {
            throw NSError(domain: "VirtualDisplay", code: 13, userInfo: [NSLocalizedDescriptionKey: "Meta-class not available for alloc"])
        }
        guard let method = class_getInstanceMethod(metaClass, selector) else {
            throw NSError(domain: "VirtualDisplay", code: 14, userInfo: [NSLocalizedDescriptionKey: "alloc selector not available"])
        }
        typealias MsgSend = @convention(c) (AnyClass, Selector) -> AnyObject
        let imp = method_getImplementation(method)
        let function = unsafeBitCast(imp, to: MsgSend.self)
        return function(cls, selector)
    }

    private static func sendMessageVoid(receiver: AnyObject, selector: Selector, object: AnyObject) {
        typealias MsgSend = @convention(c) (AnyObject, Selector, AnyObject) -> Void
        guard let method = class_getInstanceMethod(type(of: receiver), selector) else {
            logError("Selector not available: \(NSStringFromSelector(selector))")
            return
        }
        let imp = method_getImplementation(method)
        let function = unsafeBitCast(imp, to: MsgSend.self)
        function(receiver, selector, object)
    }

    private static func sendMessageVoidInt(
        receiver: AnyObject,
        selectorName: String,
        value: Int
    ) throws {
        let selector = Selector(selectorName)
        guard let method = class_getInstanceMethod(type(of: receiver), selector) else {
            throw NSError(domain: "VirtualDisplay", code: 10, userInfo: [NSLocalizedDescriptionKey: "Selector not available: \(selectorName)"])
        }
        typealias MsgSend = @convention(c) (AnyObject, Selector, Int) -> Void
        let imp = method_getImplementation(method)
        let function = unsafeBitCast(imp, to: MsgSend.self)
        function(receiver, selector, value)
    }

    private static func sendMessageVoidBool(
        receiver: AnyObject,
        selectorName: String,
        value: Bool
    ) throws {
        let selector = Selector(selectorName)
        guard let method = class_getInstanceMethod(type(of: receiver), selector) else {
            throw NSError(domain: "VirtualDisplay", code: 11, userInfo: [NSLocalizedDescriptionKey: "Selector not available: \(selectorName)"])
        }
        typealias MsgSend = @convention(c) (AnyObject, Selector, Bool) -> Void
        let imp = method_getImplementation(method)
        let function = unsafeBitCast(imp, to: MsgSend.self)
        function(receiver, selector, value)
    }

    private static func sendMessageVoidObject(
        receiver: AnyObject,
        selectorName: String,
        value: AnyObject
    ) throws {
        let selector = Selector(selectorName)
        guard let method = class_getInstanceMethod(type(of: receiver), selector) else {
            throw NSError(domain: "VirtualDisplay", code: 12, userInfo: [NSLocalizedDescriptionKey: "Selector not available: \(selectorName)"])
        }
        typealias MsgSend = @convention(c) (AnyObject, Selector, AnyObject) -> Void
        let imp = method_getImplementation(method)
        let function = unsafeBitCast(imp, to: MsgSend.self)
        function(receiver, selector, value)
    }

    private static func trySendMessageVoidObject(
        receiver: AnyObject,
        selectorName: String,
        value: AnyObject
    ) -> Bool {
        let selector = Selector(selectorName)
        guard let method = class_getInstanceMethod(type(of: receiver), selector) else {
            return false
        }
        typealias MsgSend = @convention(c) (AnyObject, Selector, AnyObject) -> Void
        let imp = method_getImplementation(method)
        let function = unsafeBitCast(imp, to: MsgSend.self)
        function(receiver, selector, value)
        return true
    }
}

func logError(_ message: String) {
    FileHandle.standardError.write((message + "\n").data(using: .utf8) ?? Data())
}

func writeJSON<T: Encodable>(_ value: T) {
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(value) {
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write("\n".data(using: .utf8) ?? Data())
    }
}

let defaultWidth = 1920
let defaultHeight = 1080

let controller: VirtualDisplayController
let creationQueue = DispatchQueue(label: "ai.aglit.virtual-display.create", qos: .userInitiated)
let creationSemaphore = DispatchSemaphore(value: 0)
var creationError: String? = nil
var createdController: VirtualDisplayController? = nil

creationQueue.async {
    do {
        logError("Creating virtual display...")
        createdController = try VirtualDisplayController(width: defaultWidth, height: defaultHeight, name: "Aglit Virtual Display")
    } catch {
        creationError = error.localizedDescription
    }
    creationSemaphore.signal()
}

let creationTimeoutSeconds = 6.0
if creationSemaphore.wait(timeout: .now() + creationTimeoutSeconds) == .timedOut {
    writeJSON(ErrorResponse(type: "error", message: "Virtual display creation timed out"))
    exit(1)
}

if let errorMessage = creationError {
    writeJSON(ErrorResponse(type: "error", message: errorMessage))
    exit(1)
}

guard let resolvedController = createdController else {
    writeJSON(ErrorResponse(type: "error", message: "Virtual display creation failed"))
    exit(1)
}

controller = resolvedController

writeJSON(ReadyResponse(
    type: "ready",
    displayId: controller.displayId,
    width: Int(controller.bounds.width),
    height: Int(controller.bounds.height),
    x: Int(controller.bounds.origin.x),
    y: Int(controller.bounds.origin.y)
))

let stdin = FileHandle.standardInput
let dataAvailable = DispatchSemaphore(value: 0)
var shouldExit = false

let readQueue = DispatchQueue(label: "ai.aglit.virtual-display.stdin")
readQueue.async {
    while true {
        let data = stdin.availableData
        if data.isEmpty {
            shouldExit = true
            dataAvailable.signal()
            break
        }
        if let line = String(data: data, encoding: .utf8) {
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty { continue }
            if let payload = trimmed.data(using: .utf8), let cmd = try? JSONDecoder().decode(Command.self, from: payload) {
                if cmd.type == "shutdown" {
                    shouldExit = true
                    dataAvailable.signal()
                    break
                }
            }
        }
    }
}

while !shouldExit {
    dataAvailable.wait()
}
