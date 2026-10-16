#import <React/RCTBridgeModule.h>
#import <UIKit/UIKit.h>
#import <CoreNFC/CoreNFC.h>
#import <CommonCrypto/CommonDigest.h>
#import <YubiKit/YubiKit.h>
#import <os/log.h>

// The hardware-key provider does not request arbitrary-site iCloud credentials.
@interface MobileWebAuthnModule : NSObject <RCTBridgeModule, YKFManagerDelegate>
@property(nonatomic, copy) NSString *owner;
@property(nonatomic, copy) RCTPromiseResolveBlock resolve;
@property(nonatomic, copy) RCTPromiseRejectBlock reject;
@property(nonatomic, strong) NSDictionary *options;
@property(nonatomic, strong) NSData *clientData;
@property(nonatomic, copy) NSString *rpID;
@property(nonatomic, copy) NSString *pin;
@property(nonatomic, strong) id<YKFConnectionProtocol> connection;
@property(nonatomic, copy) NSString *transport;
@property(nonatomic, strong) YKFFIDO2Session *session;
@property(nonatomic, strong) UIAlertController *prompt;
@end

@implementation MobileWebAuthnModule
RCT_EXPORT_MODULE();
+ (BOOL)requiresMainQueueSetup { return YES; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }

static NSData *decode(NSString *value) {
  if (![value isKindOfClass:NSString.class] || !value.length || value.length > 131072) return nil;
  NSString *s = [[value stringByReplacingOccurrencesOfString:@"-" withString:@"+"] stringByReplacingOccurrencesOfString:@"_" withString:@"/"];
  while (s.length % 4) s = [s stringByAppendingString:@"="];
  return [[NSData alloc] initWithBase64EncodedString:s options:0];
}
static NSString *encode(NSData *data) {
  return [[[[data base64EncodedStringWithOptions:0] stringByReplacingOccurrencesOfString:@"+" withString:@"-"] stringByReplacingOccurrencesOfString:@"/" withString:@"_"] stringByReplacingOccurrencesOfString:@"=" withString:@""];
}
- (UIViewController *)presenter {
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:UIWindowScene.class] || scene.activationState != UISceneActivationStateForegroundActive) continue;
    for (UIWindow *window in ((UIWindowScene *)scene).windows) if (window.isKeyWindow) {
      UIViewController *controller = window.rootViewController;
      while (controller.presentedViewController) controller = controller.presentedViewController;
      return controller;
    }
  }
  return nil;
}
- (void)closeHardwareKey {
  [self.session clearUserVerification]; self.session = nil;
  if ([self.connection isKindOfClass:YKFNFCConnection.class]) [(YKFNFCConnection *)self.connection cancelCommands];
  else if ([self.connection isKindOfClass:YKFAccessoryConnection.class]) [(YKFAccessoryConnection *)self.connection cancelCommands];
  self.connection = nil;
  if (YubiKitManager.shared.delegate == self) {
    YubiKitManager.shared.delegate = nil;
    [YubiKitManager.shared stopNFCConnection];
    [YubiKitManager.shared stopAccessoryConnection];
  }
}
- (void)clear {
  self.owner = nil;
  [self closeHardwareKey];
  for (UITextField *field in self.prompt.textFields) field.text = @"";
  [self.prompt dismissViewControllerAnimated:NO completion:nil]; self.prompt = nil;
  self.pin = nil; self.options = nil; self.clientData = nil; self.rpID = nil; self.transport = nil;
  self.resolve = nil; self.reject = nil;
}
- (void)fail:(NSString *)name message:(NSString *)message {
  os_log(OS_LOG_DEFAULT, "AglitSecurityKey stage=failed class=%{public}@", name);
  RCTPromiseRejectBlock reject = self.reject; [self clear];
  if (reject) reject(name, message, nil);
}
RCT_EXPORT_METHOD(capability:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  BOOL available = NFCTagReaderSession.readingAvailable || YubiKitDeviceCapabilities.supportsMFIAccessoryKey;
  resolve(@{@"available": @(available), @"isUvpaa": @NO,
    @"reason": available ? @"Use an NFC FIDO2 key or a supported Lightning security key. USB-C FIDO2 and iCloud passkeys are unavailable in this provider." : @"This device cannot use NFC or supported Lightning security keys. Use the Aglit desktop app."});
}
RCT_EXPORT_METHOD(cancel:(NSString *)identifier) {
  if ([self.owner isEqualToString:identifier]) [self fail:@"AbortError" message:@"Security-key request canceled."];
}
RCT_EXPORT_METHOD(perform:(NSString *)identifier operation:(NSString *)operation optionsJson:(NSString *)json origin:(NSString *)origin resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  if (self.owner) { reject(@"InvalidStateError", @"Another security-key request is active.", nil); return; }
  if (!NFCTagReaderSession.readingAvailable && !YubiKitDeviceCapabilities.supportsMFIAccessoryKey) { reject(@"NotSupportedError", @"An NFC-capable iPhone or supported Lightning accessory is required.", nil); return; }
  if (UIApplication.sharedApplication.applicationState != UIApplicationStateActive) { reject(@"AbortError", @"The app is not active.", nil); return; }
  // Initial hardware release supports signing in with existing keys only.
  if (![operation isEqualToString:@"get"]) { reject(@"NotSupportedError", @"Register the security key with the website first. Mobile key registration is not available yet.", nil); return; }
  @try {
    if (!identifier.length || identifier.length > 100 || [json lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > 131072 || origin.length > 2048) @throw @"DataError";
    id parsed = [NSJSONSerialization JSONObjectWithData:[json dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
    if (![parsed isKindOfClass:NSDictionary.class]) @throw @"DataError";
    NSDictionary *options = parsed, *extensions = options[@"extensions"];
    if (![extensions isKindOfClass:NSDictionary.class]) @throw @"DataError";
    NSDictionary *override = extensions[@"remoteDesktopClientOverride"];
    NSURLComponents *url = [NSURLComponents componentsWithString:origin];
    NSString *canonical = url.port ? [NSString stringWithFormat:@"https://%@:%@", url.host, url.port] : [@"https://" stringByAppendingString:url.host ?: @""];
    if (![override isKindOfClass:NSDictionary.class] || ![url.scheme isEqualToString:@"https"] || !url.host.length || url.user || url.password || ![origin isEqualToString:canonical] || ![override[@"origin"] isEqualToString:origin] || ![override[@"sameOriginWithAncestors"] isKindOfClass:NSNumber.class]) @throw @"SecurityError";
    // Never silently discard requested authenticator extensions.
    for (NSString *key in extensions) if (![key isEqualToString:@"remoteDesktopClientOverride"]) @throw @"NotSupportedError";
    NSString *rp = options[@"rpId"] ?: url.host;
    if (![rp isKindOfClass:NSString.class] || !rp.length || (![url.host isEqualToString:rp] && ![url.host hasSuffix:[@"." stringByAppendingString:rp]])) @throw @"SecurityError";
    NSData *challenge = decode(options[@"challenge"]);
    NSString *verification = options[@"userVerification"] ?: @"preferred";
    if (!challenge.length || ![@[@"required", @"preferred", @"discouraged"] containsObject:verification]) @throw @"DataError";
    id allowed = options[@"allowCredentials"];
    if (allowed && (![allowed isKindOfClass:NSArray.class] || [allowed count] > 64)) @throw @"DataError";
    for (id descriptor in allowed) if (![descriptor isKindOfClass:NSDictionary.class] || ![descriptor[@"type"] isEqualToString:@"public-key"] || !decode(descriptor[@"id"]).length) @throw @"DataError";
    if (YubiKitManager.shared.delegate && YubiKitManager.shared.delegate != self) { reject(@"InvalidStateError", @"Another hardware-key connection is active.", nil); return; }
    self.clientData = [NSJSONSerialization dataWithJSONObject:@{@"type": @"webauthn.get", @"challenge": encode(challenge), @"origin": origin, @"crossOrigin": @(![override[@"sameOriginWithAncestors"] boolValue])} options:0 error:nil];
    self.owner = identifier; self.resolve = resolve; self.reject = reject; self.options = options; self.rpID = rp;
    [self startHardwareKey];
  } @catch (id error) {
    if (self.owner) [self clear];
    reject([error isKindOfClass:NSString.class] ? error : @"DataError", @"This security-key request is invalid or uses an unsupported credential extension.", nil);
  }
}
- (void)startHardwareKey {
  if (!self.owner || UIApplication.sharedApplication.applicationState != UIApplicationStateActive) { [self fail:@"AbortError" message:@"The app is not active."]; return; }
  YubiKitManager.shared.delegate = self;
  if (![self.transport isEqualToString:@"nfc"] && YubiKitDeviceCapabilities.supportsMFIAccessoryKey) {
    os_log(OS_LOG_DEFAULT, "AglitSecurityKey stage=accessory-started");
    [YubiKitManager.shared startAccessoryConnection];
  }
  if (![self.transport isEqualToString:@"accessory"] && NFCTagReaderSession.readingAvailable) {
    os_log(OS_LOG_DEFAULT, "AglitSecurityKey stage=nfc-started");
    [YubiKitManager.shared startNFCConnection];
  }
}
- (void)askForPIN:(NSString *)identifier {
  [self closeHardwareKey];
  os_log(OS_LOG_DEFAULT, "AglitSecurityKey stage=pin-ui-wait");
  [self presentPINWhenReady:identifier remaining:30];
}
- (void)presentPINWhenReady:(NSString *)identifier remaining:(NSUInteger)remaining {
  if (![self.owner isEqualToString:identifier]) return;
  if (UIApplication.sharedApplication.applicationState == UIApplicationStateBackground) { [self fail:@"AbortError" message:@"The app is not active."]; return; }
  UIViewController *presenter = [self presenter];
  // Dismissing the system NFC reader can leave the app temporarily inactive.
  // Wait for presentation readiness, never retrying a PIN verification command.
  if (!presenter || UIApplication.sharedApplication.applicationState != UIApplicationStateActive || presenter.isBeingDismissed || presenter.transitionCoordinator) {
    if (!remaining) { [self fail:@"AbortError" message:@"The security-key PIN prompt could not open."]; return; }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
      [self presentPINWhenReady:identifier remaining:remaining - 1];
    });
    return;
  }
  os_log(OS_LOG_DEFAULT, "AglitSecurityKey stage=pin-prompt-shown");
  NSString *instruction = [self.transport isEqualToString:@"accessory"] ? @"Enter the PIN for your connected security key to sign in to %@." : @"Enter the PIN for your security key to sign in to %@, then tap the key against your iPhone again.";
  UIAlertController *prompt = [UIAlertController alertControllerWithTitle:@"Security key PIN" message:[NSString stringWithFormat:instruction, self.rpID] preferredStyle:UIAlertControllerStyleAlert];
  self.prompt = prompt;
  [prompt addTextFieldWithConfigurationHandler:^(UITextField *field) { field.secureTextEntry = YES; field.autocorrectionType = UITextAutocorrectionTypeNo; field.textContentType = nil; }];
  [prompt addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:^(UIAlertAction *action) { if ([self.owner isEqualToString:identifier]) [self fail:@"AbortError" message:@"Security-key request canceled."]; }]];
  [prompt addAction:[UIAlertAction actionWithTitle:@"Continue" style:UIAlertActionStyleDefault handler:^(UIAlertAction *action) {
    if (![self.owner isEqualToString:identifier]) return;
    NSString *pin = prompt.textFields.firstObject.text; prompt.textFields.firstObject.text = @""; self.prompt = nil;
    if (pin.length < 4 || [pin lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > 63) { [self fail:@"DataError" message:@"The security-key PIN must contain 4 to 63 bytes."]; return; }
    self.pin = pin; [self startHardwareKey];
  }]];
  [presenter presentViewController:prompt animated:YES completion:nil];

}
- (void)didConnectNFC:(YKFNFCConnection *)connection {
  if (!self.owner || self.connection || [self.transport isEqualToString:@"accessory"]) return;
  self.transport = @"nfc";
  [YubiKitManager.shared stopAccessoryConnection];
  [connection setAlertMessage:[NSString stringWithFormat:@"Hold your security key against your iPhone to sign in to %@.", self.rpID]];
  [self acceptConnection:connection];
}
- (void)didConnectAccessory:(YKFAccessoryConnection *)connection {
  if (!self.owner || self.connection || [self.transport isEqualToString:@"nfc"]) return;
  self.transport = @"accessory";
  // Select the connection before dismissing the NFC sheet so its disconnect
  // callback cannot cancel a wired-key ceremony.
  self.connection = connection;
  [YubiKitManager.shared stopNFCConnection];
  [self acceptConnection:connection];
}
- (void)acceptConnection:(id<YKFConnectionProtocol>)connection {
  NSString *identifier = self.owner; if (!identifier) return;
  self.connection = connection;
  os_log(OS_LOG_DEFAULT, "AglitSecurityKey stage=key-connected");
  [connection fido2Session:^(YKFFIDO2Session *session, NSError *error) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (![self.owner isEqualToString:identifier] || self.connection != connection) return;
      if (error || !session) { [self fail:@"NotSupportedError" message:@"Use a supported security key that supports FIDO2."]; return; }
      self.session = session;
      [session getInfoWithCompletion:^(YKFFIDO2GetInfoResponse *info, NSError *infoError) {
        dispatch_async(dispatch_get_main_queue(), ^{
          if (![self.owner isEqualToString:identifier] || self.connection != connection) return;
          if (infoError || !info) { [self fail:@"NotAllowedError" message:@"The security key could not be read."]; return; }
          os_log(OS_LOG_DEFAULT, "AglitSecurityKey stage=key-info-read");
          BOOL needsVerification = ![self.options[@"userVerification"] isEqualToString:@"discouraged"];
          BOOL hasPIN = [info.options[YKFFIDO2GetInfoResponseOptionClientPin] boolValue];
          BOOL hasUV = [info.options[YKFFIDO2GetInfoResponseOptionUserVerification] boolValue];
          if (needsVerification && hasPIN && !self.pin) { [self askForPIN:identifier]; return; }
          if ([self.options[@"userVerification"] isEqualToString:@"required"] && !hasPIN && !hasUV) { [self fail:@"NotAllowedError" message:@"This website requires a key with PIN or biometric verification already configured."]; return; }
          if (self.pin) {
            NSString *pin = self.pin; self.pin = nil;
            [session verifyPin:pin completion:^(NSError *pinError) {
              dispatch_async(dispatch_get_main_queue(), ^{
                if (![self.owner isEqualToString:identifier] || self.connection != connection) return;
                if (pinError) { [self fail:@"NotAllowedError" message:@"The key rejected the PIN. No automatic retries were made."]; return; }
                [self signWithSession:session identifier:identifier useUV:NO];
              });
            }];
          } else [self signWithSession:session identifier:identifier useUV:(needsVerification && hasUV)];
        });
      }];
    });
  }];
}
- (void)signWithSession:(YKFFIDO2Session *)session identifier:(NSString *)identifier useUV:(BOOL)useUV {
  NSMutableArray *allowed = [NSMutableArray array];
  for (NSDictionary *value in self.options[@"allowCredentials"] ?: @[]) {
    YKFFIDO2PublicKeyCredentialDescriptor *descriptor = [YKFFIDO2PublicKeyCredentialDescriptor new];
    descriptor.credentialId = decode(value[@"id"]);
    descriptor.credentialType = [YKFFIDO2PublicKeyCredentialType new]; descriptor.credentialType.name = @"public-key";
    [allowed addObject:descriptor];
  }
  unsigned char digest[CC_SHA256_DIGEST_LENGTH]; CC_SHA256(self.clientData.bytes, (CC_LONG)self.clientData.length, digest);
  NSData *hash = [NSData dataWithBytes:digest length:sizeof(digest)];
  os_log(OS_LOG_DEFAULT, "AglitSecurityKey stage=assertion-requested");
  [session getAssertionWithClientDataHash:hash rpId:self.rpID allowList:allowed.count ? allowed : nil options:@{YKFFIDO2OptionUP: @YES, YKFFIDO2OptionUV: @(useUV)} completion:^(YKFFIDO2GetAssertionResponse *response, NSError *error) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (![self.owner isEqualToString:identifier] || self.session != session) return;
      if (error || !response) { [self fail:@"NotAllowedError" message:@"The key could not sign in. Check that this key is registered with the website."]; return; }
      if (response.numberOfCredentials > 1) { [self fail:@"NotSupportedError" message:@"This key has multiple accounts for the website. Choose an account on the website before trying again."]; return; }
      NSData *credentialID = response.credential.credentialId;
      if (!credentialID.length && allowed.count == 1) credentialID = ((YKFFIDO2PublicKeyCredentialDescriptor *)allowed.firstObject).credentialId;
      BOOL requiresUV = [self.options[@"userVerification"] isEqualToString:@"required"];
      const unsigned char *auth = response.authData.bytes;
      unsigned char rpHash[CC_SHA256_DIGEST_LENGTH]; NSData *rp = [self.rpID dataUsingEncoding:NSUTF8StringEncoding]; CC_SHA256(rp.bytes, (CC_LONG)rp.length, rpHash);
      if (!credentialID.length || response.authData.length < 37 || memcmp(auth, rpHash, sizeof(rpHash)) || !(auth[32] & 1) || (requiresUV && !(auth[32] & 4)) || !response.signature.length) { [self fail:@"SecurityError" message:@"The key response did not preserve website identity or verification."]; return; }
      if (allowed.count && ![allowed filteredArrayUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(YKFFIDO2PublicKeyCredentialDescriptor *item, NSDictionary *bindings) { return [item.credentialId isEqualToData:credentialID]; }]].count) { [self fail:@"SecurityError" message:@"The key returned a credential outside this request."]; return; }
      NSDictionary *result = @{@"id": encode(credentialID), @"rawId": encode(credentialID), @"type": @"public-key", @"authenticatorAttachment": @"cross-platform", @"clientExtensionResults": @{}, @"response": @{@"clientDataJSON": encode(self.clientData), @"authenticatorData": encode(response.authData), @"signature": encode(response.signature), @"userHandle": response.user.userId.length ? encode(response.user.userId) : NSNull.null}};
      NSData *json = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
      if (!json || json.length > 262144) { [self fail:@"DataError" message:@"Security-key response is too large."]; return; }
      os_log(OS_LOG_DEFAULT, "AglitSecurityKey stage=assertion-validated");
      RCTPromiseResolveBlock resolve = self.resolve; [self clear]; resolve([[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding]);
    });
  }];
}
- (void)didDisconnectNFC:(YKFNFCConnection *)connection error:(NSError *)error {
  if (self.owner && self.connection == connection) [self fail:@"AbortError" message:@"The security key disconnected. Try again."];
}
- (void)didDisconnectAccessory:(YKFAccessoryConnection *)connection error:(NSError *)error {
  if (self.owner && self.connection == connection) [self fail:@"AbortError" message:@"The security key disconnected. Try again."];
}
- (void)invalidate { if (self.owner) [self fail:@"AbortError" message:@"Security-key request canceled."]; }
@end
