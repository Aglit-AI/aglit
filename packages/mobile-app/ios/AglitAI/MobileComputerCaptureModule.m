#import <React/RCTBridge.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTInvalidating.h>
#import <React/RCTUIManager.h>
#import <UIKit/UIKit.h>
#import <TargetConditionals.h>

#if __has_include(<react-native-webrtc/WebRTCModule.h>)
#import <react-native-webrtc/WebRTCModule.h>
#import <react-native-webrtc/CaptureController.h>
#import <react-native-webrtc/RTCMediaStreamTrack+React.h>
#import <react-native-webrtc/TrackCapturerEventsEmitter.h>
#import <ReplayKit/ReplayKit.h>
#import <WebRTC/RTCCVPixelBuffer.h>
#import <ImageIO/ImageIO.h>
#import <QuartzCore/QuartzCore.h>
#import <WebKit/WebKit.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdlib.h>

// This captures the foreground app, never the system-wide broadcast extension.
@interface AglitAppCaptureController : CaptureController <RPScreenRecorderDelegate> {
  atomic_bool _framePending;
}
@property(nonatomic, strong) RTCVideoSource *source;
@property(nonatomic, strong) RTCVideoCapturer *capturer;
@property(nonatomic, weak) WebRTCModule *eventModule;
@property(nonatomic) BOOL suppressEndedEvent;
@property(nonatomic, strong) RPScreenRecorder *recorder;
@property(nonatomic, copy) NSString *streamId;
@property(nonatomic, strong) dispatch_source_t timer;
@property(nonatomic, copy) void (^ended)(NSError *error);
@property(nonatomic, copy) void (^starting)(NSError *error);
@property(nonatomic) BOOL diagnostic;
@property(nonatomic) BOOL stopped;
@property(nonatomic) BOOL captureStarted;
@property(nonatomic) BOOL startPending;
@property(nonatomic) NSUInteger generation;
@property(nonatomic) NSUInteger frameNumber;
@property(nonatomic) int width;
@property(nonatomic) int height;
@property(nonatomic, weak) UIView *captureView;
@property(nonatomic) NSUInteger viewFrameSerial;
@property(nonatomic) CFTimeInterval lastViewFrameTime;
@property(nonatomic, copy) void (^snapshotCompletion)(UIImage *image, NSError *error);
- (void)renderViewFrame;
- (void)begin:(void (^)(NSError *error))completion;
- (void)finish:(NSError *)error;
- (void)releaseLease:(NSError *)error;
@end

