import Foundation
import Virtualization
import CryptoKit
import Darwin

// Build-only Apple template creation or read-only retained capacity inspection.
// Never adopt an employee VM, resize a partition or publish an image.
let diskBytes: Int64 = 128_000_000_000
let osMajor = 26
let installationAllocationBudgetBytes: Int64 = 64_000_000_000
let reserveBytes: Int64 = 10_000_000_000
let producerParentPid = getppid()
enum Rejected: Error { case guardFailed, installationCancelled, installationResultNotStopped }
enum CancellationReason: String { case none, signal, parent, lowSpace = "low-space", inputChanged = "input-changed", custody, capacityUnavailable = "capacity-unavailable" }
func failureEvidence(_ error: Error, phase: String, cancelled: Bool, cancellationReason: CancellationReason, machine: VZVirtualMachine?) {
 let phases: Set<String> = ["input","restore-image","storage","blank-disk","configuration","installation","shutdown","filesystem-inspection","partition-layout","stopped-disk-hash"]
 let reason: String
 switch error { case Rejected.installationCancelled: reason="installation-cancelled";case Rejected.installationResultNotStopped: reason="installation-result-not-stopped";case Rejected.guardFailed: reason="guard-rejected";default:reason="native-error" }
 var state="none"
 if let machine=machine { switch machine.state {case .stopped:state="stopped";case .running:state="running";case .paused:state="paused";case .error:state="error";case .starting:state="starting";case .pausing:state="pausing";case .resuming:state="resuming";case .stopping:state="stopping";default:state="other"} }
 var errors=[[String:Any]](),current: NSError?=error as NSError,seen=Set<ObjectIdentifier>()
 while let value=current,errors.count<4,seen.insert(ObjectIdentifier(value)).inserted {
  // Error domains are identifiers only; never emit descriptions or other userInfo.
  let domain=value.domain
  let known = ["NSPOSIXErrorDomain","NSCocoaErrorDomain","NSOSStatusErrorDomain","NSURLErrorDomain","VZErrorDomain","AMRestoreErrorDomain","MIInstallerErrorDomain","InstallationError"].contains(domain) || domain.hasPrefix("com.apple.")
  let normalized=known && domain.utf8.count<=96 && matches(domain,"^[A-Za-z0-9_.-]{1,96}$") ? domain : "other"
  errors.append(["domain":normalized,"code":value.code])
  current=value.userInfo[NSUnderlyingErrorKey] as? NSError
 }
 let evidence: [String:Any] = ["kind":"aglit-native-template-failure-v1","phase":phases.contains(phase) ? phase : "other","reason":reason,"cancelled":cancelled,"cancelReason":cancellationReason.rawValue,"vmState":state,"errors":errors]
 if let bytes=try? json(evidence) {FileHandle.standardError.write(bytes+Data([10]))}
}
func require(_ value: @autoclosure () throws -> Bool) throws { if try !value() { throw Rejected.guardFailed } }
func matches(_ value: String, _ pattern: String) -> Bool { value.range(of:pattern,options:.regularExpression) != nil }
func sha(_ value: Data) -> String { SHA256.hash(data:value).map { String(format:"%02x",$0) }.joined() }
func stamp(_ s: stat) -> String { [String(s.st_dev),String(s.st_ino),String(s.st_uid),String(s.st_gid),String(s.st_mode),String(s.st_nlink),String(s.st_size),String(s.st_mtimespec.tv_sec),String(s.st_mtimespec.tv_nsec),String(s.st_ctimespec.tv_sec),String(s.st_ctimespec.tv_nsec)].joined(separator:":") }
func directory(_ file: String) throws {
 var s=stat();try require(lstat(file,&s)==0 && s.st_mode&S_IFMT==S_IFDIR && s.st_uid==getuid() && s.st_mode&0o077==0 && URL(fileURLWithPath:file).resolvingSymlinksInPath().path==file)
}
final class Held {
 let file:String,fd:Int32,original:stat
 init(_ file:String,maximum:Int64) throws {
  var s=stat();try require(lstat(file,&s)==0 && s.st_mode&S_IFMT==S_IFREG && s.st_uid==getuid() && s.st_nlink==1 && s.st_mode&0o022==0 && s.st_size>0 && s.st_size<=maximum && URL(fileURLWithPath:file).resolvingSymlinksInPath().path==file)
  self.file=file;original=s;fd=open(file,O_RDONLY|O_NOFOLLOW);try require(fd>=0)
  do { try unchanged() } catch { close(fd);throw error }
 }
 deinit { close(fd) }
 func unchanged() throws { var a=stat(),b=stat();try require(fstat(fd,&a)==0 && lstat(file,&b)==0 && stamp(a)==stamp(original) && stamp(b)==stamp(original)) }
 func digest() throws -> String {
  var hash=SHA256(),offset:Int64=0,buffer=[UInt8](repeating:0,count:1_048_576)
  while offset<original.st_size { try require(producerParentPid>1 && getppid()==producerParentPid);let count=pread(fd,&buffer,Int(min(Int64(buffer.count),original.st_size-offset)),off_t(offset));if count<0 && errno==EINTR {continue};try require(count>0);hash.update(data:Data(buffer.prefix(count)));offset+=Int64(count) }
  try unchanged();return hash.finalize().map { String(format:"%02x",$0) }.joined()
 }
}
func writeNew(_ file:String,_ bytes:Data) throws {
 let fd=open(file,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW,0o600);try require(fd>=0);defer{close(fd)}
 try bytes.withUnsafeBytes { raw in var offset=0;while offset<raw.count { let n=Darwin.write(fd,raw.baseAddress!.advanced(by:offset),raw.count-offset);if n<0 && errno==EINTR{continue};try require(n>0);offset+=n } };try require(fsync(fd)==0)
}
func json(_ value:Any) throws -> Data { try JSONSerialization.data(withJSONObject:value,options:[.sortedKeys,.withoutEscapingSlashes]) }
func command(_ executable:String,_ args:[String],maximum:Int=1_048_576) throws -> Data {
 let process=Process(),out=Pipe();process.executableURL=URL(fileURLWithPath:executable);process.arguments=args
 process.environment=["PATH":"/usr/bin:/bin:/usr/sbin:/sbin","HOME":FileManager.default.homeDirectoryForCurrentUser.path,"LANG":"en_US.UTF-8","LC_ALL":"en_US.UTF-8"]
 process.standardInput=FileHandle.nullDevice;process.standardOutput=out;process.standardError=FileHandle.nullDevice
 try process.run();var result=Data();while let bytes=try out.fileHandleForReading.read(upToCount:65536),!bytes.isEmpty { try require(result.count+bytes.count<=maximum);result.append(bytes) };process.waitUntilExit();try require(process.terminationReason == .exit && process.terminationStatus==0);return result
}
func plist(_ data:Data) throws -> [String:Any] { guard let value=try PropertyListSerialization.propertyList(from:data,format:nil) as? [String:Any] else{throw Rejected.guardFailed};return value }
func integer(_ value:Any?) throws -> Int64 { guard let n=value as? NSNumber,CFGetTypeID(n) != CFBooleanGetTypeID(),n.doubleValue==Double(n.int64Value) else {throw Rejected.guardFailed};return n.int64Value }

