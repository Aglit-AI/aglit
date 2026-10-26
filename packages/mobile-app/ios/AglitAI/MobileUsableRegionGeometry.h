#import <UIKit/UIKit.h>

// The build SDK must declare the typed APIs; runtime availability alone does
// not make them visible to an older SDK's Swift compiler.
static inline NSArray<NSValue *> * _Nonnull AglitAdaptiveReservedRegionFrames(UIView * _Nonnull view) {
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 270100
  if (@available(iOS 27.1, *)) {
    NSArray<UIViewReservedRegion *> *divisions = [view reservedRegionsOfKind:[UIViewReservedRegionKind divisionRegionKind]
                                                                    options:UIViewReservedRegionQueryOptionsIncludeInactive];
    // An inactive division still identifies the adaptive surface. Ordinary
    // phones keep their existing safe-area layout and return no exclusions.
    if (divisions.count > 0) {
      NSMutableArray<NSValue *> *frames = [NSMutableArray array];
      for (UIViewReservedRegion *region in divisions) {
        if (region.isActive) [frames addObject:[NSValue valueWithCGRect:region.frame]];
      }
      for (UIViewReservedRegion *region in [view reservedRegionsOfKind:[UIViewReservedRegionKind occlusionRegionKind]]) {
        [frames addObject:[NSValue valueWithCGRect:region.frame]];
      }
      return frames;
    }
  }
#endif
  return @[];
}
