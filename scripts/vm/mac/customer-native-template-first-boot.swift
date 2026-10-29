import AppKit
import Virtualization
import CryptoKit
import Darwin

// Factory-only, visible setup on one capacity-qualified template. No automation,
// customer enrollment, saved RAM, employee adoption or publication authority.
enum Refused: Error { case custody }
func need(_ value: @autoclosure () throws -> Bool) throws { if try !value() { throw Refused.custody } }
func match(_ value:String,_ pattern:String)->Bool { value.range(of:pattern,options:.regularExpression) != nil }
func sha(_ bytes:Data)->String { SHA256.hash(data:bytes).map{String(format:"%02x",$0)}.joined() }
func json(_ value:Any)throws->Data { try JSONSerialization.data(withJSONObject:value,options:[.sortedKeys,.withoutEscapingSlashes]) }
func flag(_ value:Any?,_ expected:Bool)->Bool { guard let n=value as? NSNumber,CFGetTypeID(n)==CFBooleanGetTypeID() else{return false};return n.boolValue==expected }
func integer(_ value:Any?)throws->Int64 { guard let n=value as? NSNumber,CFGetTypeID(n) != CFBooleanGetTypeID(),n.doubleValue==Double(n.int64Value) else{throw Refused.custody};return n.int64Value }
func stamp(_ s:stat)->String { [String(s.st_dev),String(s.st_ino),String(s.st_uid),String(s.st_gid),String(s.st_mode),String(s.st_nlink),String(s.st_size),String(s.st_mtimespec.tv_sec),String(s.st_mtimespec.tv_nsec),String(s.st_ctimespec.tv_sec),String(s.st_ctimespec.tv_nsec)].joined(separator:":") }
func directory(_ file:String)throws { var s=stat();try need(lstat(file,&s)==0 && s.st_mode&S_IFMT==S_IFDIR && s.st_uid==getuid() && s.st_mode&0o077==0 && URL(fileURLWithPath:file).resolvingSymlinksInPath().path==file) }
func absent(_ file:String)throws { var s=stat();try need(lstat(file,&s) != 0 && errno==ENOENT) }
final class Held {
 let file:String,fd:Int32,original:stat,maximum:Int64
 init(_ file:String,_ maximum:Int64)throws {
  var s=stat();try need(lstat(file,&s)==0 && s.st_mode&S_IFMT==S_IFREG && s.st_uid==getuid() && s.st_nlink==1 && s.st_mode&0o077==0 && s.st_size>0 && s.st_size<=maximum && URL(fileURLWithPath:file).resolvingSymlinksInPath().path==file)
  self.file=file;self.maximum=maximum;original=s;fd=open(file,O_RDONLY|O_NOFOLLOW);try need(fd>=0)
  do{try unchanged()}catch{close(fd);throw error}
 }
 deinit{close(fd)}
 func current()throws->stat { var a=stat(),b=stat();try need(fstat(fd,&a)==0 && lstat(file,&b)==0 && stamp(a)==stamp(b) && a.st_dev==original.st_dev && a.st_ino==original.st_ino && a.st_uid==original.st_uid && a.st_gid==original.st_gid && a.st_mode==original.st_mode && a.st_nlink==1 && a.st_size>0 && a.st_size<=maximum && URL(fileURLWithPath:file).resolvingSymlinksInPath().path==file);return a }
 func unchanged()throws { try need(stamp(current())==stamp(original)) }
 func bytes()throws->Data { try unchanged();let count=Int(original.st_size);var bytes=Data(count:count);let n=bytes.withUnsafeMutableBytes{pread(fd,$0.baseAddress,count,0)};try need(n==bytes.count);try unchanged();return bytes }
 func digest(_ parent:pid_t)throws->String {
  let before=try current();var h=SHA256(),at:Int64=0,b=[UInt8](repeating:0,count:1_048_576)
  while at<before.st_size { try need(parent>1 && getppid()==parent);let n=pread(fd,&b,Int(min(Int64(b.count),before.st_size-at)),off_t(at));if n<0 && errno==EINTR{continue};try need(n>0);h.update(data:Data(b.prefix(n)));at+=Int64(n) }
  try need(stamp(current())==stamp(before));return h.finalize().map{String(format:"%02x",$0)}.joined()
 }
}
func record(_ held:Held)throws->[String:Any] { let bytes=try held.bytes();guard let value=try JSONSerialization.jsonObject(with:bytes) as? [String:Any],try json(value)==bytes else{throw Refused.custody};return value }
func writeNew(_ file:String,_ bytes:Data)throws {
 let fd=open(file,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW,0o600);try need(fd>=0);defer{close(fd)}
 try bytes.withUnsafeBytes{raw in var at=0;while at<raw.count {let n=Darwin.write(fd,raw.baseAddress!.advanced(by:at),raw.count-at);if n<0 && errno==EINTR{continue};try need(n>0);at+=n}};try need(fsync(fd)==0)
}
let receiptFields:Set<String>=["kind","capacitySha256","configurationSha256","initialDiskSha256","initialAuxiliaryStorageSha256","diskSha256","diskFileBytes","auxiliaryStorageSha256","helperPid","helperBirth","state","bootstrapQualified","runtimeReady","distributionEligible"]
final class FirstBoot:NSObject,NSApplicationDelegate,NSWindowDelegate,VZVirtualMachineDelegate {
 let parent=getppid(),output:String,cold:Bool,capacity:Held,configuration:Held,disk:Held,nvram:Held
 let capacityHash:String,configHash:String,initialDisk:String,initialNvram:String,firstBootHash:String?
 let firstBoot:Held?
 let settings:[String:Any],birth:[String:Int64]
 var window:NSWindow?,view:VZVirtualMachineView?,machine:VZVirtualMachine?,watch:Timer?,signals:[DispatchSourceSignal]=[]
 var started=false,closing=false,finished=false,stopRequested=false,stopDeadline:Date?
 init(_ args:[String])throws {
  cold=args.first=="--cold-restart";let rest=cold ? Array(args.dropFirst()):args
  try need(rest.count==2 && rest[0]=="--template" && getuid()>0 && parent>1)
  output=rest[1];let home=FileManager.default.homeDirectoryForCurrentUser.path,parentPath=home+"/.aglit-ai/pipelines/artifacts"
  try need(URL(fileURLWithPath:output).deletingLastPathComponent().path==parentPath && match(URL(fileURLWithPath:output).lastPathComponent,"^aglit-native-mac-template-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$"));try directory(parentPath);try directory(output)
  for leaf in ["state.json","state.vzvmsave"]{try absent(output+"/"+leaf)}
  capacity=try Held(output+"/capacity.json",16384);configuration=try Held(output+"/configuration.json",16384)
  disk=try Held(output+"/disk.img",128_000_000_000);nvram=try Held(output+"/nvram.bin",134_217_728)
  try need(flock(configuration.fd,LOCK_EX|LOCK_NB)==0)
  let bytes=try capacity.bytes(),c=try record(capacity);capacityHash=sha(bytes);configHash=sha(try configuration.bytes());settings=try record(configuration)
  try need(Set(c.keys)==Set(["kind","diskBytes","diskFileBytes","diskSha256","restoreSha256","restoreBytes","restoreBuild","osMajor","mainContainerBytes","mainContainerFreeBytes","recoveryPartitionBytes","configurationSha256","auxiliaryStorageSha256","capacityQualified","bootstrapQualified","runtimeReady","distributionEligible"]) && c["kind"] as? String=="aglit-native-mac-template-capacity-v1" && integer(c["diskBytes"])==128_000_000_000 && integer(c["osMajor"])==26 && flag(c["capacityQualified"],true) && flag(c["bootstrapQualified"],false) && flag(c["runtimeReady"],false) && flag(c["distributionEligible"],false) && c["configurationSha256"] as? String==configHash)
  try need(integer(c["restoreBytes"])>0 && integer(c["restoreBytes"])<=34_359_738_368 && match(c["restoreSha256"] as? String ?? "","^[a-f0-9]{64}$") && match(c["restoreBuild"] as? String ?? "","^[A-Za-z0-9.]{1,32}$"))
  try need(integer(c["mainContainerBytes"])>=100_000_000_000 && integer(c["mainContainerBytes"])<=128_000_000_000 && integer(c["mainContainerFreeBytes"])>=64_000_000_000 && integer(c["mainContainerFreeBytes"])<=integer(c["mainContainerBytes"]) && integer(c["recoveryPartitionBytes"])>0 && integer(c["recoveryPartitionBytes"])<=16_000_000_000)
  try need(Set(settings.keys)==Set(["kind","diskFormat","diskBytes","hardwareModel","machineIdentifier","macAddress","cpuCount","memoryBytes","osMajor","restoreBuild"]) && settings["kind"] as? String=="aglit-native-mac-template-configuration-v1" && settings["diskFormat"] as? String=="asif" && integer(settings["diskBytes"])==128_000_000_000 && integer(settings["osMajor"])==26 && integer(settings["cpuCount"])==2 && integer(settings["memoryBytes"])==4_294_967_296 && settings["restoreBuild"] as? String==c["restoreBuild"] as? String)
  var info=proc_bsdinfo();try need(proc_pidinfo(getpid(),PROC_PIDTBSDINFO,0,&info,Int32(MemoryLayout<proc_bsdinfo>.size))==Int32(MemoryLayout<proc_bsdinfo>.size));birth=["seconds":Int64(info.pbi_start_tvsec),"microseconds":Int64(info.pbi_start_tvusec)]
  if cold {
   let first=try Held(output+"/firstboot-stopped.json",16384),value=try record(first);firstBoot=first;firstBootHash=sha(try first.bytes())
   try need(Set(value.keys)==receiptFields && value["kind"] as? String=="aglit-native-mac-template-firstboot-stopped-v1" && value["capacitySha256"] as? String==capacityHash && value["configurationSha256"] as? String==configHash && value["initialDiskSha256"] as? String==c["diskSha256"] as? String && value["initialAuxiliaryStorageSha256"] as? String==c["auxiliaryStorageSha256"] as? String && value["state"] as? String=="stopped" && flag(value["bootstrapQualified"],false) && flag(value["runtimeReady"],false) && flag(value["distributionEligible"],false))
   let previousPid=try integer(value["helperPid"]);try need(previousPid>1 && previousPid<=Int64(Int32.max) && kill(pid_t(previousPid),0) != 0 && errno==ESRCH)
   guard let previousBirth=value["helperBirth"] as? [String:Any] else{throw Refused.custody};try need(Set(previousBirth.keys)==Set(["seconds","microseconds"]) && integer(previousBirth["seconds"])>0 && integer(previousBirth["microseconds"])>=0 && integer(previousBirth["microseconds"])<1_000_000)
   guard let d=value["diskSha256"] as? String,let n=value["auxiliaryStorageSha256"] as? String else{throw Refused.custody};initialDisk=d;initialNvram=n;try need(integer(value["diskFileBytes"])==disk.original.st_size)
  }else{
   firstBootHash=nil;firstBoot=nil;guard let d=c["diskSha256"] as? String,let n=c["auxiliaryStorageSha256"] as? String else{throw Refused.custody};initialDisk=d;initialNvram=n;try need(integer(c["diskFileBytes"])==disk.original.st_size)
   try absent(output+"/firstboot-started.json");try absent(output+"/firstboot-stopped.json")
  }
  try absent(output+"/cold-restart-started.json");try absent(output+"/cold-restart-stopped.json")
  try need(match(initialDisk,"^[a-f0-9]{64}$") && match(initialNvram,"^[a-f0-9]{64}$") && disk.digest(parent)==initialDisk && nvram.digest(parent)==initialNvram)
  super.init()
 }
 var prefix:String{cold ? "cold-restart":"firstboot"}
 func applicationDidFinishLaunching(_ notification:Notification){do{try launch()}catch{preserve("Native first boot could not start. Preserve the original template and its receipts.")}}
 func launch()throws {
  try directory(output);try capacity.unchanged();try configuration.unchanged();try firstBoot?.unchanged();try disk.unchanged();try nvram.unchanged();try need(getppid()==parent)
  guard let h=settings["hardwareModel"] as? String,let hb=Data(base64Encoded:h),let hardware=VZMacHardwareModel(dataRepresentation:hb),hardware.isSupported,let m=settings["machineIdentifier"] as? String,let mb=Data(base64Encoded:m),let identifier=VZMacMachineIdentifier(dataRepresentation:mb),let address=settings["macAddress"] as? String,match(address,"^[a-f0-9]{2}(:[a-f0-9]{2}){5}$"),let mac=VZMACAddress(string:address) else{throw Refused.custody}
  let platform=VZMacPlatformConfiguration();platform.hardwareModel=hardware;platform.machineIdentifier=identifier;platform.auxiliaryStorage=VZMacAuxiliaryStorage(contentsOf:URL(fileURLWithPath:nvram.file))
  let config=VZVirtualMachineConfiguration();config.platform=platform;config.bootLoader=VZMacOSBootLoader();config.cpuCount=2;config.memorySize=4_294_967_296
  config.storageDevices=[VZVirtioBlockDeviceConfiguration(attachment:try VZDiskImageStorageDeviceAttachment(url:URL(fileURLWithPath:disk.file),readOnly:false))]
  let network=VZVirtioNetworkDeviceConfiguration();network.attachment=VZNATNetworkDeviceAttachment();network.macAddress=mac;config.networkDevices=[network]
  let graphics=VZMacGraphicsDeviceConfiguration();graphics.displays=[VZMacGraphicsDisplayConfiguration(widthInPixels:1024,heightInPixels:768,pixelsPerInch:72)];config.graphicsDevices=[graphics];config.keyboards=[VZUSBKeyboardConfiguration()];config.pointingDevices=[VZUSBScreenCoordinatePointingDeviceConfiguration()];try config.validate()
  let vm=VZVirtualMachine(configuration:config);vm.delegate=self;machine=vm
  let frame=NSRect(x:0,y:0,width:1024,height:768),screen=VZVirtualMachineView(frame:frame);screen.virtualMachine=vm;screen.capturesSystemKeys=true;view=screen
  let w=NSWindow(contentRect:frame,styleMask:[.titled,.closable,.resizable,.miniaturizable],backing:.buffered,defer:false);w.title="Aglit Native Template — "+(cold ? "Cold Restart":"First Boot");w.contentView=screen;w.delegate=self;w.isReleasedWhenClosed=false;w.center();w.makeKeyAndOrderFront(nil);w.makeFirstResponder(screen);window=w;NSApp.activate(ignoringOtherApps:true)
  var start:[String:Any]=["kind":cold ? "aglit-native-mac-template-cold-restart-started-v1":"aglit-native-mac-template-firstboot-started-v1","capacitySha256":capacityHash,"configurationSha256":configHash,"initialDiskSha256":initialDisk,"initialAuxiliaryStorageSha256":initialNvram,"helperPid":getpid(),"helperBirth":birth]
  if let firstBootHash{start["firstBootSha256"]=firstBootHash};try writeNew(output+"/"+prefix+"-started.json",json(start));started=true
  watch=Timer.scheduledTimer(withTimeInterval:2,repeats:true){_ in if getppid() != self.parent{self.shutdown()};if let deadline=self.stopDeadline,Date()>deadline{self.stopDeadline=nil;self.preserve("Guest shutdown remains unconfirmed. Keep this helper and original template for recovery.")}}
  for number in [SIGTERM,SIGINT,SIGHUP]{signal(number,SIG_IGN);let source=DispatchSource.makeSignalSource(signal:number,queue:.main);source.setEventHandler{self.shutdown()};source.resume();signals.append(source)}
  vm.start{result in DispatchQueue.main.async{switch result{case .success:if self.closing{self.shutdown()};case .failure:self.preserve("Native first boot did not complete. Preserve this helper and original template.")}}}
 }
 func shutdown(){
  if finished{return};closing=true
  guard let vm=machine,vm.state == .running else{return}
  if stopRequested{return}
  do{try need(vm.canRequestStop);try vm.requestStop();stopRequested=true;stopDeadline=Date().addingTimeInterval(120)}catch{preserve("Guest OS shutdown could not be requested. Use the normal guest Shut Down menu; no force-stop will occur.")}
 }
 func windowShouldClose(_ sender:NSWindow)->Bool{shutdown();return finished}
 func applicationShouldTerminate(_ sender:NSApplication)->NSApplication.TerminateReply{if finished{return .terminateNow};shutdown();return .terminateCancel}
 func guestDidStop(_ virtualMachine:VZVirtualMachine){
  guard virtualMachine===machine,virtualMachine.state == .stopped else{preserve("Original native stopped state could not be verified.");return};watch?.invalidate();watch=nil;view?.virtualMachine=nil;machine=nil
  DispatchQueue.main.async{do{try self.stopped()}catch{self.preserve("Stopped template could not be verified. Preserve the template and incomplete receipts.")}}
 }
 func virtualMachine(_ virtualMachine:VZVirtualMachine,didStopWithError error:Error){preserve("Native guest stopped unexpectedly. Preserve the original template and incomplete receipts.")}
 func stopped()throws {
  try need(machine==nil && started);try directory(output);try capacity.unchanged();try configuration.unchanged();try firstBoot?.unchanged();for leaf in ["state.json","state.vzvmsave"]{try absent(output+"/"+leaf)}
  let d=try disk.digest(parent),n=try nvram.digest(parent)
  var receipt:[String:Any]=["kind":cold ? "aglit-native-mac-template-cold-restart-stopped-v1":"aglit-native-mac-template-firstboot-stopped-v1","capacitySha256":capacityHash,"configurationSha256":configHash,"initialDiskSha256":initialDisk,"initialAuxiliaryStorageSha256":initialNvram,"diskSha256":d,"diskFileBytes":try disk.current().st_size,"auxiliaryStorageSha256":n,"helperPid":getpid(),"helperBirth":birth,"state":"stopped","bootstrapQualified":false,"runtimeReady":false,"distributionEligible":false]
  if let firstBootHash{receipt["firstBootSha256"]=firstBootHash};try writeNew(output+"/"+prefix+"-stopped.json",json(receipt));finished=true;NSApp.terminate(nil)
 }
 func preserve(_ message:String){FileHandle.standardError.write(Data((message+"\n").utf8));if !started{view?.virtualMachine=nil;machine=nil;exit(1)};window?.title="Aglit Native Template — Recovery Required"}
}
umask(0o077);do{let delegate=try FirstBoot(Array(CommandLine.arguments.dropFirst()));let app=NSApplication.shared;app.setActivationPolicy(.regular);app.delegate=delegate;withExtendedLifetime(delegate){app.run()}}catch{FileHandle.standardError.write(Data("Original capacity-qualified native template required. Existing files were preserved.\n".utf8));exit(1)}
