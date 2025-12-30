//
//  SharedKeychainModule.m
//  AglitAI
//
//  Objective-C bridge for SharedKeychainModule
//

#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(SharedKeychainModule, NSObject)

RCT_EXTERN_METHOD(storeEncryptionKey:(NSString *)privateKeyBase64
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(getEncryptionKey:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(deleteEncryptionKey:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(hasEncryptionKey:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

@end
