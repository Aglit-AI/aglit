#import <React/RCTBridge.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTInvalidating.h>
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
#include <stdatomic.h>
#include <stdbool.h>
#include <stdlib.h>

// This captures the foreground app, never the system-wide broadcast extension.
@interface AglitAppCaptureController : CaptureController <RPScreenRecorderDelegate> {
  atomic_bool _framePending;
}
@property(nonatomic, strong) RTCVideoSource *source;
@property(nonatomic, strong) RTCVideoCapturer *capturer;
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
  return @{ @"deviceId": self.deviceId ?: @"aglit-mini-computer", @"width": @(self.width),
            @"height": @(self.height), @"frameRate": @15 };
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
  [[NSNotificationCenter defaultCenter] removeObserver:self];
  if (self.timer) { dispatch_source_cancel(self.timer); self.timer = nil; }
  if (self.recorder.delegate == self) self.recorder.delegate = nil;
  void (^started)(NSError *) = self.starting;
  self.starting = nil;
  if (started) started(error ?: [NSError errorWithDomain:@"AglitCapture" code:2 userInfo:@{
    NSLocalizedDescriptionKey: @"App capture stopped before starting." }]);
  [self.eventsDelegate capturerDidEnd:self.capturer];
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
            @"simulator": @(TARGET_OS_SIMULATOR) };
}
RCT_EXPORT_METHOD(start:(NSString *)mode resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject) {
#if __has_include(<react-native-webrtc/WebRTCModule.h>)
  BOOL diagnostic = [mode isEqualToString:@"diagnostic"];
  if (![mode isEqualToString:@"app"] && !diagnostic) {
    reject(@"capture_mode", @"Unknown capture mode.", nil); return;
  }
#if !(DEBUG && TARGET_OS_SIMULATOR)
  if (diagnostic) { reject(@"capture_mode", @"Diagnostic capture requires a debug simulator build.", nil); return; }
#endif
#if TARGET_OS_SIMULATOR
  if (!diagnostic) { reject(@"capture_unavailable", @"Live app capture requires a physical iPhone; diagnostic mode is separate.", nil); return; }
#endif
  if (self.active || UIApplication.sharedApplication.applicationState != UIApplicationStateActive) {
    reject(@"capture_busy", @"Capture requires the foreground app and no active capture.", nil); return;
  }
  WebRTCModule *module = [self.bridge moduleForClass:WebRTCModule.class];
  if (!module) { reject(@"capture_unavailable", @"The WebRTC native module is unavailable.", nil); return; }
  NSString *trackId = NSUUID.UUID.UUIDString;
  NSString *streamId = NSUUID.UUID.UUIDString;
  AglitAppCaptureController *controller = [AglitAppCaptureController new];
  controller.streamId = streamId;
  controller.diagnostic = diagnostic;
  controller.width = (int)(UIScreen.mainScreen.bounds.size.width * UIScreen.mainScreen.scale);
  controller.height = (int)(UIScreen.mainScreen.bounds.size.height * UIScreen.mainScreen.scale);
  controller.deviceId = diagnostic ? @"aglit-diagnostic-video" : @"aglit-mini-computer";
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
          @"readyState": @"live" }], @"source": diagnostic ? @"diagnostic" : @"app" });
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
- (void)backgrounded:(NSNotification *)notification { [self invalidate]; }
- (void)invalidate {
#if __has_include(<react-native-webrtc/WebRTCModule.h>)
  dispatch_async(dispatch_get_main_queue(), ^{
    [self.active finish:nil];
    [[NSNotificationCenter defaultCenter] removeObserver:self];
  });
#endif
}
@end
