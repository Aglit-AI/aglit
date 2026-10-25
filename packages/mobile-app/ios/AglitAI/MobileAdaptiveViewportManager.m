#import <React/RCTViewManager.h>

@interface RCT_EXTERN_REMAP_MODULE(AglitAdaptiveViewport, AglitAdaptiveViewportManager, RCTViewManager)
RCT_EXPORT_VIEW_PROPERTY(onViewportChange, RCTDirectEventBlock)
@end
