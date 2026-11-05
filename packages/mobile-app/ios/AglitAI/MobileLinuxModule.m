#import "MobileLinuxModule.h"
#import <React/RCTBridgeModule.h>
#import <dlfcn.h>
#import <sys/socket.h>
#import <sys/un.h>
#import <netinet/in.h>
#import <arpa/inet.h>
#import <unistd.h>
#import <string.h>
#import <stdlib.h>

@interface AglitLinuxGuest : NSObject
@property (atomic, copy) NSString *handle;
@property (atomic, copy) NSString *owner;
@property (atomic, copy) NSString *origin;
@property (atomic, copy) NSString *controlPath;
@property (atomic, copy) NSString *failure;
@property int control;
@property BOOL forwardReady;
@property (nonatomic, strong) dispatch_queue_t queue;
@property (nonatomic, strong) NSThread *thread;
@end
@implementation AglitLinuxGuest
@end
static AglitLinuxGuest *Guest;
static NSMutableDictionary<NSString *, NSMutableDictionary *> *Computers;
static BOOL ContainerEngine(void) { return [NSBundle.mainBundle.infoDictionary[@"AGLIT_LINUX_CONTAINERS_VERSION"] integerValue] == 2; }
static NSMutableDictionary *ComputerForHandle(NSString *handle) {
  for (NSMutableDictionary *computer in Computers.allValues) if ([computer[@"handle"] isEqual:handle]) return computer;
  return nil;
}
static NSDictionary *ComputerResult(NSMutableDictionary *computer) {
  return @{@"handle": computer[@"handle"], @"origin": [NSString stringWithFormat:@"http://127.0.0.1:%ld", 18976 + [computer[@"slot"] integerValue]]};
}
// Development-preview lifecycle only. No account, provider, command or URL data.
static void AglitLinuxDiagnostic(NSString *stage) {
  @synchronized (AglitLinuxGuest.class) {
    NSURL *cache = [NSFileManager.defaultManager URLsForDirectory:NSCachesDirectory inDomains:NSUserDomainMask].firstObject;
    NSURL *file = [cache URLByAppendingPathComponent:@"LinuxPreviewLifecycle.txt"];
    NSString *prior = [NSString stringWithContentsOfURL:file encoding:NSUTF8StringEncoding error:nil] ?: @"";
    NSArray *lines = [[prior stringByAppendingFormat:@"%@\n",stage] componentsSeparatedByString:@"\n"];
    if (lines.count > 81) lines = [lines subarrayWithRange:NSMakeRange(lines.count-81,81)];
    [[lines componentsJoinedByString:@"\n"] writeToURL:file atomically:YES encoding:NSUTF8StringEncoding error:nil];
  }
}
NSString *AglitLinuxOriginForHandle(NSString *handle) {
  @synchronized (AglitLinuxGuest.class) {
    if (ContainerEngine()) {
      NSMutableDictionary *computer=ComputerForHandle(handle);
      return computer && ![computer[@"deleted"] boolValue] && Guest.forwardReady && !Guest.failure ? ComputerResult(computer)[@"origin"] : nil;
    }
    return handle.length && [Guest.handle isEqual:handle] && Guest.forwardReady && !Guest.failure ? Guest.origin : nil;
  }
}

NSDictionary *AglitLinuxPreviewCookieForHandle(NSString *handle) {
  @synchronized (AglitLinuxGuest.class) {
    NSMutableDictionary *computer=ComputerForHandle(handle);
    if (!computer || [computer[@"deleted"] boolValue] || !ContainerEngine()) return nil;
    return @{@"name": [NSString stringWithFormat:@"aglit_container_%@",computer[@"slot"]], @"value":computer[@"secret"]};
  }
}

