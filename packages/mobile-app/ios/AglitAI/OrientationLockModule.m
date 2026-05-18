#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(OrientationLockModule, NSObject)

RCT_EXTERN_METHOD(lockLandscape:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(lockPortrait:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(unlockAll:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

@end