final class Producer {
 let input:[String:Any],source:Held?,output:String,parent:String,parentPid:pid_t
 var retainedFiles:[Held]=[]
 var machine:VZVirtualMachine?,installer:VZMacOSInstaller?,watch:Timer?,sources:[DispatchSourceSignal]=[]
 var cancelled=false,started=false,finished=false,configuration=Data(),restoreBuild="",phase="restore-image"
 var reportedInstallationPercent = -1
 var cancellationReason: CancellationReason = .none
 init(_ input:[String:Any]) throws {
  if input["kind"] as? String == "aglit-native-mac-template-retained-input-v1" {
   try require(Set(input.keys)==["kind","outputDirectory","helper","helperSha256","diskBytes","restoreSha256","restoreBytes","restoreBuild","osMajor","diskSha256","configurationSha256","auxiliaryStorageSha256"] && integer(input["diskBytes"])==diskBytes)
   guard let output=input["outputDirectory"] as? String,let helper=input["helper"] as? String,let helperHash=input["helperSha256"] as? String,let build=input["restoreBuild"] as? String,let restoreHash=input["restoreSha256"] as? String else{throw Rejected.guardFailed}
   parent=FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".aglit-ai/purgeable-artifacts").path
   try directory(parent);try directory(output)
   try require(URL(fileURLWithPath:output).deletingLastPathComponent().path==parent && matches(URL(fileURLWithPath:output).lastPathComponent,"^aglit-native-mac-template-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$"))
   try require(Set(FileManager.default.contentsOfDirectory(atPath:output))==["disk.img","nvram.bin","configuration.json"] && matches(build,"^[A-Za-z0-9.]{1,32}$") && matches(restoreHash,"^[a-f0-9]{64}$") && (1...34_359_738_368).contains(integer(input["restoreBytes"])) && integer(input["osMajor"])==osMajor)
   let binary=try Held(helper,maximum:10_485_760);try require(binary.digest()==helperHash && URL(fileURLWithPath:CommandLine.arguments[0]).resolvingSymlinksInPath().path==helper)
   var files:[Held]=[]
   for (name,key,maximum) in [("configuration.json","configurationSha256",Int64(16384)),("nvram.bin","auxiliaryStorageSha256",Int64(134_217_728)),("disk.img","diskSha256",diskBytes)] {
    guard let expected=input[key] as? String,matches(expected,"^[a-f0-9]{64}$") else{throw Rejected.guardFailed}
    let file=try Held(output+"/"+name,maximum:maximum);try require(file.digest()==expected);files.append(file)
   }
   try require(flock(files[0].fd,LOCK_EX|LOCK_NB)==0)
   let bytes=try Data(contentsOf:URL(fileURLWithPath:output+"/configuration.json"))
   guard let config=try JSONSerialization.jsonObject(with:bytes) as? [String:Any] else{throw Rejected.guardFailed}
   try require(Set(config.keys)==["kind","diskFormat","diskBytes","hardwareModel","machineIdentifier","macAddress","cpuCount","memoryBytes","osMajor","restoreBuild"] && config["kind"] as? String == "aglit-native-mac-template-configuration-v1" && config["diskFormat"] as? String == "asif" && integer(config["diskBytes"])==diskBytes && integer(config["osMajor"])==integer(input["osMajor"]) && config["restoreBuild"] as? String == build)
   self.input=input;source=nil;self.output=output;parentPid=producerParentPid;retainedFiles=files;configuration=bytes;restoreBuild=build
   try verifyInputs();return
  }
  try require(Set(input.keys)==["kind","restoreImage","restoreSha256","restoreBytes","outputDirectory","helper","helperSha256","diskBytes"] && input["kind"] as? String == "aglit-native-mac-template-input-v1" && integer(input["diskBytes"])==diskBytes)
  guard let image=input["restoreImage"] as? String,let expected=input["restoreSha256"] as? String,let output=input["outputDirectory"] as? String,let helper=input["helper"] as? String,let helperHash=input["helperSha256"] as? String else {throw Rejected.guardFailed}
  try require(matches(expected,"^[a-f0-9]{64}$") && matches(helperHash,"^[a-f0-9]{64}$") && image.hasSuffix(".ipsw") && image.hasPrefix("/") && helper.hasPrefix("/"))
  parent=FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".aglit-ai/pipelines/artifacts").path
  try require(URL(fileURLWithPath:output).deletingLastPathComponent().path==parent && matches(URL(fileURLWithPath:output).lastPathComponent,"^aglit-native-mac-template-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$"))
  try directory(parent);var absent=stat();try require(lstat(output,&absent) != 0 && errno==ENOENT)
  let held=try Held(image,maximum:34_359_738_368);try require(held.original.st_size==integer(input["restoreBytes"]) && held.digest()==expected)
  let binary=try Held(helper,maximum:10_485_760);try require(binary.digest()==helperHash && URL(fileURLWithPath:CommandLine.arguments[0]).resolvingSymlinksInPath().path==helper)
  try require(producerParentPid>1 && getppid()==producerParentPid);self.input=input;source=held;self.output=output;parentPid=producerParentPid
 }
 func verifyInputs() throws {try source?.unchanged();for file in retainedFiles{try file.unchanged()};try require(parentPid>1 && getppid()==parentPid)}
 func capacity(_ file:String) throws {
  let value=try URL(fileURLWithPath:file).resourceValues(forKeys:[.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage
  let requiredBytes=installationAllocationBudgetBytes+reserveBytes
  var raw=statfs();try require(statfs(file,&raw)==0 && UInt64(raw.f_bavail)*UInt64(raw.f_bsize)>=UInt64(requiredBytes) && (value ?? 0)>=requiredBytes)
 }
 func cancel(_ reason: CancellationReason) { if finished{return};if !cancelled {cancellationReason=reason};cancelled=true;if started {installer?.progress.cancel()} }
 func run() {
  for number in [SIGINT,SIGTERM,SIGHUP] {signal(number,SIG_IGN);let source=DispatchSource.makeSignalSource(signal:number,queue:.main);source.setEventHandler{self.cancel(.signal)};source.resume();sources.append(source)}
  if source==nil {DispatchQueue.main.async{do{try self.qualify()}catch{self.fail(error)}};return}
  VZMacOSRestoreImage.load(from:URL(fileURLWithPath:source!.file)) { result in DispatchQueue.main.async {do {let image=try result.get();try self.configure(image)}catch{self.fail(error)}} }
 }
 func configure(_ image:VZMacOSRestoreImage) throws {
  try require(!cancelled && image.isSupported && image.operatingSystemVersion.majorVersion==osMajor && getppid()==parentPid)
  guard let needs=image.mostFeaturefulSupportedConfiguration else{throw Rejected.guardFailed}
  try require(needs.minimumSupportedCPUCount<=2 && needs.minimumSupportedMemorySize<=4_294_967_296)
  phase="storage";try verifyInputs();try capacity(parent);try require(mkdir(output,0o700)==0);try directory(output);phase="blank-disk"
  _=try command("/usr/sbin/diskutil",["image","create","blank","--fs","none","--format","ASIF","--size",String(diskBytes)+"B",output+"/disk.img"])
  try require(chmod(output+"/disk.img",0o600)==0)
  phase="configuration";let platform=VZMacPlatformConfiguration();platform.hardwareModel=needs.hardwareModel;platform.machineIdentifier=VZMacMachineIdentifier()
  platform.auxiliaryStorage=try VZMacAuxiliaryStorage(creatingStorageAt:URL(fileURLWithPath:output+"/nvram.bin"),hardwareModel:needs.hardwareModel,options:[])
  try require(chmod(output+"/nvram.bin",0o600)==0)
  let config=VZVirtualMachineConfiguration();config.platform=platform;config.bootLoader=VZMacOSBootLoader();config.cpuCount=2;config.memorySize=4_294_967_296
  config.storageDevices=[VZVirtioBlockDeviceConfiguration(attachment:try VZDiskImageStorageDeviceAttachment(url:URL(fileURLWithPath:output+"/disk.img"),readOnly:false))]
  let network=VZVirtioNetworkDeviceConfiguration();network.attachment=VZNATNetworkDeviceAttachment();network.macAddress=VZMACAddress.randomLocallyAdministered();config.networkDevices=[network]
  let graphics=VZMacGraphicsDeviceConfiguration();graphics.displays=[VZMacGraphicsDisplayConfiguration(widthInPixels:1024,heightInPixels:768,pixelsPerInch:72)];config.graphicsDevices=[graphics]
  config.keyboards=[VZUSBKeyboardConfiguration()];config.pointingDevices=[VZUSBScreenCoordinatePointingDeviceConfiguration()];try config.validate()
  restoreBuild=image.buildVersion;try require(matches(restoreBuild,"^[A-Za-z0-9.]{1,32}$"))
  configuration=try json(["kind":"aglit-native-mac-template-configuration-v1","diskFormat":"asif","diskBytes":diskBytes,"hardwareModel":needs.hardwareModel.dataRepresentation.base64EncodedString(),"machineIdentifier":platform.machineIdentifier.dataRepresentation.base64EncodedString(),"macAddress":network.macAddress.string,"cpuCount":2,"memoryBytes":4_294_967_296,"osMajor":osMajor,"restoreBuild":restoreBuild])
  try writeNew(output+"/configuration.json",configuration);try verifyInputs();try capacity(output);try require(!cancelled)
  phase="installation";machine=VZVirtualMachine(configuration:config);installer=VZMacOSInstaller(virtualMachine:machine!,restoringFromImageAt:URL(fileURLWithPath:source!.file));started=true
  watch=Timer.scheduledTimer(withTimeInterval:2,repeats:true){_ in
   do {
    do {try directory(self.output)} catch {self.cancel(.custody);throw error}
    do {try self.verifyInputs()} catch {self.cancel(.inputChanged);throw error}
    if getppid() != self.parentPid {self.cancel(.parent);throw Rejected.guardFailed}
    var raw=statfs()
    if statfs(self.output,&raw) != 0 {self.cancel(.capacityUnavailable);throw Rejected.guardFailed}
    if UInt64(raw.f_bavail)*UInt64(raw.f_bsize)<UInt64(reserveBytes) {self.cancel(.lowSpace);throw Rejected.guardFailed}
    if let fraction=self.installer?.progress.fractionCompleted,fraction.isFinite,fraction>=0,fraction<=1 {
     let percent=Int(fraction*100)
     // Monotonic presentation bounds this diagnostic to at most 101 lines.
     if percent>self.reportedInstallationPercent {
      self.reportedInstallationPercent=percent
      FileHandle.standardError.write(Data(("{\"kind\":\"aglit-native-template-progress-v1\",\"phase\":\"installation\",\"percent\":"+String(percent)+"}\n").utf8))
     }
    }
   }catch{/* Installation completion owns cancellation/error reporting and native join. */}
  }
  installer!.install { result in
   self.watch?.invalidate();self.watch=nil
   do {try result.get();try self.verifyInputs();self.installer=nil;self.finalizeInstallation()}catch{self.fail(error)}
  }
 }
 func finalizeInstallation() {
  phase="shutdown"
  guard let vm=machine else{fail(Rejected.installationResultNotStopped);return}
  let release:()->Void = {
   do {try require(vm.state == .stopped);try self.verifyInputs();self.watch?.invalidate();self.watch=nil;self.machine=nil
    // Wait for this callback to return and release its writable attachment.
    DispatchQueue.main.async {do {if self.cancelled{throw Rejected.installationCancelled};try self.qualify()}catch{self.fail(error)}}
   }catch{self.fail(error)}
  }
  if vm.state == .stopped {release();return}
  guard vm.canStop else{fail(Rejected.installationResultNotStopped);return}
  self.watch=Timer.scheduledTimer(withTimeInterval:60,repeats:false){_ in self.fail(Rejected.installationResultNotStopped)}
  // Apple installation has completed; stop only this producer's new VM.
  vm.stop {error in DispatchQueue.main.async {if let error=error{self.fail(error)}else{release()}}}
 }
 func qualify() throws {
  phase="filesystem-inspection";try require(!cancelled && machine==nil && installer==nil && getppid()==parentPid);try directory(output);try verifyInputs()
  let imageInfo=try plist(command("/usr/sbin/diskutil",["image","info","--plist",output+"/disk.img"]))
  let sizeInfo=imageInfo["Size Info"] as? [String:Any],total=sizeInfo?["Total Bytes"] ?? imageInfo["Size"]
  try require(integer(total)==diskBytes)
  if let other=imageInfo["Size"] {try require(integer(other)==diskBytes)}
  let attached=try plist(command("/usr/sbin/diskutil",["image","attach","--plist","--readOnly","--noMount",output+"/disk.img"]))
  guard let entries=attached["system-entities"] as? [[String:Any]] else{throw Rejected.guardFailed}
  let wholeDisks=entries.filter{entry in guard let device=entry["dev-entry"] as? String else{return false};return matches(device,"^(?:/dev/)?disk[0-9]+$")}
  // A partitioned image also returns synthesized APFS whole disks. Only the
  // GUID physical root owns the attachment; never select an APFS synthesis.
  let guidDisks=wholeDisks.filter{$0["content-hint"] as? String == "GUID_partition_scheme"}
  let attachedRoot: [String:Any]
  if guidDisks.count==1 {attachedRoot=guidDisks[0]}
  else {try require(guidDisks.isEmpty && wholeDisks.count==1);attachedRoot=wholeDisks[0]}
  let device=attachedRoot["dev-entry"] as! String
  let disk=device.hasPrefix("/dev/") ? device : "/dev/"+device
  phase="partition-layout";var mainBytes:Int64=0,freeBytes:Int64=0,recoveryBytes:Int64=0
  do {
   try require(attachedRoot["content-hint"] as? String == "GUID_partition_scheme")
   let listing=try plist(command("/usr/sbin/diskutil",["list","-plist",disk]))
   guard let roots=listing["AllDisksAndPartitions"] as? [[String:Any]],roots.count==1,let root=roots.first,let partitions=root["Partitions"] as? [[String:Any]],let physical=root["DeviceIdentifier"] as? String else{throw Rejected.guardFailed}
   try require("/dev/"+physical==disk && integer(root["Size"])==diskBytes)
   let main=partitions.filter{$0["Content"] as? String == "Apple_APFS"},recovery=partitions.filter{$0["Content"] as? String == "Apple_APFS_Recovery"}
   try require(main.count==1 && recovery.count==1)
   guard let device=main[0]["DeviceIdentifier"] as? String,matches(device,"^disk[0-9]+s[0-9]+$") else{throw Rejected.guardFailed}
   let info=try plist(command("/usr/sbin/diskutil",["info","-plist",device]))
   guard let container=info["APFSContainerReference"] as? String,matches(container,"^disk[0-9]+$") else{throw Rejected.guardFailed}
   let apfs=try plist(command("/usr/sbin/diskutil",["apfs","list","-plist",container]))
   guard let containers=apfs["Containers"] as? [[String:Any]],containers.count==1,let c=containers.first,let stores=c["PhysicalStores"] as? [[String:Any]],stores.count==1,stores[0]["DeviceIdentifier"] as? String == device,let volumes=c["Volumes"] as? [[String:Any]] else{throw Rejected.guardFailed}
   mainBytes=try integer(c["CapacityCeiling"]);freeBytes=try integer(c["CapacityFree"]);recoveryBytes=try integer(recovery[0]["Size"])
   try require(mainBytes>=100_000_000_000 && mainBytes<=diskBytes && integer(main[0]["Size"])==mainBytes && freeBytes>=64_000_000_000 && freeBytes<=mainBytes && recoveryBytes>0 && recoveryBytes<=16_000_000_000)
   let roles=Set(volumes.flatMap{($0["Roles"] as? [String]) ?? []});try require(roles.contains("System") && roles.contains("Data"))
  }catch{_ = try? command("/usr/sbin/diskutil",["eject",disk]);throw error}
  _=try command("/usr/sbin/diskutil",["eject",disk]);try require(!cancelled);try verifyInputs();try directory(output)
  phase="stopped-disk-hash";let diskFile=try Held(output+"/disk.img",maximum:diskBytes),auxiliary=try Held(output+"/nvram.bin",maximum:134_217_728)
  let result:[String:Any]=["kind":"aglit-native-mac-template-capacity-v1","diskBytes":diskBytes,"diskFileBytes":diskFile.original.st_size,"diskSha256":try diskFile.digest(),"restoreSha256":input["restoreSha256"]!,"restoreBytes":input["restoreBytes"]!,"restoreBuild":restoreBuild,"osMajor":osMajor,"mainContainerBytes":mainBytes,"mainContainerFreeBytes":freeBytes,"recoveryPartitionBytes":recoveryBytes,"configurationSha256":sha(configuration),"auxiliaryStorageSha256":try auxiliary.digest(),"capacityQualified":true,"bootstrapQualified":false,"runtimeReady":false,"distributionEligible":false]
  try verifyInputs();try require(getppid()==parentPid && !cancelled);let bytes=try json(result);try writeNew(output+"/capacity.json",bytes);finished=true;FileHandle.standardOutput.write(bytes+Data([10]));exit(0)
 }
 func fail(_ error: Error){finished=true;watch?.invalidate();failureEvidence(error,phase:phase,cancelled:cancelled,cancellationReason:cancellationReason,machine:machine);FileHandle.standardError.write(Data(("Native Apple template did not qualify during "+phase+"; preserve its owned output.\n").utf8));exit(1)}
}
var active:Producer?
do {
 try require(CommandLine.arguments.count==1 && ProcessInfo.processInfo.operatingSystemVersion.majorVersion>=26)
 var data=Data(),buffer=[UInt8](repeating:0,count:4096)
 while true {let n=Darwin.read(STDIN_FILENO,&buffer,buffer.count);if n<0 && errno==EINTR{continue};try require(n>=0);if n==0{break};try require(data.count+n<=16384);data.append(contentsOf:buffer.prefix(n))}
 guard let request=try JSONSerialization.jsonObject(with:data) as? [String:Any] else{throw Rejected.guardFailed}
 active=try Producer(request);active!.run();RunLoop.main.run()
}catch{failureEvidence(error,phase:"input",cancelled:false,cancellationReason:.none,machine:nil);FileHandle.standardError.write(Data("Native Apple template input was rejected.\n".utf8));exit(1)}
