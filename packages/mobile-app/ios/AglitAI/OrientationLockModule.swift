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
            let targetOrientation = self.currentConcreteDeviceOrientation()
            AppDelegate.orientationLock = .all
            self.applyOrientation(targetOrientation, mask: self.mask(for: targetOrientation))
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
        let scenes = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .filter { $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive }
        if #available(iOS 16.0, *) {
            scenes
                .compactMap { $0.keyWindow?.rootViewController }
                .forEach { rootViewController in
                    rootViewController.setNeedsUpdateOfSupportedInterfaceOrientations()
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

    @objc
    static func requiresMainQueueSetup() -> Bool {
        true
    }
}