@implementation AglitAppCaptureController
- (instancetype)init {
  if ((self = [super init])) atomic_init(&_framePending, false);
  return self;
}
- (NSDictionary *)getSettings {
  NSMutableDictionary *settings = [@{ @"deviceId": self.deviceId ?: @"aglit-mini-computer",
                                     @"frameRate": self.captureView ? @5 : @15 } mutableCopy];
  // ReplayKit may start before its first sample. Unknown dimensions stay absent
  // until actual pixels arrive; the physical display is not the scene's size.
  if (self.width > 0 && self.height > 0) {
    settings[@"width"] = @(self.width);
    settings[@"height"] = @(self.height);
  }
  return settings;
}
// RN re-enabling an ended track must not silently restart recording permission.
- (void)startCapture {}
- (void)stopCapture {
  dispatch_async(dispatch_get_main_queue(), ^{ [self finish:nil]; });
}
- (void)begin:(void (^)(NSError *))completion {
  self.starting = completion;
  __weak typeof(self) weakSelf = self;
  [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(appLeftForeground:)
      name:UIApplicationWillResignActiveNotification object:nil];
  if (self.captureView) {
    self.timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
    dispatch_source_set_timer(self.timer, DISPATCH_TIME_NOW, NSEC_PER_SEC / 5, NSEC_PER_MSEC * 10);
    dispatch_source_set_event_handler(self.timer, ^{ [weakSelf renderViewFrame]; });
    dispatch_resume(self.timer);
    return;
  }
  if (self.diagnostic) {
#if DEBUG && TARGET_OS_SIMULATOR
    self.width = 360;
    self.height = 640;
    self.timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
    dispatch_source_set_timer(self.timer, DISPATCH_TIME_NOW, NSEC_PER_SEC / 15, NSEC_PER_MSEC * 5);
    dispatch_source_set_event_handler(self.timer, ^{ [weakSelf diagnosticFrame]; });
    dispatch_resume(self.timer);
    self.starting = nil;
    completion(nil);
    return;
#endif
  }
  self.recorder = [RPScreenRecorder sharedRecorder];
  if (!self.recorder.isAvailable || self.recorder.isRecording) {
    [self finish:[NSError errorWithDomain:@"AglitCapture" code:1 userInfo:@{
      NSLocalizedDescriptionKey: @"Foreground app capture is unavailable or already in use." }]];
    return;
  }
  self.recorder.microphoneEnabled = NO;
  self.recorder.cameraEnabled = NO;
  self.recorder.delegate = self;
  NSUInteger generation = self.generation;
  // Retain through the asynchronous permission/start result, including cancellation.
  AglitAppCaptureController *startingOwner = self;
  self.startPending = YES;
  [self.recorder startCaptureWithHandler:^(CMSampleBufferRef sample, RPSampleBufferType type, NSError *error) {
    typeof(self) owner = weakSelf;
    if (!owner) return;
    if (error) {
      dispatch_async(dispatch_get_main_queue(), ^{ [owner finish:error]; });
      return;
    }
    if (type != RPSampleBufferTypeVideo || !CMSampleBufferDataIsReady(sample) ||
        atomic_exchange(&owner->_framePending, true)) return;
    CFRetain(sample);
    dispatch_async(dispatch_get_main_queue(), ^{
      if (!owner.stopped && generation == owner.generation) [owner deliverSample:sample];
      CFRelease(sample);
      atomic_store(&owner->_framePending, false);
    });
  } completionHandler:^(NSError *error) {
    dispatch_async(dispatch_get_main_queue(), ^{
      AglitAppCaptureController *owner = startingOwner;
      owner.startPending = NO;
      if (error) {
        if (owner.stopped) [owner releaseLease:error]; else [owner finish:error];
        return;
      }
      owner.captureStarted = YES;
      // Stop can race the permission sheet/start completion.
      if (owner.stopped) {
        [owner.recorder stopCaptureWithHandler:^(NSError *stopError) {
          dispatch_async(dispatch_get_main_queue(), ^{ [owner releaseLease:stopError]; });
        }];
        return;
      }
      void (^started)(NSError *) = owner.starting;
      owner.starting = nil;
      if (started) started(nil);
    });
  }];
}
- (void)appLeftForeground:(NSNotification *)notification {
  // The ReplayKit consent sheet may temporarily resign activity while starting.
  // Backgrounding is handled separately by the owning module as well.
  if (!self.starting) [self finish:nil];
}
- (void)deliverSample:(CMSampleBufferRef)sample {
  CVPixelBufferRef pixels = CMSampleBufferGetImageBuffer(sample);
  if (!pixels) return;
  self.width = (int)CVPixelBufferGetWidth(pixels);
  self.height = (int)CVPixelBufferGetHeight(pixels);
  NSNumber *orientation = (__bridge NSNumber *)CMGetAttachment(sample, (__bridge CFStringRef)RPVideoSampleOrientationKey, NULL);
  RTCVideoRotation rotation = RTCVideoRotation_0;
  switch (orientation.integerValue) {
    case kCGImagePropertyOrientationLeft: rotation = RTCVideoRotation_90; break;
    case kCGImagePropertyOrientationDown: rotation = RTCVideoRotation_180; break;
    case kCGImagePropertyOrientationRight: rotation = RTCVideoRotation_270; break;
    default: break;
  }
  CMTime pts = CMSampleBufferGetPresentationTimeStamp(sample);
  if (!CMTIME_IS_NUMERIC(pts)) return;
  int64_t nanos = CMTimeConvertScale(pts, NSEC_PER_SEC, kCMTimeRoundingMethod_Default).value;
  [self deliverPixels:pixels rotation:rotation nanos:nanos];
}
- (void)deliverPixels:(CVPixelBufferRef)pixels rotation:(RTCVideoRotation)rotation nanos:(int64_t)nanos {
  RTCCVPixelBuffer *buffer = [[RTCCVPixelBuffer alloc] initWithPixelBuffer:pixels];
  RTCVideoFrame *frame = [[RTCVideoFrame alloc] initWithBuffer:buffer rotation:rotation timeStampNs:nanos];
  [self.source capturer:self.capturer didCaptureVideoFrame:frame];
}
- (void)collectWebViews:(UIView *)view root:(UIView *)root result:(NSMutableArray<WKWebView *> *)result {
  if (view.hidden || view.alpha < 0.01 || view.bounds.size.width < 2 || view.bounds.size.height < 2) return;
  CGRect rect = [view convertRect:view.bounds toView:root];
  if (!CGRectIntersectsRect(root.bounds, rect)) return;
  if ([view isKindOfClass:WKWebView.class]) {
    [result addObject:(WKWebView *)view];
    return;
  }
  for (UIView *child in view.subviews) [self collectWebViews:child root:root result:result];
}
// A bounded, app-owned view renderer. This is not ReplayKit or OS screen capture.
// WebKit snapshots contain actual page pixels; protected/video layers may be absent.
- (UIView *)firstResponderInView:(UIView *)view {
  if (view.isFirstResponder) return view;
  for (UIView *child in view.subviews) {
    UIView *responder = [self firstResponderInView:child];
    if (responder) return responder;
  }
  return nil;
}
- (void)renderViewFrame {
  if (self.stopped || atomic_exchange(&_framePending, true)) return;
  UIView *view = self.captureView;
  UIView *input = [self firstResponderInView:view.window];
  BOOL editingChat = [input conformsToProtocol:@protocol(UIKeyInput)] && ![input isDescendantOfView:view];
  CFTimeInterval now = CACurrentMediaTime();
  // Keep proof snapshots immediate. Live preview yields UI-thread time to chat typing.
  if (!self.snapshotCompletion && now - self.lastViewFrameTime + 0.01 < (editingChat ? 0.5 : 0.2)) {
    atomic_store(&_framePending, false);
    return;
  }
  self.lastViewFrameTime = now;
  if (!view.window || view.hidden || view.alpha < 0.01 || view.bounds.size.width < 2 || view.bounds.size.height < 2) {
    [self finish:[NSError errorWithDomain:@"AglitCapture" code:3 userInfo:@{
      NSLocalizedDescriptionKey: @"The desktop view must remain attached, laid out and opaque for view rendering." }]];
    return;
  }
  NSUInteger serial = ++self.viewFrameSerial;
  // Stop instead of accumulating unbounded outstanding WebKit requests.
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC * 2), dispatch_get_main_queue(), ^{
    if (!self.stopped && self.viewFrameSerial == serial && atomic_load(&self->_framePending)) {
      [self finish:[NSError errorWithDomain:@"AglitCapture" code:4 userInfo:@{
        NSLocalizedDescriptionKey: @"Desktop WebKit rendering timed out." }]];
    }
  });
  [view layoutIfNeeded];
  UIGraphicsImageRendererFormat *format = [UIGraphicsImageRendererFormat defaultFormat];
  format.opaque = YES;
  format.preferredRange = UIGraphicsImageRendererFormatRangeStandard;
  format.scale = MIN(2.0, 1024.0 / MAX(view.bounds.size.width, view.bounds.size.height));
  UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc] initWithSize:view.bounds.size format:format];
  __block BOOL complete = NO;
  UIImage *base = [renderer imageWithActions:^(UIGraphicsImageRendererContext *context) {
    [UIColor.blackColor setFill];
    UIRectFill(view.bounds);
    complete = [view drawViewHierarchyInRect:view.bounds afterScreenUpdates:NO];
  }];
  if (!complete) {
    [self finish:[NSError errorWithDomain:@"AglitCapture" code:5 userInfo:@{
      NSLocalizedDescriptionKey: @"The native desktop hierarchy could not be fully rendered." }]];
    return;
  }
  NSMutableArray<WKWebView *> *webViews = [NSMutableArray new];
  [self collectWebViews:view root:view result:webViews];
  if (webViews.count > 4) {
    [self finish:[NSError errorWithDomain:@"AglitCapture" code:6 userInfo:@{
      NSLocalizedDescriptionKey: @"Too many visible browser surfaces for desktop rendering." }]];
    return;
  }
  [self compositeWebViews:webViews index:0 image:base renderer:renderer serial:serial];
}
- (void)compositeWebViews:(NSArray<WKWebView *> *)views index:(NSUInteger)index image:(UIImage *)image
                renderer:(UIGraphicsImageRenderer *)renderer serial:(NSUInteger)serial {
  if (self.stopped || serial != self.viewFrameSerial) return;
  if (index == views.count) {
    if (self.snapshotCompletion) {
      void (^completion)(UIImage *, NSError *) = self.snapshotCompletion;
      self.snapshotCompletion = nil;
      self.stopped = YES;
      atomic_store(&_framePending, false);
      if (UIApplication.sharedApplication.applicationState != UIApplicationStateActive) {
        completion(nil, [NSError errorWithDomain:@"AglitCapture" code:11 userInfo:@{
          NSLocalizedDescriptionKey: @"Desktop snapshots require the foreground app." }]);
      } else { completion(image, nil); }
      return;
    }
    CGImageRef cgImage = image.CGImage;
    if (!cgImage) { [self finish:[NSError errorWithDomain:@"AglitCapture" code:7 userInfo:@{ NSLocalizedDescriptionKey: @"Desktop image is unavailable." }]]; return; }
    self.width = (int)CGImageGetWidth(cgImage);
    self.height = (int)CGImageGetHeight(cgImage);
    CVPixelBufferRef pixels = NULL;
    NSDictionary *attributes = @{ (id)kCVPixelBufferIOSurfacePropertiesKey: @{} };
    CVReturn created = CVPixelBufferCreate(kCFAllocatorDefault, self.width, self.height, kCVPixelFormatType_32BGRA,
                                           (__bridge CFDictionaryRef)attributes, &pixels);
    if (created != kCVReturnSuccess) { [self finish:[NSError errorWithDomain:@"AglitCapture" code:8 userInfo:@{ NSLocalizedDescriptionKey: @"Desktop pixel buffer allocation failed." }]]; return; }
    CVPixelBufferLockBaseAddress(pixels, 0);
    CGColorSpaceRef color = CGColorSpaceCreateDeviceRGB();
    CGContextRef context = CGBitmapContextCreate(CVPixelBufferGetBaseAddress(pixels), self.width, self.height, 8,
      CVPixelBufferGetBytesPerRow(pixels), color, kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst);
    CGColorSpaceRelease(color);
    if (context) {
      CGContextDrawImage(context, CGRectMake(0, 0, self.width, self.height), cgImage);
      CGContextRelease(context);
    }
    CVPixelBufferUnlockBaseAddress(pixels, 0);
    if (context) [self deliverPixels:pixels rotation:RTCVideoRotation_0 nanos:(int64_t)(CACurrentMediaTime() * NSEC_PER_SEC)];
    CVPixelBufferRelease(pixels);
    atomic_store(&_framePending, false);
    if (!context) { [self finish:[NSError errorWithDomain:@"AglitCapture" code:9 userInfo:@{ NSLocalizedDescriptionKey: @"Desktop pixel rendering failed." }]]; return; }
    void (^started)(NSError *) = self.starting;
    self.starting = nil;
    if (started) started(nil);
    return;
  }
  WKWebView *webView = views[index];
  CGRect sampledRect = [webView convertRect:webView.bounds toView:self.captureView];
  WKSnapshotConfiguration *configuration = [WKSnapshotConfiguration new];
  configuration.rect = webView.bounds;
  configuration.afterScreenUpdates = NO;
  CGFloat screenScale = MAX(1.0, webView.traitCollection.displayScale);
  configuration.snapshotWidth = @(MIN(1024, webView.bounds.size.width * ((UIGraphicsImageRendererFormat *)renderer.format).scale) / screenScale);
  [webView takeSnapshotWithConfiguration:configuration completionHandler:^(UIImage *snapshot, NSError *error) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (self.stopped || serial != self.viewFrameSerial) return;
      UIView *root = self.captureView;
      if (!root.window || root.hidden || root.alpha < 0.01) {
        [self finish:[NSError errorWithDomain:@"AglitCapture" code:10 userInfo:@{
          NSLocalizedDescriptionKey: @"The desktop capture view became unavailable." }]];
        return;
      }
      // Closing/remounting a browser or switching apps is normal desktop input.
      // Never paint the previous browser over a newly selected app or stop its stream.
      BOOL current = [webView isDescendantOfView:root] && webView.window == root.window;
      for (UIView *ancestor = webView; current && ancestor != root; ancestor = ancestor.superview) {
        current = ancestor && !ancestor.hidden && ancestor.alpha >= 0.01 &&
          ancestor.bounds.size.width >= 2 && ancestor.bounds.size.height >= 2;
      }
      if (current) current = CGRectEqualToRect(sampledRect, [webView convertRect:webView.bounds toView:root]) &&
        CGSizeEqualToSize(root.bounds.size, renderer.format.bounds.size);
      if (!current) {
        if (self.snapshotCompletion) {
          [self finish:[NSError errorWithDomain:@"AglitCapture" code:12 userInfo:@{
            NSLocalizedDescriptionKey: @"The desktop changed while its snapshot was rendering." }]];
          return;
        }
        self.viewFrameSerial++;
        atomic_store(&self->_framePending, false);
        return;
      }
      if (error || !snapshot) {
        [self finish:error ?: [NSError errorWithDomain:@"AglitCapture" code:10 userInfo:@{
          NSLocalizedDescriptionKey: @"The browser view could not be rendered." }]];
        return;
      }
      CGRect rect = [webView convertRect:webView.bounds toView:root];
      UIImage *composite = [renderer imageWithActions:^(UIGraphicsImageRendererContext *context) {
        [image drawAtPoint:CGPointZero];
        CGContextClipToRect(context.CGContext, root.bounds);
        [snapshot drawInRect:rect];
      }];
      [self compositeWebViews:views index:index + 1 image:composite renderer:renderer serial:serial];
    });
  }];
}
#if DEBUG && TARGET_OS_SIMULATOR
- (void)diagnosticFrame {
  if (self.stopped) return;
  CVPixelBufferRef pixels = NULL;
  NSDictionary *attributes = @{ (id)kCVPixelBufferIOSurfacePropertiesKey: @{} };
  if (CVPixelBufferCreate(kCFAllocatorDefault, self.width, self.height, kCVPixelFormatType_32BGRA,
                         (__bridge CFDictionaryRef)attributes, &pixels) != kCVReturnSuccess) return;
  CVPixelBufferLockBaseAddress(pixels, 0);
  uint8_t *base = CVPixelBufferGetBaseAddress(pixels);
  size_t stride = CVPixelBufferGetBytesPerRow(pixels);
  NSUInteger position = self.frameNumber++ % self.height;
  for (int y = 0; y < self.height; y++) {
    uint8_t *row = base + y * stride;
    for (int x = 0; x < self.width; x++) {
      row[x * 4] = (x / 60) % 2 ? 220 : 35;
      row[x * 4 + 1] = abs(y - (int)position) < 12 ? 255 : 45;
      row[x * 4 + 2] = (uint8_t)(self.frameNumber % 256);
      row[x * 4 + 3] = 255;
    }
  }
  CVPixelBufferUnlockBaseAddress(pixels, 0);
  [self deliverPixels:pixels rotation:RTCVideoRotation_0 nanos:(int64_t)(CACurrentMediaTime() * NSEC_PER_SEC)];
  CVPixelBufferRelease(pixels);
}
#endif
- (void)screenRecorder:(RPScreenRecorder *)recorder didStopRecordingWithError:(NSError *)error
    previewViewController:(RPPreviewViewController *)previewViewController {
  dispatch_async(dispatch_get_main_queue(), ^{ [self finish:error]; });
}
- (void)finish:(NSError *)error {
  if (self.stopped) return;
  self.stopped = YES;
  self.generation++;
  void (^snapshot)(UIImage *, NSError *) = self.snapshotCompletion;
  self.snapshotCompletion = nil;
  if (snapshot) snapshot(nil, error ?: [NSError errorWithDomain:@"AglitCapture" code:2 userInfo:@{
    NSLocalizedDescriptionKey: @"Desktop snapshot was cancelled." }]);
  [[NSNotificationCenter defaultCenter] removeObserver:self];
  if (self.timer) { dispatch_source_cancel(self.timer); self.timer = nil; }
  if (self.recorder.delegate == self) self.recorder.delegate = nil;
  void (^started)(NSError *) = self.starting;
  self.starting = nil;
  if (started) started(error ?: [NSError errorWithDomain:@"AglitCapture" code:2 userInfo:@{
    NSLocalizedDescriptionKey: @"App capture stopped before starting." }]);
  id<CapturerEventsDelegate> events = self.eventsDelegate;
  WebRTCModule *module = self.eventModule;
  // A queued finish can outlive React's JS event target during bridge teardown.
  // Keep the weak callable target alive until the normal emitter has returned.
  __attribute__((objc_precise_lifetime)) id callable = module.callableJSModules;
  if (!self.suppressEndedEvent && callable && (!module.bridge || module.bridge.isValid)) [events capturerDidEnd:self.capturer];
  if (self.captureStarted && self.recorder.isRecording) {
    [self.recorder stopCaptureWithHandler:^(NSError *stopError) {
      dispatch_async(dispatch_get_main_queue(), ^{ [self releaseLease:error ?: stopError]; });
    }];
  } else if (!self.startPending) {
    [self releaseLease:error];
  }
}
- (void)releaseLease:(NSError *)error {
  // Keep exclusive ownership until an outstanding start/stop really completes.
  void (^ended)(NSError *) = self.ended;
  self.ended = nil;
  if (ended) ended(error);
}
@end
#endif

