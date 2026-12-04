#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(PushNotificationEnvironmentModule, NSObject)

RCT_EXTERN_METHOD(recordMobileStartupTiming:(NSString *)stage metrics:(NSDictionary *)metrics)
RCT_EXTERN_METHOD(getAPNsEnvironment:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

@end