@interface MobileLinuxModule : NSObject <RCTBridgeModule>
@end
@implementation MobileLinuxModule
RCT_EXPORT_MODULE()
+ (BOOL)requiresMainQueueSetup { return NO; }
- (BOOL)available {
  NSString *framework = [NSBundle.mainBundle.bundlePath stringByAppendingPathComponent:@"Frameworks/qemu-aarch64-softmmu.framework/qemu-aarch64-softmmu"];
  return [NSBundle.mainBundle.infoDictionary[@"AGLIT_LINUX_PREVIEW"] boolValue] && [NSFileManager.defaultManager fileExistsAtPath:framework];
}
- (NSDictionary *)constantsToExport { return @{@"available": @([self available]), @"containerEngineVersion": @(ContainerEngine()?2:1)}; }
RCT_EXPORT_METHOD(recordDiagnostic:(NSString *)stage) {
  if (![self available] || stage.length > 160) return;
  NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyz0123456789-=;_"];
  if ([stage rangeOfCharacterFromSet:allowed.invertedSet].location == NSNotFound) AglitLinuxDiagnostic(stage);
}
RCT_REMAP_METHOD(open, openNamespace:(NSString *)namespace computer:(NSString *)computer resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  if ([self available]) AglitLinuxDiagnostic(@"native-open-requested");
  NSRegularExpression *scope = [NSRegularExpression regularExpressionWithPattern:@"^[a-f0-9]{64}$" options:0 error:nil];
  NSRegularExpression *identity = [NSRegularExpression regularExpressionWithPattern:@"^mobile-[a-f0-9-]{36}$" options:0 error:nil];
  if (![self available] || ![scope numberOfMatchesInString:namespace ?: @"" options:0 range:NSMakeRange(0,namespace.length)] || ![identity numberOfMatchesInString:computer ?: @"" options:0 range:NSMakeRange(0,computer.length)]) {
    reject(@"unavailable", @"An admitted native Linux build and authenticated computer are required", nil); return;
  }
  @synchronized (AglitLinuxGuest.class) {
    NSString *logicalOwner = [NSString stringWithFormat:@"%@/%@",namespace,computer];
    NSString *owner = ContainerEngine() ? @"container-engine-v2" : logicalOwner;
    NSMutableDictionary *logical;
    if (ContainerEngine()) {
      NSString *support=[NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject.path;
      NSString *legacy=[[[support stringByAppendingPathComponent:@"OnDeviceLinux"] stringByAppendingPathComponent:logicalOwner] stringByAppendingPathComponent:@"debian.qcow2"];
      if([NSFileManager.defaultManager fileExistsAtPath:legacy]){reject(@"migration",@"This existing Linux computer needs container migration. Its original files are preserved.",nil);return;}
      if (!Computers) Computers=[NSMutableDictionary new];
      logical=Computers[logicalOwner];
      if ([logical[@"deleted"] boolValue]) { reject(@"deleted",@"This employee was permanently deleted",nil);return; }
      if (!logical) {
        NSMutableSet *used=[NSMutableSet new]; for(NSDictionary *value in Computers.allValues) [used addObject:value[@"slot"]];
        NSInteger slot=0;while([used containsObject:@(slot)])slot++;
        if(slot>=32){reject(@"limit",@"Employee limit reached",nil);return;}
        NSString *secret=[[[NSUUID.UUID.UUIDString stringByAppendingString:NSUUID.UUID.UUIDString] stringByReplacingOccurrencesOfString:@"-" withString:@""] lowercaseString];
        logical=[@{@"handle":NSUUID.UUID.UUIDString,@"scope":logicalOwner,@"slot":@(slot),@"secret":secret} mutableCopy];
        Computers[logicalOwner]=logical;
      }
    }
    if (Guest) {
      if (![Guest.owner isEqual:owner] || Guest.failure) { reject(@"busy", Guest.failure ?: @"Close the active Linux computer before changing computers", nil); return; }
      resolve(logical ? ComputerResult(logical) : @{@"handle":Guest.handle,@"origin":Guest.origin}); return;
    }
    NSError *error;
    NSFileManager *fs = NSFileManager.defaultManager;
    NSString *support = [fs URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject.path;
    NSString *root = [[support stringByAppendingPathComponent:@"OnDeviceLinux"] stringByAppendingPathComponent:owner];
    if (![fs createDirectoryAtPath:root withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:&error]) { reject(@"storage", error.localizedDescription,error); return; }
    NSURL *rootURL = [NSURL fileURLWithPath:root]; [rootURL setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:nil];
    NSString *disk = [root stringByAppendingPathComponent:@"debian.qcow2"];
    NSString *documents = [fs URLsForDirectory:NSDocumentDirectory inDomains:NSUserDomainMask].firstObject.path;
    NSString *seedName = ContainerEngine() ? @"debian-containers-v2.qcow2" : @"debian.qcow2";
    NSString *seedRelative = [@"LinuxBootstrap" stringByAppendingPathComponent:seedName];
    NSString *seed = [documents stringByAppendingPathComponent:seedRelative];
    if (![fs fileExistsAtPath:seed]) seed = [NSBundle.mainBundle.bundlePath stringByAppendingPathComponent:seedRelative];
    if (![fs fileExistsAtPath:disk] && ![fs copyItemAtPath:seed toPath:disk error:&error]) { reject(@"image", @"Install the local Linux image before starting this computer",error); return; }
    NSFileHandle *imageFile=[NSFileHandle fileHandleForReadingAtPath:disk];
    NSData *header=[imageFile readDataOfLength:104]; [imageFile closeFile];
    const uint8_t *h=header.bytes;
    BOOL noBacking=header.length>=104;
    if (noBacking) {
      for (NSUInteger i=8;i<20;i++) if (h[i]!=0) noBacking=NO;
      for (NSUInteger i=32;i<36;i++) if (h[i]!=0) noBacking=NO;
    }
    if (!noBacking || memcmp(h,"QFI\xfb",4)!=0 || h[4]!=0 || h[5]!=0 || h[6]!=0 || h[7]!=3 || (h[79]&4)) {
      reject(@"image",@"Use an unencrypted QCOW2 v3 image without native backing or external data files",nil); return;
    }
    int probe=socket(AF_INET,SOCK_STREAM,0); struct sockaddr_in endpoint={0}; endpoint.sin_family=AF_INET; endpoint.sin_port=htons(18976); endpoint.sin_addr.s_addr=htonl(INADDR_LOOPBACK);
    BOOL portFree=probe>=0 && bind(probe,(struct sockaddr *)&endpoint,sizeof(endpoint))==0;
    if (probe>=0) close(probe);
    if (!portFree) { reject(@"port",@"This computer's local preview port is already in use",nil); return; }
    [fs setAttributes:@{NSFilePosixPermissions:@0600, NSFileProtectionKey:NSFileProtectionCompleteUntilFirstUserAuthentication} ofItemAtPath:disk error:nil];
    NSString *bootLog = [[[fs URLsForDirectory:NSCachesDirectory inDomains:NSUserDomainMask].firstObject path] stringByAppendingPathComponent:@"LinuxPreviewBoot.log"];
    [fs createFileAtPath:bootLog contents:NSData.data attributes:@{NSFilePosixPermissions:@0600}];
    NSString *firmware = [NSBundle.mainBundle.bundlePath stringByAppendingPathComponent:@"edk2-aarch64-code.fd"];
    if (![fs fileExistsAtPath:firmware]) { reject(@"firmware",@"The admitted Linux firmware is missing",nil); return; }
    AglitLinuxGuest *guest = [AglitLinuxGuest new]; guest.owner=owner; guest.handle=NSUUID.UUID.UUIDString; guest.origin=@"http://127.0.0.1:18976"; guest.control=-1;
    guest.queue=dispatch_queue_create("ai.aglit.mobile.linux.control",DISPATCH_QUEUE_SERIAL);
    NSString *stem=[NSTemporaryDirectory() stringByAppendingPathComponent:[@"l" stringByAppendingString:[NSUUID.UUID.UUIDString substringToIndex:8]]];
    guest.controlPath=[stem stringByAppendingString:@"c"];
    if ([guest.controlPath lengthOfBytesUsingEncoding:NSUTF8StringEncoding]>=sizeof(((struct sockaddr_un *)0)->sun_path)) { reject(@"socket",@"Private guest socket path is too long",nil); return; }
    Guest=guest;
    guest.thread=[[NSThread alloc] initWithBlock:^{ @autoreleasepool {
      NSString *library=[NSBundle.mainBundle.bundlePath stringByAppendingPathComponent:@"Frameworks/qemu-aarch64-softmmu.framework/qemu-aarch64-softmmu"];
      void *image=dlopen(library.fileSystemRepresentation,RTLD_NOW|RTLD_LOCAL);
      int (*initialize)(int,const char **,const char **)=image?dlsym(image,"qemu_init"):NULL;
      void (*loop)(void)=image?dlsym(image,"qemu_main_loop"):NULL;
      void (*cleanup)(void)=image?dlsym(image,"qemu_cleanup"):NULL;
      if (!initialize || !loop || !cleanup) { guest.failure=@"Linux emulator entry points are unavailable"; return; }
      NSMutableString *network=[@"user,id=net0" mutableCopy];
      for(NSInteger slot=0;slot<(ContainerEngine()?32:1);slot++)[network appendFormat:@",hostfwd=tcp:127.0.0.1:%ld-:%ld",18976+slot,8000+slot];
      NSArray<NSString *> *arguments=@[@"qemu-system-aarch64",@"-nodefaults",@"-machine",@"virt",@"-cpu",@"max,sve=off",@"-accel",@"tcg,thread=single,tb-size=32",@"-m",@"768",@"-smp",@"1",@"-bios",firmware,@"-drive",[NSString stringWithFormat:@"file=%@,format=qcow2,if=virtio",disk],@"-display",@"none",@"-serial",[@"file:" stringByAppendingString:bootLog],@"-monitor",@"none",@"-netdev",network,@"-device",@"virtio-net-pci,netdev=net0,romfile=",@"-device",@"virtio-rng-pci",@"-device",@"virtio-serial-pci",@"-chardev",[NSString stringWithFormat:@"socket,id=control,path=%@,server=on,wait=off",guest.controlPath],@"-device",@"virtserialport,chardev=control,name=ai.aglit.control"];
      const char **argv=calloc(arguments.count+1,sizeof(char *)); for (NSUInteger i=0;i<arguments.count;i++) argv[i]=strdup(arguments[i].UTF8String);
      const char *env[]={NULL}; int result=initialize((int)arguments.count,argv,env);
      AglitLinuxDiagnostic([NSString stringWithFormat:@"native-initialized=%d",result]);
      if (!result) { guest.forwardReady=YES; loop(); guest.forwardReady=NO; cleanup(); }
      guest.failure=[NSString stringWithFormat:@"Linux stopped (%d). Reopen Aglit to restart this preview.",result];
      if (guest.control>=0) shutdown(guest.control,SHUT_RDWR);
      for (NSUInteger i=0;i<arguments.count;i++) free((void *)argv[i]); free(argv);
    }}]; guest.thread.stackSize=16*1024*1024; [guest.thread start];
    resolve(logical ? ComputerResult(logical) : @{@"handle":guest.handle,@"origin":guest.origin});
  }
}
RCT_REMAP_METHOD(deleteComputerAssets, deleteAssetsNamespace:(NSString *)namespace computer:(NSString *)computer resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  NSRegularExpression *scope=[NSRegularExpression regularExpressionWithPattern:@"^[a-f0-9]{64}$" options:0 error:nil];
  NSRegularExpression *identity=[NSRegularExpression regularExpressionWithPattern:@"^mobile-[a-f0-9-]{36}$" options:0 error:nil];
  if(![scope numberOfMatchesInString:namespace ?: @"" options:0 range:NSMakeRange(0,namespace.length)]||![identity numberOfMatchesInString:computer ?: @"" options:0 range:NSMakeRange(0,computer.length)]){reject(@"scope",@"Native computer scope required",nil);return;}
  @synchronized(AglitLinuxGuest.class){
    NSString *owner=[NSString stringWithFormat:@"%@/%@",namespace,computer];
    if(Guest&&[Guest.owner isEqual:owner]){reject(@"busy",@"Stop the original Linux guest before deleting its files",nil);return;}
    NSFileManager *fs=NSFileManager.defaultManager;
    NSString *support=[fs URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject.path;
    NSString *root=[support stringByAppendingPathComponent:@"OnDeviceLinux"];
    NSString *account=[root stringByAppendingPathComponent:namespace],*directory=[account stringByAppendingPathComponent:computer];
    for(NSString *path in @[root,account,directory]){
      if(![fs fileExistsAtPath:path])continue;
      if(![[fs attributesOfItemAtPath:path error:nil][NSFileType] isEqual:NSFileTypeDirectory]){reject(@"storage",@"Original private Linux directory required",nil);return;}
    }
    NSError *error;
    if([fs fileExistsAtPath:directory]&&![fs removeItemAtPath:directory error:&error]){reject(@"storage",@"Linux computer files could not be removed",error);return;}
    resolve(nil);
  }
}
RCT_REMAP_METHOD(waitForPreview, waitForPreviewHandle:(NSString *)handle resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  if(ContainerEngine()) {
    @synchronized(AglitLinuxGuest.class) {
      NSMutableDictionary *computer=ComputerForHandle(handle);
      if(!computer||[computer[@"deleted"] boolValue]){reject(@"scope",@"Invalid Linux computer capability",nil);return;}
      resolve(nil);return;
    }
  }
  AglitLinuxGuest *guest=Guest;
  if (!handle.length || ![guest.handle isEqual:handle] || guest.failure) { reject(@"scope",@"Invalid or expired Linux computer capability",nil); return; }
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY,0),^{
    AglitLinuxDiagnostic(@"preview-waiting");
    NSDate *deadline=[NSDate dateWithTimeIntervalSinceNow:360];
    while (!guest.failure && deadline.timeIntervalSinceNow>0) {
      int fd=socket(AF_INET,SOCK_STREAM,0);
      if (fd>=0) {
        int yes=1; setsockopt(fd,SOL_SOCKET,SO_NOSIGPIPE,&yes,sizeof(yes));
        struct timeval timeout={2,0}; setsockopt(fd,SOL_SOCKET,SO_RCVTIMEO,&timeout,sizeof(timeout)); setsockopt(fd,SOL_SOCKET,SO_SNDTIMEO,&timeout,sizeof(timeout));
        struct sockaddr_in address={0}; address.sin_family=AF_INET; address.sin_port=htons(18976); address.sin_addr.s_addr=htonl(INADDR_LOOPBACK);
        BOOL ready=NO;
        if (guest.forwardReady && connect(fd,(struct sockaddr *)&address,sizeof(address))==0) {
          const char request[]="HEAD / HTTP/1.1\r\nHost: 127.0.0.1:18976\r\nConnection: close\r\n\r\n";
          if (send(fd,request,sizeof(request)-1,0)==sizeof(request)-1) {
            char response[128]; ssize_t count=recv(fd,response,sizeof(response),0);
            ready=count>=12 && (!memcmp(response,"HTTP/1.1 ",9) || !memcmp(response,"HTTP/1.0 ",9)) && response[9]=='2';
          }
        }
        close(fd);
        if (ready) { AglitLinuxDiagnostic(@"preview-http-ready"); resolve(nil); return; }
      }
      [NSThread sleepForTimeInterval:0.25];
    }
    AglitLinuxDiagnostic(@"preview-wait-failed");
    reject(@"preview",guest.failure ?: @"The Linux web server is not ready. Start a server on guest port 8000, then press Go.",nil);
  });
}
RCT_REMAP_METHOD(exchange, exchangeHandle:(NSString *)handle message:(NSString *)message resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  AglitLinuxGuest *guest=Guest;
  NSMutableDictionary *logical;
  @synchronized(AglitLinuxGuest.class){logical=ComputerForHandle(handle);}
  if (!handle.length || (ContainerEngine() ? !logical || [logical[@"deleted"] boolValue] : ![guest.handle isEqual:handle]) || guest.failure || message.length>8*1024*1024 || [message containsString:@"\n"]) { reject(@"scope",@"Invalid or expired Linux computer capability",nil); return; }
  dispatch_async(guest.queue,^{
    if (guest.failure || [logical[@"deleted"] boolValue]) { reject(@"linux",guest.failure ?: @"Employee deleted",nil); return; }
    NSString *wireMessage=message;
    if(ContainerEngine()) {
      NSData *data=[message dataUsingEncoding:NSUTF8StringEncoding];
      NSDictionary *request=[NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
      if(![request isKindOfClass:NSDictionary.class]||![request[@"id"] isKindOfClass:NSString.class]){reject(@"input",@"Closed Linux request required",nil);return;}
      NSDictionary *envelope=@{@"version":@2,@"id":request[@"id"],@"scope":logical[@"scope"],@"slot":logical[@"slot"],@"secret":logical[@"secret"],@"request":request};
      wireMessage=[[NSString alloc] initWithData:[NSJSONSerialization dataWithJSONObject:envelope options:0 error:nil] encoding:NSUTF8StringEncoding];
    }
    if (guest.control<0) {
      NSDate *deadline=[NSDate dateWithTimeIntervalSinceNow:180];
      while (!guest.failure && deadline.timeIntervalSinceNow>0) {
        int fd=socket(AF_UNIX,SOCK_STREAM,0); struct sockaddr_un address={0}; address.sun_family=AF_UNIX; strlcpy(address.sun_path,guest.controlPath.fileSystemRepresentation,sizeof(address.sun_path));
        if (connect(fd,(struct sockaddr *)&address,sizeof(address))==0) { guest.control=fd; AglitLinuxDiagnostic(@"guest-control-connected"); int yes=1; setsockopt(fd,SOL_SOCKET,SO_NOSIGPIPE,&yes,sizeof(yes)); struct timeval timeout={240,0}; setsockopt(fd,SOL_SOCKET,SO_RCVTIMEO,&timeout,sizeof(timeout)); setsockopt(fd,SOL_SOCKET,SO_SNDTIMEO,&timeout,sizeof(timeout)); break; }
        close(fd); [NSThread sleepForTimeInterval:0.2];
      }
    }
    if (guest.control<0) { reject(@"boot",guest.failure ?: @"Linux did not open its private control channel",nil); return; }
    NSData *request=[[wireMessage stringByAppendingString:@"\n"] dataUsingEncoding:NSUTF8StringEncoding]; const uint8_t *bytes=request.bytes; NSUInteger sent=0;
    while (sent<request.length) { ssize_t count=send(guest.control,bytes+sent,request.length-sent,0); if (count<=0) break; sent+=(NSUInteger)count; }
    NSMutableData *reply=[NSMutableData data]; BOOL complete=NO;
    while (sent==request.length && reply.length<=8*1024*1024) {
      // One request/response at a time; stop exactly at the frame boundary.
      char buffer[4096]; ssize_t count=recv(guest.control,buffer,sizeof(buffer),0); if (count<=0) break;
      char *newline=memchr(buffer,'\n',(size_t)count);
      if (newline) { if (newline!=buffer+count-1) break; [reply appendBytes:buffer length:(NSUInteger)(newline-buffer)]; complete=YES; break; }
      [reply appendBytes:buffer length:(NSUInteger)count];
    }
    NSString *response=complete?[[NSString alloc] initWithData:reply encoding:NSUTF8StringEncoding]:nil;
    if (!response) { close(guest.control); guest.control=-1; reject(@"channel",@"Linux control channel closed or timed out. Reopen Aglit to recover terminal access.",nil); return; }
    resolve(response);
  });
}
@end
