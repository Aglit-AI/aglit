import AppKit
import CoreGraphics
import Foundation
import ObjectiveC.runtime

struct ReadyResponse: Encodable {
    let type: String
    let displayId: UInt32
    let width: Int
    let height: Int
    let x: Int
    let y: Int
    let mirroredDisplayId: UInt32?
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

        VirtualDisplayController.disableMirroringIfNeeded(displayId: self.displayId)

        let fallbackBounds = CGRect(x: 0, y: 0, width: width, height: height)
        var resolvedBounds = VirtualDisplayController.waitForBounds(
            displayId: self.displayId,
            fallback: fallbackBounds,
            timeoutSeconds: 2.0
        )
        resolvedBounds = VirtualDisplayController.resolveVirtualBounds(
            displayId: self.displayId,
            defaultBounds: resolvedBounds
        )

        if resolvedBounds.width < 800 || resolvedBounds.height < 600 {
            logError("Virtual display bounds look too small (\(resolvedBounds.width)x\(resolvedBounds.height)); using fallback sizing.")
            resolvedBounds = VirtualDisplayController.resolveVirtualBounds(
                displayId: self.displayId,
                defaultBounds: fallbackBounds
            )
        }

        self.bounds = resolvedBounds
    }

    private static func resolveBounds(displayId: UInt32) -> CGRect? {
        let screens = NSScreen.screens
        let key = NSDeviceDescriptionKey("NSScreenNumber")
        for screen in screens {
            if let number = screen.deviceDescription[key] as? NSNumber, number.uint32Value == displayId {
                return screen.frame
            }
        }
        let cgBounds = CGDisplayBounds(CGDirectDisplayID(displayId))
        if cgBounds.width > 0 && cgBounds.height > 0 {
            return cgBounds
        }
        return nil
    }

    private static func waitForBounds(displayId: UInt32, fallback: CGRect, timeoutSeconds: Double) -> CGRect {
        let deadline = Date().addingTimeInterval(timeoutSeconds)
        while Date() < deadline {
            if let bounds = resolveBounds(displayId: displayId) {
                return bounds
            }
            Thread.sleep(forTimeInterval: 0.1)
        }
        return fallback
    }

    private static func resolveVirtualBounds(displayId: UInt32, defaultBounds: CGRect) -> CGRect {
        let maxDisplays = 16
        var activeCount: UInt32 = 0
        var displayList = [CGDirectDisplayID](repeating: 0, count: maxDisplays)
        let status = CGGetActiveDisplayList(UInt32(maxDisplays), &displayList, &activeCount)
        if status != .success {
            return defaultBounds
        }

        let mainDisplayId = CGMainDisplayID()
        let mainBounds = CGDisplayBounds(mainDisplayId)
        let virtualBounds = CGDisplayBounds(CGDirectDisplayID(displayId))
        logError("Main display bounds: \(mainBounds.origin.x),\(mainBounds.origin.y) \(mainBounds.size.width)x\(mainBounds.size.height)")
        logError("Virtual display bounds (raw): \(virtualBounds.origin.x),\(virtualBounds.origin.y) \(virtualBounds.size.width)x\(virtualBounds.size.height)")

        if virtualBounds.width <= 0 || virtualBounds.height <= 0 {
            return defaultBounds
        }

        let hasSameOrigin =
            virtualBounds.origin.x == mainBounds.origin.x &&
            virtualBounds.origin.y == mainBounds.origin.y &&
            virtualBounds.size.width == mainBounds.size.width &&
            virtualBounds.size.height == mainBounds.size.height

        if !hasSameOrigin {
            return virtualBounds
        }

        var maxX = mainBounds.origin.x + mainBounds.size.width
        for idx in 0..<Int(activeCount) {
            let candidate = displayList[idx]
            if candidate == displayId { continue }
            let bounds = CGDisplayBounds(candidate)
            maxX = max(maxX, bounds.origin.x + bounds.size.width)
        }

        let fallback = CGRect(
            x: maxX,
            y: mainBounds.origin.y,
            width: virtualBounds.size.width,
            height: virtualBounds.size.height
        )
        logError("Virtual display bounds overlapped primary; using fallback origin \(fallback.origin.x),\(fallback.origin.y)")
        return fallback
    }

    private static func disableMirroringIfNeeded(displayId: UInt32) {
        let mirrorTarget = CGDisplayMirrorsDisplay(CGDirectDisplayID(displayId))
        if mirrorTarget == 0 {
            return
        }

        logError("Virtual display is mirrored to display \(mirrorTarget); attempting to disable mirroring.")
        var config: CGDisplayConfigRef? = nil
        let beginStatus = CGBeginDisplayConfiguration(&config)
        if beginStatus != .success {
            logError("CGBeginDisplayConfiguration failed: \(beginStatus.rawValue)")
            return
        }

        guard let config = config else {
            logError("CGBeginDisplayConfiguration did not return config.")
            return
        }

        let mirrorStatus = CGConfigureDisplayMirrorOfDisplay(config, CGDirectDisplayID(displayId), 0)
        if mirrorStatus != .success {
            logError("CGConfigureDisplayMirrorOfDisplay failed: \(mirrorStatus.rawValue)")
        }

        let completeStatus = CGCompleteDisplayConfiguration(config, .permanently)
        if completeStatus != .success {
            logError("CGCompleteDisplayConfiguration failed: \(completeStatus.rawValue)")
        }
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
    y: Int(controller.bounds.origin.y),
    mirroredDisplayId: {
        let mirror = CGDisplayMirrorsDisplay(CGDirectDisplayID(controller.displayId))
        return mirror == 0 ? nil : mirror
    }()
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
