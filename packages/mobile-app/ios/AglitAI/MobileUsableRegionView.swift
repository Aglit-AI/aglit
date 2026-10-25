import UIKit

/// Measures local view geometry only. The React subtree stays mounted as it resizes.
class MobileUsableRegionView: UIView {
  var onGeometryChange: ((CGRect, CGSize) -> Void)? {
    didSet {
      lastGeometry = nil
      setNeedsUpdateConstraints()
      setNeedsLayout()
    }
  }

  private var preferredCenter: CGPoint?
  private var lastGeometry: (CGRect, CGSize)?

  override func updateConstraints() {
    // UIKit tracks these reads and invalidates constraints when a fold or camera changes.
    publishGeometry()
    super.updateConstraints()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    publishGeometry()
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    setNeedsUpdateConstraints()
  }

  private func publishGeometry() {
    guard bounds.width > 0, bounds.height > 0 else { return }
    var regions: [CGRect] = []
    if #available(iOS 27.1, *) {
      // Frames already include the system's margins and use this view's coordinates.
      let divisions = reservedRegions(kind: .division, options: .includeInactive)
      // Ordinary phones retain their existing safe-area layout. Presence of a
      // division, including an inactive fold, identifies the adaptive surface.
      if !divisions.isEmpty {
        regions = (divisions.filter(\.isActive) + reservedRegions(kind: .occlusion)).map(\.frame)
      }
    }
    let anchor = preferredCenter.map {
      CGPoint(x: bounds.minX + $0.x * bounds.width, y: bounds.minY + $0.y * bounds.height)
    }
    let viewport = Self.usableRect(in: bounds, excluding: regions, near: anchor)
    if viewport == bounds {
      preferredCenter = nil
    } else if !viewport.isEmpty {
      preferredCenter = CGPoint(
        x: (viewport.midX - bounds.minX) / bounds.width,
        y: (viewport.midY - bounds.minY) / bounds.height
      )
    }
    if let previous = lastGeometry, previous.0 == viewport, previous.1 == bounds.size { return }
    lastGeometry = (viewport, bounds.size)
    onGeometryChange?(viewport.offsetBy(dx: -bounds.minX, dy: -bounds.minY), bounds.size)
  }

  /// Keep one contiguous pane clear of every reserved region, preferring the current side.
  static func usableRect(in bounds: CGRect, excluding regions: [CGRect], near anchor: CGPoint?) -> CGRect {
    var candidates = [bounds]
    for region in regions {
      candidates = candidates.flatMap { rect -> [CGRect] in
        let cut = rect.intersection(region)
        guard !cut.isNull, !cut.isEmpty else { return [rect] }
        return [
          CGRect(x: rect.minX, y: rect.minY, width: rect.width, height: cut.minY - rect.minY),
          CGRect(x: rect.minX, y: cut.maxY, width: rect.width, height: rect.maxY - cut.maxY),
          CGRect(x: rect.minX, y: rect.minY, width: cut.minX - rect.minX, height: rect.height),
          CGRect(x: cut.maxX, y: rect.minY, width: rect.maxX - cut.maxX, height: rect.height),
        ].filter { $0.width > 0 && $0.height > 0 }
      }
      // Remove duplicate and contained rectangles before the next region is applied.
      var distinct: [CGRect] = []
      for rect in candidates where !distinct.contains(rect) { distinct.append(rect) }
      candidates = distinct.filter { rect in
        !distinct.contains { other in other != rect && other.contains(rect) }
      }
    }
    let largestArea = candidates.map { $0.width * $0.height }.max() ?? 0
    // Keep the same side until it becomes substantially smaller than the alternative.
    let preferred = anchor.map { point in
      candidates.filter { $0.contains(point) && $0.width * $0.height >= largestArea / 2 }
    } ?? []
    let choices = preferred.isEmpty ? candidates : preferred
    // Keep the first candidate on an area tie so a centered fold does not switch sides.
    return choices.reduce(CGRect.zero) { best, rect in
      rect.width * rect.height > best.width * best.height ? rect : best
    }
  }
}
