// Native file drag adapted from iFurySt/open-computer-use, PermissionOnboardingApp.swift.
// Copyright (c) 2026 Leo. MIT license: see the bundled Open Computer Use LICENSE.
import AppKit
import ApplicationServices
import CoreGraphics

@MainActor
enum ScreenControlPermissionPanel {
    private static var window: NSPanel?
    private static var timer: Timer?

    static var isVisible: Bool { window?.isVisible == true }

    static func show(bundleURL: URL, accessibility: Bool) {
        timer?.invalidate()
        window?.close()
        let name = Bundle(url: bundleURL)?.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String
            ?? bundleURL.deletingPathExtension().lastPathComponent
        let panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 360, height: 150),
            styleMask: [.titled, .closable, .nonactivatingPanel],
            backing: .buffered, defer: false
        )
        panel.isReleasedWhenClosed = false
        panel.title = accessibility ? "Allow clicks and typing" : "Share your screen"
        panel.level = .floating
        let instructions = NSTextField(wrappingLabelWithString:
            "Drag this app into the System Settings list. Follow the macOS prompt to allow access.")
        let tile = ScreenControlDragTile(bundleURL: bundleURL, name: name)
        let stack = NSStackView(views: [instructions, tile])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 12
        stack.edgeInsets = NSEdgeInsets(top: 16, left: 16, bottom: 16, right: 16)
        panel.contentView = stack
        tile.widthAnchor.constraint(equalToConstant: 328).isActive = true
        tile.heightAnchor.constraint(equalToConstant: 50).isActive = true
        if let screen = NSScreen.main?.visibleFrame {
            panel.setFrameOrigin(NSPoint(x: screen.maxX - panel.frame.width - 24, y: screen.midY))
        }
        window = panel
        panel.orderFrontRegardless()
        let deadline = Date().addingTimeInterval(120)
        timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { tick in
            MainActor.assumeIsolated {
                if !panel.isVisible || Date() >= deadline ||
                    (accessibility ? AXIsProcessTrusted() : CGPreflightScreenCaptureAccess()) {
                    tick.invalidate()
                    panel.close()
                }
            }
        }
    }
}

@MainActor
private final class ScreenControlDragTile: NSView, NSDraggingSource {
    private let bundleURL: URL
    private let name: String
    private let icon: NSImage

    init(bundleURL: URL, name: String) {
        self.bundleURL = bundleURL
        self.name = name
        self.icon = NSWorkspace.shared.icon(forFile: bundleURL.path)
        super.init(frame: .zero)
        wantsLayer = true
        layer?.cornerRadius = 9
        layer?.borderWidth = 1
        layer?.borderColor = NSColor.separatorColor.cgColor
        setAccessibilityLabel("Drag " + name + " into System Settings")
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override func draw(_ dirtyRect: NSRect) {
        icon.draw(in: NSRect(x: 12, y: 9, width: 32, height: 32))
        name.draw(at: NSPoint(x: 54, y: 15), withAttributes: [
            .font: NSFont.systemFont(ofSize: 14, weight: .semibold),
            .foregroundColor: NSColor.labelColor
        ])
    }

    override func resetCursorRects() {
        addCursorRect(bounds, cursor: .openHand)
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDragged(with event: NSEvent) {
        let item = NSDraggingItem(pasteboardWriter: bundleURL as NSURL)
        item.setDraggingFrame(bounds, contents: icon)
        beginDraggingSession(with: [item], event: event, source: self)
            .animatesToStartingPositionsOnCancelOrFail = true
    }

    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        .copy
    }
}
