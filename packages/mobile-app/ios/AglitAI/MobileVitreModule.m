#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>
#import <React/RCTViewManager.h>
@interface RCT_EXTERN_MODULE(MobileVitreModule, RCTEventEmitter)
RCT_EXTERN_METHOD(deleteProfiles:(NSString *)computer identifiers:(NSArray *)identifiers resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(getInitialBrowserURL:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(replyAccountForTab:(NSString *)tabId scopeId:(NSString *)scopeId viewId:(NSString *)viewId generation:(nonnull NSNumber *)generation document:(NSString *)document script:(NSString *)script resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(navigateForTab:(NSString *)tabId address:(NSString *)address resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(navigationForTab:(NSString *)tabId operation:(NSString *)operation resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(exchangeForTab:(NSString *)tabId identifier:(NSString *)identifier message:(NSString *)message resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(exchangeForTabWithLease:(NSString *)tabId identifier:(NSString *)identifier message:(NSString *)message lease:(NSString *)lease resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(cancelForTab:(NSString *)tabId identifier:(NSString *)identifier)
RCT_EXTERN_METHOD(approveForTab:(NSString *)tabId identifier:(nonnull NSNumber *)identifier allow:(BOOL)allow)
RCT_EXTERN_METHOD(backForTabWithLease:(NSString *)tabId lease:(NSString *)lease resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(backForTab:(NSString *)tabId resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(networkDiagnosticsForTab:(NSString *)tabId resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(loopbackForTab:(NSString *)tabId address:(NSString *)address resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(previewForTab:(NSString *)tabId message:(NSString *)message resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(exchange:(NSString *)identifier message:(NSString *)message resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(cancel:(NSString *)identifier)
RCT_EXTERN_METHOD(approve:(nonnull NSNumber *)identifier allow:(BOOL)allow)
RCT_EXTERN_METHOD(back:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(preview:(NSString *)message resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
@end
@interface RCT_EXTERN_REMAP_MODULE(MobileVitreView, MobileVitreViewManager, RCTViewManager)
RCT_EXPORT_VIEW_PROPERTY(onChange, RCTBubblingEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onAccountMessage, RCTBubblingEventBlock)
RCT_EXPORT_VIEW_PROPERTY(accountBridge, NSString)
RCT_EXPORT_VIEW_PROPERTY(tabId, NSString)
@end

@interface RCT_EXTERN_REMAP_MODULE(MobileVitreBrowserScope, MobileVitreBrowserScopeManager, RCTViewManager)
RCT_EXPORT_VIEW_PROPERTY(profileId, NSString)
RCT_EXPORT_VIEW_PROPERTY(computerId, NSString)
RCT_EXPORT_VIEW_PROPERTY(linuxHandle, NSString)
RCT_EXPORT_VIEW_PROPERTY(aglitCookies, NSString)
RCT_EXPORT_VIEW_PROPERTY(aglitOrigin, NSString)
@end
