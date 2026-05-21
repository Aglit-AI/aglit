#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(MobileVoiceSessionModule, NSObject)

RCT_EXTERN_METHOD(startVoiceSession:(NSDictionary *)options
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(stopVoiceSession:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(getCurrentVoiceSession:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

@end
