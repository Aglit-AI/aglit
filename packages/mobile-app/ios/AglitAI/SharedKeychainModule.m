//
//  SharedKeychainModule.m
//  AglitAI
//
//  Objective-C bridge for SharedKeychainModule
//

#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(SharedKeychainModule, NSObject)

RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(signSessionEd25519:(NSString *)encoded message:(NSString *)message)
RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(openSessionGCM:(NSArray *)key nonce:(NSString *)nonce ciphertext:(NSString *)ciphertext)
RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(sessionPublicKeyP256:(NSString *)encoded)
RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(deriveSessionP256:(NSString *)encoded peer:(NSString *)peer)

RCT_EXTERN_METHOD(storeEncryptionKey:(NSString *)privateKeyBase64
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(getEncryptionKey:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(deleteEncryptionKey:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(hasEncryptionKey:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(setNotificationTrust:(NSString *)userEmail
                  deviceId:(NSString *)deviceId
                  managedPublicKeyPem:(NSString *)managedPublicKeyPem
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(clearNotificationTrust:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(activateNotificationAccount:(NSString *)userEmail
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(setNotificationKeyFingerprint:(NSString *)publicKeyBase64
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(pendingNotificationActions:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(pendingNotificationApprovals:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(notificationApprovalDeadline:(NSString *)key
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(finishNotificationApproval:(NSString *)key
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(readNotificationServiceStages:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

RCT_EXTERN_METHOD(acknowledgeNotificationServiceStages:(NSArray *)stages
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)

@end
