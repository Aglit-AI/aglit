#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>
#import <React/RCTViewManager.h>
@interface RCT_EXTERN_MODULE(MobileVitreModule, RCTEventEmitter)
RCT_EXTERN_METHOD(exchange:(NSString *)identifier message:(NSString *)message resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(cancel:(NSString *)identifier)
RCT_EXTERN_METHOD(approve:(nonnull NSNumber *)identifier allow:(BOOL)allow)
RCT_EXTERN_METHOD(back:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(preview:(NSString *)message resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
@end
@interface RCT_EXTERN_REMAP_MODULE(MobileVitreView, MobileVitreViewManager, RCTViewManager)
RCT_EXPORT_VIEW_PROPERTY(onChange, RCTBubblingEventBlock)
@end
