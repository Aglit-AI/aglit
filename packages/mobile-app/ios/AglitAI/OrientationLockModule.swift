import Foundation
import React
import UIKit

@objc(OrientationLockModule)
class OrientationLockModule: NSObject {
    @objc
    func lockLandscape(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        DispatchQueue.main.async {
            AppDelegate.orientationLock = .landscape
            self.applyOrientation(.landscapeRight, mask: .landscape)
            resolver(true)
        }
    }

    @objc
    func lockPortrait(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        DispatchQueue.main.async {
            AppDelegate.orientationLock = .portrait
            self.applyOrientation(.portrait, mask: .portrait)
            resolver(true)
        }
    }

    @objc
    func unlockAll(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        DispatchQueue.main.async {
            AppDelegate.orientationLock = .all
            self.applyOrientation(.portrait, mask: .all)
            resolver(true)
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

    private func applyOrientation(_ targetOrientation: UIInterfaceOrientation?, mask: UIInterfaceOrientationMask) {
        UIDevice.current.beginGeneratingDeviceOrientationNotifications()
        let scenes = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .filter { $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive }
        if #available(iOS 16.0, *) {
            scenes
                .compactMap { self.topViewController(from: $0.keyWindow?.rootViewController) }
                .forEach { viewController in
                    viewController.setNeedsUpdateOfSupportedInterfaceOrientations()
                }
            let preferences = UIWindowScene.GeometryPreferences.iOS(interfaceOrientations: mask)
            scenes.forEach { scene in
                scene.requestGeometryUpdate(preferences) { error in
                    NSLog("[OrientationLock] requestGeometryUpdate failed: \(error.localizedDescription)")
                }
            }
        }

        if let targetOrientation {
            UIDevice.current.setValue(targetOrientation.rawValue, forKey: "orientation")
        }

        UIViewController.attemptRotationToDeviceOrientation()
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
