import Foundation
import React
import UIKit

@objc(OrientationLockModule)
class OrientationLockModule: NSObject {
    @objc weak var bridge: RCTBridge?
    private weak var orientationView: UIView?

    @objc
    func lockLandscape(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        requestOrientation(.landscapeLeft, mask: .landscapeLeft, viewTag: nil, resolver: resolver)
    }

    @objc
    func lockPortrait(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        requestOrientation(.portrait, mask: .portrait, viewTag: nil, resolver: resolver)
    }

    @objc
    func unlockAll(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        requestOrientation(nil, mask: .all, viewTag: nil, resolver: resolver)
    }

    @objc
    func lockLandscapeForView(_ viewTag: NSNumber, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        requestOrientation(.landscapeLeft, mask: .landscapeLeft, viewTag: viewTag, resolver: resolver)
    }

    @objc
    func lockPortraitForView(_ viewTag: NSNumber, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        requestOrientation(.portrait, mask: .portrait, viewTag: viewTag, resolver: resolver)
    }

    @objc
    func unlockAllForView(_ viewTag: NSNumber, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        requestOrientation(nil, mask: .all, viewTag: viewTag, resolver: resolver)
    }

    private func requestOrientation(
        _ targetOrientation: UIInterfaceOrientation?,
        mask: UIInterfaceOrientationMask,
        viewTag: NSNumber?,
        resolver: @escaping RCTPromiseResolveBlock
    ) {
        DispatchQueue.main.async {
            if let viewTag {
                self.orientationView = self.bridge?.uiManager.view(forReactTag: viewTag)
            }
            guard let window = self.orientationView?.window else {
                // An old JS bundle or a pre-layout request has no scene authority.
                resolver(false)
                return
            }
            self.applyOrientation(targetOrientation, mask: mask, window: window) {
                resolver(true)
            }
        }
    }

    private func currentConcreteDeviceOrientation() -> UIInterfaceOrientation {
        switch UIDevice.current.orientation {
        case .landscapeLeft:
            return .landscapeRight
        case .landscapeRight:
            return .landscapeLeft
        case .portraitUpsideDown:
            return .portraitUpsideDown
        case .portrait:
            return .portrait
        default:
            return .portrait
        }
    }

    private func mask(for orientation: UIInterfaceOrientation) -> UIInterfaceOrientationMask {
        switch orientation {
        case .landscapeLeft, .landscapeRight:
            return .landscape
        case .portraitUpsideDown:
            return .portraitUpsideDown
        default:
            return .portrait
        }
    }

    private func applyOrientation(
        _ targetOrientation: UIInterfaceOrientation?,
        mask: UIInterfaceOrientationMask,
        window: UIWindow,
        completion: @escaping () -> Void
    ) {
        AppDelegate.orientationLock = mask

        if #available(iOS 16.0, *), let scene = window.windowScene {
            self.topViewController(from: window.rootViewController)?
                .setNeedsUpdateOfSupportedInterfaceOrientations()
            let preferences = UIWindowScene.GeometryPreferences.iOS(interfaceOrientations: mask)
            scene.requestGeometryUpdate(preferences) { error in
                NSLog("[OrientationLock] requestGeometryUpdate failed: \(error.localizedDescription)")
            }
        } else if let targetOrientation {
            UIDevice.current.beginGeneratingDeviceOrientationNotifications()
            UIDevice.current.setValue(targetOrientation.rawValue, forKey: "orientation")
        }

        UIViewController.attemptRotationToDeviceOrientation()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.75) {
            completion()
        }
    }

    private func topViewController(from rootViewController: UIViewController?) -> UIViewController? {
        var topViewController = rootViewController
        while let presentedViewController = topViewController?.presentedViewController {
            topViewController = presentedViewController
        }
        return topViewController
    }

    @objc
    static func requiresMainQueueSetup() -> Bool {
        true
    }
}
