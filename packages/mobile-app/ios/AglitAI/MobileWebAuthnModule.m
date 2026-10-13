#import <React/RCTBridgeModule.h>
#import <AuthenticationServices/AuthenticationServices.h>
#import <UIKit/UIKit.h>

@interface MobileWebAuthnModule : NSObject <RCTBridgeModule, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding>
@property(nonatomic, strong) ASAuthorizationController *controller;
@property(nonatomic, copy) NSString *owner;
@property(nonatomic, copy) RCTPromiseResolveBlock resolve;
@property(nonatomic, copy) RCTPromiseRejectBlock reject;
@end

@implementation MobileWebAuthnModule
RCT_EXPORT_MODULE();
+ (BOOL)requiresMainQueueSetup { return YES; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }

static NSData *decode(NSString *value) {
  if (![value isKindOfClass:NSString.class] || value.length > 131072) return nil;
  NSString *s = [[value stringByReplacingOccurrencesOfString:@"-" withString:@"+"] stringByReplacingOccurrencesOfString:@"_" withString:@"/"];
  while (s.length % 4) s = [s stringByAppendingString:@"="];
  return [[NSData alloc] initWithBase64EncodedString:s options:0];
}
static NSString *encode(NSData *data) {
  return [[[[data base64EncodedStringWithOptions:0] stringByReplacingOccurrencesOfString:@"+" withString:@"-"] stringByReplacingOccurrencesOfString:@"/" withString:@"_"] stringByReplacingOccurrencesOfString:@"=" withString:@""];
}
- (void)clear {
  self.controller.delegate = nil; self.controller.presentationContextProvider = nil;
  self.controller = nil; self.owner = nil; self.resolve = nil; self.reject = nil;
}
RCT_EXPORT_METHOD(capability:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  if (@available(iOS 17.4, *)) resolve(@{@"available": @YES, @"isUvpaa": @NO});
  else resolve(@{@"available": @NO, @"isUvpaa": @NO, @"reason": @"Native forwarding requires iOS 17.4 or later."});
}
RCT_EXPORT_METHOD(cancel:(NSString *)identifier) {
  if ([self.owner isEqualToString:identifier]) {
    RCTPromiseRejectBlock reject = self.reject;
    [self.controller cancel]; [self clear];
    if (reject) reject(@"AbortError", @"Canceled.", nil);
  }
}
RCT_EXPORT_METHOD(perform:(NSString *)identifier operation:(NSString *)operation optionsJson:(NSString *)json origin:(NSString *)origin resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  if (self.owner) { reject(@"InvalidStateError", @"Another credential request is active.", nil); return; }
  if (UIApplication.sharedApplication.applicationState != UIApplicationStateActive) { reject(@"AbortError", @"The app is not active.", nil); return; }
  if (@available(iOS 17.4, *)) {
    @try {
      if (identifier.length == 0 || identifier.length > 100 || [json lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > 131072 || origin.length > 2048 || ![@[@"get", @"create"] containsObject:operation]) @throw [NSException exceptionWithName:@"DataError" reason:nil userInfo:nil];
      NSDictionary *options = [NSJSONSerialization JSONObjectWithData:[json dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
      NSURLComponents *url = [NSURLComponents componentsWithString:origin];
      NSString *canonical = url.port ? [NSString stringWithFormat:@"https://%@:%@", url.host, url.port] : [@"https://" stringByAppendingString:url.host ?: @""];
      NSDictionary *extensions = options[@"extensions"];
      NSDictionary *override = extensions[@"remoteDesktopClientOverride"];
      NSData *challenge = decode(options[@"challenge"]);
      if (![options isKindOfClass:NSDictionary.class] || ![url.scheme isEqualToString:@"https"] || !url.host.length || url.user || url.password || ![origin isEqualToString:canonical] || ![override[@"origin"] isEqualToString:origin] || ![override[@"sameOriginWithAncestors"] isKindOfClass:NSNumber.class] || !challenge.length) @throw [NSException exceptionWithName:@"DataError" reason:nil userInfo:nil];
      for (NSString *key in extensions) if (![@[@"remoteDesktopClientOverride", @"credProps", @"appid"] containsObject:key]) @throw [NSException exceptionWithName:@"NotSupportedError" reason:@"This credential extension is not supported on iPhone." userInfo:nil];
      BOOL create = [operation isEqualToString:@"create"];
      NSString *rp = create ? options[@"rp"][@"id"] : options[@"rpId"];
      if (!rp) rp = url.host;
      if (![rp isKindOfClass:NSString.class] || !rp.length || (! [url.host isEqualToString:rp] && ![url.host hasSuffix:[@"." stringByAppendingString:rp]])) @throw [NSException exceptionWithName:@"SecurityError" reason:nil userInfo:nil];
      ASPublicKeyCredentialClientData *client = [[ASPublicKeyCredentialClientData alloc] initWithChallenge:challenge origin:origin];
      client.crossOrigin = [override[@"sameOriginWithAncestors"] boolValue] ? ASPublicKeyCredentialClientDataCrossOriginValueSameOriginWithAncestors : ASPublicKeyCredentialClientDataCrossOriginValueCrossOrigin;
      ASAuthorizationSecurityKeyPublicKeyCredentialProvider *keyProvider = [[ASAuthorizationSecurityKeyPublicKeyCredentialProvider alloc] initWithRelyingPartyIdentifier:rp];
      ASAuthorizationPlatformPublicKeyCredentialProvider *platformProvider = [[ASAuthorizationPlatformPublicKeyCredentialProvider alloc] initWithRelyingPartyIdentifier:rp];
      NSMutableArray<ASAuthorizationRequest *> *requests = [NSMutableArray array];
      NSString *attachment = options[@"authenticatorSelection"][@"authenticatorAttachment"];
      if (create) {
        NSDictionary *user = options[@"user"];
        NSData *userID = decode(user[@"id"]);
        if (!userID.length || userID.length > 64 || ![user[@"name"] isKindOfClass:NSString.class] || ![user[@"displayName"] isKindOfClass:NSString.class]) @throw [NSException exceptionWithName:@"DataError" reason:nil userInfo:nil];
        NSMutableArray *params = [NSMutableArray array];
        for (NSDictionary *parameter in options[@"pubKeyCredParams"]) {
          if (![parameter[@"type"] isEqualToString:@"public-key"] || ![parameter[@"alg"] isKindOfClass:NSNumber.class]) @throw [NSException exceptionWithName:@"DataError" reason:nil userInfo:nil];
          [params addObject:[[ASAuthorizationPublicKeyCredentialParameters alloc] initWithAlgorithm:[parameter[@"alg"] integerValue]]];
        }
        if (!params.count) @throw [NSException exceptionWithName:@"DataError" reason:nil userInfo:nil];
        NSString *verification = options[@"authenticatorSelection"][@"userVerification"] ?: @"preferred";
        NSString *attestation = options[@"attestation"] ?: @"none";
        if ([attestation isEqualToString:@"enterprise"]) @throw [NSException exceptionWithName:@"NotSupportedError" reason:nil userInfo:nil];
        NSMutableArray *excludedKeys = [NSMutableArray array], *excludedPlatform = [NSMutableArray array];
        for (NSDictionary *descriptor in options[@"excludeCredentials"] ?: @[]) {
          NSData *credentialID = decode(descriptor[@"id"]);
          if (!credentialID.length || ![descriptor[@"type"] isEqualToString:@"public-key"]) @throw [NSException exceptionWithName:@"DataError" reason:nil userInfo:nil];
          [excludedKeys addObject:[[ASAuthorizationSecurityKeyPublicKeyCredentialDescriptor alloc] initWithCredentialID:credentialID transports:@[]]];
          [excludedPlatform addObject:[[ASAuthorizationPlatformPublicKeyCredentialDescriptor alloc] initWithCredentialID:credentialID]];
        }
        if (![attachment isEqualToString:@"platform"]) {
          ASAuthorizationSecurityKeyPublicKeyCredentialRegistrationRequest *request = [keyProvider createCredentialRegistrationRequestWithClientData:client displayName:user[@"displayName"] name:user[@"name"] userID:userID];
          request.credentialParameters = params; request.excludedCredentials = excludedKeys;
          request.userVerificationPreference = verification; request.attestationPreference = attestation;
          request.residentKeyPreference = options[@"authenticatorSelection"][@"residentKey"] ?: ([options[@"authenticatorSelection"][@"requireResidentKey"] boolValue] ? @"required" : @"discouraged");
          [requests addObject:request];
        }
        if (![attachment isEqualToString:@"cross-platform"]) {
          BOOL supportsES256 = NO; for (NSDictionary *parameter in options[@"pubKeyCredParams"]) if ([parameter[@"alg"] integerValue] == -7) supportsES256 = YES;
          if (supportsES256) {
            ASAuthorizationPlatformPublicKeyCredentialRegistrationRequest *request = [platformProvider createCredentialRegistrationRequestWithClientData:client name:user[@"name"] userID:userID];
            request.excludedCredentials = excludedPlatform; request.displayName = user[@"displayName"]; request.userVerificationPreference = verification; request.attestationPreference = attestation;
            [requests addObject:request];
          } else if ([attachment isEqualToString:@"platform"]) @throw [NSException exceptionWithName:@"NotSupportedError" reason:@"This iPhone registration cannot preserve the requested algorithm or exclusion list." userInfo:nil];
        }
      } else {
        NSMutableArray *keyIDs = [NSMutableArray array], *platformIDs = [NSMutableArray array];
        for (NSDictionary *descriptor in options[@"allowCredentials"] ?: @[]) {
          NSData *credentialID = decode(descriptor[@"id"]);
          if (!credentialID.length || ![descriptor[@"type"] isEqualToString:@"public-key"]) @throw [NSException exceptionWithName:@"DataError" reason:nil userInfo:nil];
          [keyIDs addObject:[[ASAuthorizationSecurityKeyPublicKeyCredentialDescriptor alloc] initWithCredentialID:credentialID transports:@[]]];
          [platformIDs addObject:[[ASAuthorizationPlatformPublicKeyCredentialDescriptor alloc] initWithCredentialID:credentialID]];
        }
        ASAuthorizationSecurityKeyPublicKeyCredentialAssertionRequest *key = [keyProvider createCredentialAssertionRequestWithClientData:client];
        key.allowedCredentials = keyIDs; key.userVerificationPreference = options[@"userVerification"] ?: @"preferred";
        if (extensions[@"appid"]) {
          if (@available(iOS 17.5, *)) key.appID = extensions[@"appid"];
          else @throw [NSException exceptionWithName:@"NotSupportedError" reason:nil userInfo:nil];
        }
        [requests addObject:key];
        if (!extensions[@"appid"]) {
          ASAuthorizationPlatformPublicKeyCredentialAssertionRequest *platform = [platformProvider createCredentialAssertionRequestWithClientData:client];
          platform.allowedCredentials = platformIDs; platform.userVerificationPreference = options[@"userVerification"] ?: @"preferred";
          [requests addObject:platform];
        }
      }
      if (!requests.count) @throw [NSException exceptionWithName:@"NotSupportedError" reason:nil userInfo:nil];
      self.owner = identifier; self.resolve = resolve; self.reject = reject;
      self.controller = [[ASAuthorizationController alloc] initWithAuthorizationRequests:requests];
      self.controller.delegate = self; self.controller.presentationContextProvider = self;
      [self.controller performRequests];
    } @catch (NSException *exception) {
      [self clear]; reject([@[@"DataError", @"NotSupportedError", @"SecurityError"] containsObject:exception.name] ? exception.name : @"NotAllowedError", @"iOS could not authorize this remote website credential request. Browser credential capability may be required.", nil);
    }
  } else reject(@"NotSupportedError", @"iOS 17.4 is required.", nil);
}
- (ASPresentationAnchor)presentationAnchorForAuthorizationController:(ASAuthorizationController *)controller {
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) if ([scene isKindOfClass:UIWindowScene.class]) for (UIWindow *window in ((UIWindowScene *)scene).windows) if (window.isKeyWindow) return window;
  return nil;
}
- (void)authorizationController:(ASAuthorizationController *)controller didCompleteWithError:(NSError *)error {
  if (controller != self.controller) return;
  RCTPromiseRejectBlock reject = self.reject; [self clear];
  reject(error.code == ASAuthorizationErrorCanceled ? @"AbortError" : @"NotAllowedError", @"iOS declined the remote website credential request. Browser credential capability may be required.", nil);
}
- (void)authorizationController:(ASAuthorizationController *)controller didCompleteWithAuthorization:(ASAuthorization *)authorization {
  if (controller != self.controller) return;
  id credential = authorization.credential;
  NSMutableDictionary *response = [NSMutableDictionary dictionary], *extensionResults = [NSMutableDictionary dictionary]; NSData *credentialID = nil; NSString *attachment = nil;
  if ([credential isKindOfClass:ASAuthorizationSecurityKeyPublicKeyCredentialAssertion.class]) {
    ASAuthorizationSecurityKeyPublicKeyCredentialAssertion *c = credential;
    credentialID = c.credentialID; attachment = @"cross-platform";
    if (@available(iOS 17.5, *)) extensionResults[@"appid"] = @(c.appID);
    response[@"clientDataJSON"] = encode(c.rawClientDataJSON); response[@"authenticatorData"] = encode(c.rawAuthenticatorData); response[@"signature"] = encode(c.signature); response[@"userHandle"] = c.userID.length ? encode(c.userID) : NSNull.null;
  } else if ([credential isKindOfClass:ASAuthorizationPlatformPublicKeyCredentialAssertion.class]) {
    ASAuthorizationPlatformPublicKeyCredentialAssertion *c = credential;
    credentialID = c.credentialID; attachment = @"platform";
    response[@"clientDataJSON"] = encode(c.rawClientDataJSON); response[@"authenticatorData"] = encode(c.rawAuthenticatorData); response[@"signature"] = encode(c.signature); response[@"userHandle"] = c.userID.length ? encode(c.userID) : NSNull.null;
  } else if ([credential isKindOfClass:ASAuthorizationSecurityKeyPublicKeyCredentialRegistration.class]) {
    ASAuthorizationSecurityKeyPublicKeyCredentialRegistration *c = credential;
    credentialID = c.credentialID; attachment = @"cross-platform";
    response[@"clientDataJSON"] = encode(c.rawClientDataJSON); response[@"attestationObject"] = encode(c.rawAttestationObject);
  } else if ([credential isKindOfClass:ASAuthorizationPlatformPublicKeyCredentialRegistration.class]) {
    ASAuthorizationPlatformPublicKeyCredentialRegistration *c = credential;
    credentialID = c.credentialID; attachment = @"platform";
    response[@"clientDataJSON"] = encode(c.rawClientDataJSON); response[@"attestationObject"] = encode(c.rawAttestationObject);
  }
  RCTPromiseResolveBlock resolve = self.resolve; RCTPromiseRejectBlock reject = self.reject; [self clear];
  if (!credentialID.length) { reject(@"NotAllowedError", @"No public key credential returned.", nil); return; }
  NSDictionary *result = @{@"id": encode(credentialID), @"rawId": encode(credentialID), @"type": @"public-key", @"authenticatorAttachment": attachment, @"response": response, @"clientExtensionResults": extensionResults};
  NSData *json = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
  if (!json || json.length > 262144) { reject(@"DataError", @"Credential response is too large.", nil); return; }
  resolve([[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding]);
}
- (void)invalidate { if (self.owner) [self cancel:self.owner]; }
@end