@interface MobileComputerCaptureModule : NSObject <RCTBridgeModule, RCTInvalidating>
@property(nonatomic, weak) RCTBridge *bridge;
#if __has_include(<react-native-webrtc/WebRTCModule.h>)
@property(nonatomic, strong) AglitAppCaptureController *active;
@property(nonatomic, strong) AglitAppCaptureController *snapshot;
#endif
@end

@implementation MobileComputerCaptureModule
RCT_EXPORT_MODULE(MobileComputerCaptureModule)
+ (BOOL)requiresMainQueueSetup { return YES; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }
- (NSDictionary *)constantsToExport {
  BOOL linked = NO;
  BOOL diagnostic = NO;
#if __has_include(<react-native-webrtc/WebRTCModule.h>)
  linked = YES;
#if DEBUG && TARGET_OS_SIMULATOR
  diagnostic = YES;
#endif
#endif
  return @{ @"linked": @(linked), @"diagnosticAvailable": @(diagnostic),
            @"viewRenderAvailable": @(linked),
            @"simulator": @(TARGET_OS_SIMULATOR) };
}
RCT_EXPORT_METHOD(start:(NSString *)mode resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject) {
  [self startMode:mode view:nil resolver:resolve rejecter:reject];
}
RCT_EXPORT_METHOD(startViewCapture:(nonnull NSNumber *)viewTag resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject) {
  UIView *view = [self.bridge.uiManager viewForReactTag:viewTag];
  if (!view || !view.window || view.bounds.size.width < 2 || view.bounds.size.height < 2) {
    reject(@"capture_view", @"A laid-out native desktop view tag is required.", nil); return;
  }
  [self startMode:@"view-render" view:view resolver:resolve rejecter:reject];
}
RCT_EXPORT_METHOD(snapshotDesktopView:(nonnull NSNumber *)viewTag resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject) {
  [self snapshotViewTag:viewTag maximum:1024 resolver:resolve rejecter:reject];
}
RCT_EXPORT_METHOD(snapshotDesktopThumbnail:(nonnull NSNumber *)viewTag resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject) {
  [self snapshotViewTag:viewTag maximum:256 resolver:resolve rejecter:reject];
}
- (void)snapshotViewTag:(NSNumber *)viewTag maximum:(NSInteger)maximum resolver:(RCTPromiseResolveBlock)resolve
              rejecter:(RCTPromiseRejectBlock)reject {
#if __has_include(<react-native-webrtc/WebRTCModule.h>)
  UIView *view = [viewTag isKindOfClass:NSNumber.class] && viewTag.integerValue > 0
    ? [self.bridge.uiManager viewForReactTag:viewTag] : nil;
  if (!self.bridge.isValid || UIApplication.sharedApplication.applicationState != UIApplicationStateActive ||
      !view.window || view.hidden || view.alpha < 0.01 || view.bounds.size.width < 2 || view.bounds.size.height < 2) {
    reject(@"snapshot_view", @"A foreground, attached and laid-out native desktop view is required.", nil); return;
  }
  if (self.snapshot) { reject(@"snapshot_busy", @"A desktop snapshot is already rendering.", nil); return; }
  // Reuse the same real UIView/WebKit composite renderer without creating an RTC track or capture timer.
  AglitAppCaptureController *controller = [AglitAppCaptureController new];
  controller.captureView = view;
  self.snapshot = controller;
  __weak typeof(self) weakSelf = self;
  controller.snapshotCompletion = ^(UIImage *image, NSError *error) {
    typeof(self) owner = weakSelf;
    if (!owner || owner.snapshot != controller) return;
    owner.snapshot = nil;
    if (error || !image.CGImage) {
      reject(@"snapshot_failed", error.localizedDescription ?: @"Desktop pixels are unavailable.", error); return;
    }
    if (maximum < 1024) {
      CGFloat scale=MIN(1.0,(CGFloat)maximum/MAX(image.size.width,image.size.height));
      CGSize size=CGSizeMake(MAX(1,round(image.size.width*scale)),MAX(1,round(image.size.height*scale)));
      UIGraphicsImageRendererFormat *format=[UIGraphicsImageRendererFormat defaultFormat];format.scale=1;format.opaque=YES;
      UIGraphicsImageRenderer *renderer=[[UIGraphicsImageRenderer alloc] initWithSize:size format:format];
      image=[renderer imageWithActions:^(UIGraphicsImageRendererContext *context){[image drawInRect:(CGRect){CGPointZero,size}];}];
    }
    NSUInteger limit=maximum<1024?24576:450000;
    size_t width = CGImageGetWidth(image.CGImage), height = CGImageGetHeight(image.CGImage);
    if (!width || !height || MAX(width, height) > 1024) {
      reject(@"snapshot_size", @"Desktop snapshot dimensions exceed the limit.", nil); return;
    }
    NSData *jpeg = nil;
    for (NSNumber *quality in @[@0.7, @0.45, @0.25]) {
      jpeg = UIImageJPEGRepresentation(image, quality.doubleValue);
      if (jpeg.length && jpeg.length <= limit) break;
    }
    if (!jpeg.length || jpeg.length > limit) {
      reject(@"snapshot_size", @"Desktop snapshot exceeds the byte limit.", nil); return;
    }
    resolve(@{ @"base64": [jpeg base64EncodedStringWithOptions:0], @"mimeType": @"image/jpeg",
               @"width": @(width), @"height": @(height) });
  };
  [controller renderViewFrame];
#else
  reject(@"snapshot_unavailable", @"This build does not link the native desktop renderer.", nil);
#endif
}
- (void)startMode:(NSString *)mode view:(UIView *)view resolver:(RCTPromiseResolveBlock)resolve
          rejecter:(RCTPromiseRejectBlock)reject {
#if __has_include(<react-native-webrtc/WebRTCModule.h>)
  BOOL diagnostic = [mode isEqualToString:@"diagnostic"];
  BOOL viewRender = [mode isEqualToString:@"view-render"] && view != nil;
  if (![mode isEqualToString:@"app"] && !diagnostic && !viewRender) {
    reject(@"capture_mode", @"Unknown capture mode.", nil); return;
  }
#if !(DEBUG && TARGET_OS_SIMULATOR)
  if (diagnostic) { reject(@"capture_mode", @"Diagnostic capture requires a debug simulator build.", nil); return; }
#endif
#if TARGET_OS_SIMULATOR
  if (!diagnostic && !viewRender) { reject(@"capture_unavailable", @"Live app capture requires a physical iPhone; diagnostic mode is separate.", nil); return; }
#endif
  if (self.active || UIApplication.sharedApplication.applicationState != UIApplicationStateActive) {
    reject(@"capture_busy", @"Capture requires the foreground app and no active capture.", nil); return;
  }
  WebRTCModule *module = [self.bridge moduleForClass:WebRTCModule.class];
  if (!module) { reject(@"capture_unavailable", @"The WebRTC native module is unavailable.", nil); return; }
  NSString *trackId = NSUUID.UUID.UUIDString;
  NSString *streamId = NSUUID.UUID.UUIDString;
  AglitAppCaptureController *controller = [AglitAppCaptureController new];
  controller.eventModule = module;
  controller.streamId = streamId;
  controller.diagnostic = diagnostic;
  controller.captureView = view;
  controller.deviceId = viewRender ? @"aglit-desktop-view-render" : diagnostic ? @"aglit-diagnostic-video" : @"aglit-mini-computer";
  self.active = controller;
  __weak typeof(self) weakSelf = self;
  controller.ended = ^(NSError *error) {
    typeof(self) owner = weakSelf;
    if (owner.active == controller) owner.active = nil;
    [[NSNotificationCenter defaultCenter] removeObserver:owner];
    dispatch_async(module.workerQueue, ^{
      RTCVideoTrack *track = (RTCVideoTrack *)module.localTracks[trackId];
      track.isEnabled = NO;
      [module.localTracks removeObjectForKey:trackId];
      [module.localStreams removeObjectForKey:streamId];
    });
  };
  [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(backgrounded:)
      name:UIApplicationDidEnterBackgroundNotification object:nil];
  dispatch_async(module.workerQueue, ^{
    controller.source = [module.peerConnectionFactory videoSourceForScreenCast:YES];
    controller.capturer = [[RTCVideoCapturer alloc] initWithDelegate:controller.source];
    RTCVideoTrack *track = [module.peerConnectionFactory videoTrackWithSource:controller.source trackId:trackId];
    track.captureController = controller;
    controller.eventsDelegate = [[TrackCapturerEventsEmitter alloc] initWith:trackId webRTCModule:module];
    RTCMediaStream *stream = [module.peerConnectionFactory mediaStreamWithStreamId:streamId];
    [stream addVideoTrack:track];
    module.localTracks[trackId] = track;
    module.localStreams[streamId] = stream;
    dispatch_async(dispatch_get_main_queue(), ^{
      if (controller.stopped) {
        reject(@"capture_stopped", @"Capture was cancelled.", nil); return;
      }
      [controller begin:^(NSError *error) {
        if (error) { reject(@"capture_failed", error.localizedDescription, error); return; }
        resolve(@{ @"streamId": streamId, @"streamReactTag": streamId, @"tracks": @[@{
          @"id": trackId, @"kind": @"video", @"remote": @NO, @"enabled": @YES,
          @"constraints": @{}, @"settings": [controller getSettings], @"peerConnectionId": @(-1),
          @"readyState": @"live" }], @"source": viewRender ? @"view-render" : diagnostic ? @"diagnostic" : @"app" });
      }];
    });
  });
#else
  reject(@"capture_unavailable", @"This build does not link react-native-webrtc.", nil);
#endif
}
RCT_EXPORT_METHOD(stop:(NSString *)streamId resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject) {
#if __has_include(<react-native-webrtc/WebRTCModule.h>)
  // An old viewer's cleanup must not stop a newer capture session.
  if ([self.active.streamId isEqualToString:streamId]) [self.active finish:nil];
#endif
  resolve(nil);
}
- (void)backgrounded:(NSNotification *)notification {
#if __has_include(<react-native-webrtc/WebRTCModule.h>)
  // A live bridge still needs its normal track-ended notification on background.
  [self.active finish:nil];
#endif
}
- (void)invalidate {
#if __has_include(<react-native-webrtc/WebRTCModule.h>)
  dispatch_async(dispatch_get_main_queue(), ^{
    // React owns this invalidation: there is no live JS recipient to notify.
    self.snapshot.snapshotCompletion = nil;
    [self.snapshot finish:nil]; self.snapshot = nil;
    self.active.suppressEndedEvent = YES;
    [self.active finish:nil];
    [[NSNotificationCenter defaultCenter] removeObserver:self];
  });
#endif
}
@end
