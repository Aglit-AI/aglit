#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

@interface RCT_EXTERN_MODULE(MobileComputerExecutionModule, RCTEventEmitter)

RCT_EXTERN_METHOD(begin:(nonnull NSString *)identifier title:(nonnull NSString *)title
                  resolver:(RCTPromiseResolveBlock)resolver rejecter:(RCTPromiseRejectBlock)rejecter)
RCT_EXTERN_METHOD(getState:(nonnull NSString *)identifier
                  resolver:(RCTPromiseResolveBlock)resolver rejecter:(RCTPromiseRejectBlock)rejecter)
RCT_EXTERN_METHOD(progress:(nonnull NSString *)identifier)
RCT_EXTERN_METHOD(end:(nonnull NSString *)identifier success:(BOOL)success
                  resolver:(RCTPromiseResolveBlock)resolver rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(replaceSyncFile:(nonnull NSString *)source target:(nonnull NSString *)target
                  resolver:(RCTPromiseResolveBlock)resolver rejecter:(RCTPromiseRejectBlock)rejecter)

@end
