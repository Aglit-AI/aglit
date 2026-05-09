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
    func unlockAll(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        DispatchQueue.main.async {
            AppDelegate.orientationLock = .all
            self.applyOrientation(nil, mask: .all)
            resolver(true)
        }
    }

    private func applyOrientation(_ targetOrientation: UIInterfaceOrientation?, mask: UIInterfaceOrientationMask) {
        if #available(iOS 16.0, *) {
            let preferences = UIWindowScene.GeometryPreferences.iOS(interfaceOrientations: mask)
            UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .forEach { scene in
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
