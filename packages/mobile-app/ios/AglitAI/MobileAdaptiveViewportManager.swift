import React
import UIKit

@objc(AglitAdaptiveViewportManager)
class AglitAdaptiveViewportManager: RCTViewManager {
  override static func requiresMainQueueSetup() -> Bool { true }

  override func view() -> UIView! { MobileAdaptiveViewportView() }
}

private final class MobileAdaptiveViewportView: MobileUsableRegionView {
  @objc var onViewportChange: RCTDirectEventBlock? {
    didSet {
      onGeometryChange = { [weak self] rect, size in
        self?.onViewportChange?([
          "x": rect.minX, "y": rect.minY,
          "width": rect.width, "height": rect.height,
          "containerWidth": size.width, "containerHeight": size.height,
        ])
      }
    }
  }
}
