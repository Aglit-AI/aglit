import Foundation
import CryptoKit
import Darwin

// Build-only, stopped new-template export. No VM startup, signing, registry,
// account mutation, or catalog admission. Failed candidates remain private.
enum Refused: Error { case guardFailed }
func need(_ condition: @autoclosure () throws -> Bool) throws { if try !condition() { throw Refused.guardFailed } }
func sha(_ bytes: Data) -> String { SHA256.hash(data: bytes).map { String(format:"%02x",$0) }.joined() }
func json(_ value: Any) throws -> Data { try JSONSerialization.data(withJSONObject:value,options:[.sortedKeys,.withoutEscapingSlashes]) }
func matches(_ text: String,_ pattern: String) -> Bool { text.range(of:pattern,options:.regularExpression) != nil }
func integer(_ value: Any?) throws -> Int64 {
 guard let n=value as? NSNumber,CFGetTypeID(n) != CFBooleanGetTypeID(),n.doubleValue==Double(n.int64Value) else { throw Refused.guardFailed };return n.int64Value
}
func stamp(_ s: stat) -> String { [String(s.st_dev),String(s.st_ino),String(s.st_uid),String(s.st_gid),String(s.st_mode),String(s.st_nlink),String(s.st_size),String(s.st_mtimespec.tv_sec),String(s.st_mtimespec.tv_nsec),String(s.st_ctimespec.tv_sec),String(s.st_ctimespec.tv_nsec)].joined(separator:":") }
final class Directory {
 let path:String,fd:Int32,original:stat
 init(_ path:String) throws {
  self.path=path;var s=stat();try need(lstat(path,&s)==0 && s.st_mode&S_IFMT==S_IFDIR && s.st_uid==getuid() && s.st_mode&0o077==0 && URL(fileURLWithPath:path).resolvingSymlinksInPath().path==path);original=s
  fd=open(path,O_RDONLY|O_NOFOLLOW);try need(fd>=0);do{try current()}catch{close(fd);throw error}
 }
 deinit{close(fd)}
 func current() throws {var a=stat(),b=stat();try need(fstat(fd,&a)==0 && lstat(path,&b)==0 && a.st_dev==original.st_dev && a.st_ino==original.st_ino && a.st_uid==getuid() && a.st_mode&0o077==0 && a.st_mode&S_IFMT==S_IFDIR && b.st_dev==a.st_dev && b.st_ino==a.st_ino && b.st_mode==a.st_mode && URL(fileURLWithPath:path).resolvingSymlinksInPath().path==path)}
}
final class Held {
 let path:String,fd:Int32,original:stat
 init(_ path:String,_ maximum:Int64) throws {
  self.path=path;var s=stat();try need(lstat(path,&s)==0 && s.st_mode&S_IFMT==S_IFREG && s.st_uid==getuid() && s.st_nlink==1 && s.st_mode&0o077==0 && s.st_size>0 && s.st_size<=maximum && URL(fileURLWithPath:path).resolvingSymlinksInPath().path==path);original=s
  fd=open(path,O_RDONLY|O_NOFOLLOW);try need(fd>=0);do{try need(flock(fd,LOCK_EX|LOCK_NB)==0);try current()}catch{close(fd);throw error}
 }
 deinit{close(fd)}
 func current() throws {var a=stat(),b=stat();try need(fstat(fd,&a)==0 && lstat(path,&b)==0 && stamp(a)==stamp(original) && stamp(b)==stamp(original))}
 func read(_ offset:Int64,_ count:Int) throws -> Data {
  try need(offset>=0 && count>0 && offset+Int64(count)<=original.st_size);var value=Data(count:count)
  try value.withUnsafeMutableBytes{raw in var at=0;while at<count{let n=pread(fd,raw.baseAddress!.advanced(by:at),count-at,off_t(offset+Int64(at)));if n<0 && errno==EINTR{continue};try need(n>0);at+=n}};try current();return value
 }
 func small() throws -> Data {try need(original.st_size<=65536);return try read(0,Int(original.st_size))}
 func object() throws -> ([String:Any],Data) {let data=try small();guard let value=try JSONSerialization.jsonObject(with:data) as? [String:Any] else{throw Refused.guardFailed};try need(json(value)==data);return(value,data)}
 func digest(_ live:()throws->Void) throws -> String {var hash=SHA256(),offset:Int64=0;while offset<original.st_size{try live();let bytes=try read(offset,Int(min(4*1024*1024,original.st_size-offset)));hash.update(data:bytes);offset+=Int64(bytes.count)};try current();return hash.finalize().map{String(format:"%02x",$0)}.joined()}
}
let parentPid=getppid()
var cancelled=false
var signals:[DispatchSourceSignal]=[]
for number in [SIGTERM,SIGINT,SIGHUP]{signal(number,SIG_IGN);let source=DispatchSource.makeSignalSource(signal:number,queue:.global());source.setEventHandler{cancelled=true};source.resume();signals.append(source)}
func live() throws {try need(!cancelled && parentPid>1 && getppid()==parentPid)}
func command(_ executable:String,_ args:[String]) throws -> Data {
 try live();let process=Process(),out=Pipe();process.executableURL=URL(fileURLWithPath:executable);process.arguments=args
 process.environment=["PATH":"/usr/bin:/bin:/usr/sbin:/sbin","HOME":FileManager.default.homeDirectoryForCurrentUser.path,"LC_ALL":"en_US.UTF-8"]
 process.standardInput=FileHandle.nullDevice;process.standardOutput=out;process.standardError=out
 // These fixed, read-only native inquiries have small bounded replies.
 try process.run();let timeout=DispatchWorkItem{if process.isRunning{process.terminate()}};DispatchQueue.global().asyncAfter(deadline:.now()+10,execute:timeout)
 var result=Data();while let chunk=try out.fileHandleForReading.read(upToCount:65536),!chunk.isEmpty{if result.count+chunk.count>1_048_576{process.terminate();process.waitUntilExit();throw Refused.guardFailed};result.append(chunk)}
 process.waitUntilExit();timeout.cancel();try live()
 try need(process.terminationReason == .exit && process.terminationStatus==0);return result
}
@discardableResult func writeNew(_ path:String,_ data:Data) throws -> String {
 try live();let fd=open(path,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW,0o600);try need(fd>=0);defer{close(fd)}
 try data.withUnsafeBytes{raw in var at=0;while at<raw.count{try live();let n=Darwin.write(fd,raw.baseAddress!.advanced(by:at),raw.count-at);if n<0 && errno==EINTR{continue};try need(n>0);at+=n}};try need(fsync(fd)==0)
 var s=stat();try need(fstat(fd,&s)==0 && s.st_mode&S_IFMT==S_IFREG && s.st_uid==getuid() && s.st_nlink==1 && s.st_mode&0o777==0o600 && s.st_size==data.count)
 var named=stat();try need(lstat(path,&named)==0 && stamp(named)==stamp(s));return stamp(s)
}
func exportTemplate(_ input:[String:Any]) throws {
 try need(Set(input.keys)==["kind","templateDirectory","outputDirectory","firstBootReceiptSha256"] && input["kind"] as? String == "aglit-native-mac-template-export-input-v1")
 guard let source=input["templateDirectory"] as? String,let output=input["outputDirectory"] as? String,let receiptHash=input["firstBootReceiptSha256"] as? String else{throw Refused.guardFailed}
 let parent=FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".aglit-ai/purgeable-artifacts").path
 let uuid="[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}"
 try need(URL(fileURLWithPath:source).deletingLastPathComponent().path==parent && matches(URL(fileURLWithPath:source).lastPathComponent,"^aglit-native-mac-template-"+uuid+"$") && URL(fileURLWithPath:output).deletingLastPathComponent().path==parent && matches(URL(fileURLWithPath:output).lastPathComponent,"^aglit-native-mac-template-export-"+uuid+"$") && matches(receiptHash,"^[a-f0-9]{64}$"))
 let parentHeld=try Directory(parent),sourceHeld=try Directory(source)
 let capacity=try Held(source+"/capacity.json",65536),configuration=try Held(source+"/configuration.json",16384),firstboot=try Held(source+"/firstboot-stopped.json",16384)
 let(c,capacityBytes)=try capacity.object(),(config,configBytes)=try configuration.object(),(boot,bootBytes)=try firstboot.object()
 try need(Set(c.keys)==["kind","diskBytes","diskFileBytes","diskSha256","restoreSha256","restoreBytes","restoreBuild","osMajor","mainContainerBytes","mainContainerFreeBytes","recoveryPartitionBytes","configurationSha256","auxiliaryStorageSha256","capacityQualified","bootstrapQualified","runtimeReady","distributionEligible"])
 try need(Set(config.keys)==["kind","diskFormat","diskBytes","hardwareModel","machineIdentifier","macAddress","cpuCount","memoryBytes","osMajor","restoreBuild"])
 try need(integer(c["mainContainerBytes"])<=128_000_000_000 && integer(c["mainContainerFreeBytes"])<=integer(c["mainContainerBytes"]) && integer(c["recoveryPartitionBytes"])>0 && integer(c["recoveryPartitionBytes"])<=16_000_000_000 && c["restoreBuild"] as? String == config["restoreBuild"] as? String)
 try need(sha(bootBytes)==receiptHash && Set(boot.keys)==["kind","capacitySha256","configurationSha256","initialDiskSha256","initialAuxiliaryStorageSha256","diskSha256","diskFileBytes","auxiliaryStorageSha256","helperPid","helperBirth","state","bootstrapQualified","runtimeReady","distributionEligible"] && boot["kind"] as? String == "aglit-native-mac-template-firstboot-stopped-v1" && boot["state"] as? String == "stopped")
 for key in ["bootstrapQualified","runtimeReady","distributionEligible"]{try need(boot[key] as? Bool == false && c[key] as? Bool == false)}
 try need(c["kind"] as? String == "aglit-native-mac-template-capacity-v1" && c["capacityQualified"] as? Bool == true && integer(c["diskBytes"])==128_000_000_000 && integer(c["mainContainerBytes"])>=100_000_000_000 && integer(c["mainContainerFreeBytes"])>=64_000_000_000 && integer(c["osMajor"])==26)
 try need(boot["capacitySha256"] as? String == sha(capacityBytes) && boot["configurationSha256"] as? String == sha(configBytes) && c["configurationSha256"] as? String == sha(configBytes) && boot["initialDiskSha256"] as? String == c["diskSha256"] as? String && boot["initialAuxiliaryStorageSha256"] as? String == c["auxiliaryStorageSha256"] as? String)
 try need(config["kind"] as? String == "aglit-native-mac-template-configuration-v1" && config["diskFormat"] as? String == "asif" && integer(config["diskBytes"])==128_000_000_000 && integer(config["osMajor"])==26)
 var stoppedReceipt=boot,coldReceipt:Held?=nil,coldHash:String?=nil
 var absent=stat()
 if lstat(source+"/cold-restart-stopped.json",&absent)==0 {
  let held=try Held(source+"/cold-restart-stopped.json",16384),value=try held.object();coldReceipt=held;coldHash=sha(value.1)
  try need(Set(value.0.keys)==Set(boot.keys).union(["firstBootSha256"]) && value.0["kind"] as? String == "aglit-native-mac-template-cold-restart-stopped-v1" && value.0["state"] as? String == "stopped" && value.0["firstBootSha256"] as? String == receiptHash)
  for key in ["capacitySha256","configurationSha256"]{try need(value.0[key] as? String == boot[key] as? String)}
  for key in ["bootstrapQualified","runtimeReady","distributionEligible"]{try need(value.0[key] as? Bool == false)}
  try need(value.0["initialDiskSha256"] as? String == boot["diskSha256"] as? String && value.0["initialAuxiliaryStorageSha256"] as? String == boot["auxiliaryStorageSha256"] as? String)
  stoppedReceipt=value.0
 } else {
  try need(errno==ENOENT)
  try need(lstat(source+"/cold-restart-started.json",&absent) != 0 && errno==ENOENT)
 }
 guard let hardware=config["hardwareModel"] as? String,let hardwareBytes=Data(base64Encoded:hardware),!hardwareBytes.isEmpty,hardwareBytes.count<=8192,let birth=stoppedReceipt["helperBirth"] as? [String:Any] else{throw Refused.guardFailed}
 try need(Set(birth.keys)==["seconds","microseconds"] && integer(birth["seconds"])>0 && integer(birth["microseconds"])>=0 && integer(birth["microseconds"])<1_000_000)
 let pid=try integer(stoppedReceipt["helperPid"]);try need(pid>1 && pid<=Int32.max)
 let disk=try Held(source+"/disk.img",128_000_000_000),nvram=try Held(source+"/nvram.bin",134_217_728)
 try need(integer(stoppedReceipt["diskFileBytes"])==disk.original.st_size)
 func stopped() throws {
  try live();try parentHeld.current();try sourceHeld.current();try capacity.current();try configuration.current();try firstboot.current();try coldReceipt?.current();try disk.current();try nvram.current()
  errno=0;try need(kill(pid_t(pid),0) == -1 && errno==ESRCH)
  let openPids=try command("/usr/sbin/lsof",["-t","--",disk.path,nvram.path])
  guard let text=String(data:openPids,encoding:.utf8) else{throw Refused.guardFailed}
  let owners=text.split(separator:"\n");try need(!owners.isEmpty && owners.allSatisfy{Int32($0)==getpid()})
  let raw=try command("/usr/bin/hdiutil",["info","-plist"])
  guard let info=try PropertyListSerialization.propertyList(from:raw,format:nil) as? [String:Any],let images=info["images"] as? [[String:Any]] else{throw Refused.guardFailed}
  for image in images{guard let imagePath=image["image-path"] as? String else{throw Refused.guardFailed};try need(URL(fileURLWithPath:imagePath).resolvingSymlinksInPath().path != disk.path)}
 }
 var originalSpace=statfs();try need(statfs(parent,&originalSpace)==0 && UInt64(originalSpace.f_bavail)*UInt64(originalSpace.f_bsize)>=10_000_000_000)
 try stopped();try need(disk.digest(live)==stoppedReceipt["diskSha256"] as? String && nvram.digest(live)==stoppedReceipt["auxiliaryStorageSha256"] as? String);try stopped()
 var missing=stat();try need(lstat(output,&missing) != 0 && errno==ENOENT && mkdir(output,0o700)==0)
 let outputHeld=try Directory(output);try writeNew(output+"/export-started.json",json(["kind":"aglit-native-template-export-started-v1","firstBootReceiptSha256":receiptHash,"capacitySha256":sha(capacityBytes),"configurationSha256":sha(configBytes),"distributionEligible":false]))
 try need(mkdir(output+"/blobs",0o700)==0 && mkdir(output+"/blobs/sha256",0o700)==0)
 let blobs=try Directory(output+"/blobs/sha256")
 var compressedBytes:Int64=0,outputStamps:[String:String]=[:]
 func reserve(_ bytes:Int) throws {try live();try outputHeld.current();try blobs.current();var s=statfs();try need(statfs(output,&s)==0 && UInt64(s.f_bavail)*UInt64(s.f_bsize)>=10_000_000_000+UInt64(bytes))}
 func blob(_ data:Data,_ type:String,_ annotations:[String:String]?=nil) throws -> [String:Any] {
  try need(data.count>0 && data.count<=536_870_912);try reserve(data.count)
  let hash=sha(data),file=blobs.path+"/"+hash
  if FileManager.default.fileExists(atPath:file){let existing=try Held(file,536_870_912);try need(existing.digest(live)==hash);outputStamps[file]=stamp(existing.original)}else{outputStamps[file]=try writeNew(file,data)}
  var value:[String:Any]=["mediaType":type,"digest":"sha256:"+hash,"size":data.count];if let annotations{value["annotations"]=annotations};return value
 }
 let imageConfig=try json(["hardwareModel":hardware,"diskFormat":"asif"]),empty=Data("{}".utf8)
 let emptyDescriptor=try blob(empty,"application/vnd.oci.empty.v1+json")
 var layers:[[String:Any]]=[try blob(imageConfig,"application/vnd.cirruslabs.tart.config.v1")];compressedBytes+=Int64(imageConfig.count)
 var fullHash=SHA256(),offset:Int64=0,lastPercent = -1
 while offset<disk.original.st_size {
  try stopped()
  try autoreleasepool {
   let raw=try disk.read(offset,Int(min(268_435_456,disk.original.st_size-offset)));fullHash.update(data:raw)
   let packed=try (raw as NSData).compressed(using:.lz4) as Data
   try need(packed.count<=536_870_912 && ((try (packed as NSData).decompressed(using:.lz4)) as Data)==raw)
   let layer=try blob(packed,"application/vnd.cirruslabs.tart.disk.v2",["org.cirruslabs.tart.uncompressed-size":String(raw.count),"org.cirruslabs.tart.uncompressed-content-digest":"sha256:"+sha(raw)])
   layers.append(layer);compressedBytes+=Int64(packed.count);offset+=Int64(raw.count)
  }
  try need(layers.count<512 && compressedBytes<=137_438_953_472)
  let percent=Int(offset*100/disk.original.st_size);if percent>lastPercent{lastPercent=percent;FileHandle.standardError.write(Data(("{\"kind\":\"aglit-native-template-export-progress-v1\",\"percent\":"+String(percent)+"}\n").utf8))}
 }
 let diskHash=fullHash.finalize().map{String(format:"%02x",$0)}.joined();try need(diskHash==stoppedReceipt["diskSha256"] as? String)
 let nvramBytes=try nvram.read(0,Int(nvram.original.st_size));try need(sha(nvramBytes)==stoppedReceipt["auxiliaryStorageSha256"] as? String)
 layers.append(try blob(nvramBytes,"application/vnd.cirruslabs.tart.nvram.v1"));compressedBytes+=Int64(nvramBytes.count)
 let manifest=try json(["schemaVersion":2,"mediaType":"application/vnd.oci.image.manifest.v1+json","artifactType":"application/vnd.cirruslabs.tart.vm.v1","config":emptyDescriptor,"layers":layers]);try need(manifest.count<=65536)
 let manifestDescriptor=try blob(manifest,"application/vnd.oci.image.manifest.v1+json")
 try writeNew(output+"/oci-layout",json(["imageLayoutVersion":"1.0.0"]))
 try writeNew(output+"/index.json",json(["schemaVersion":2,"manifests":[manifestDescriptor]]))
 try stopped();try need(disk.digest(live)==diskHash && nvram.digest(live)==sha(nvramBytes));try stopped()
 let candidate:[String:Any]=["digest":sha(manifest),"manifestBytes":manifest.count,"compressedBytes":compressedBytes,"diskBytes":128_000_000_000,"diskFileBytes":disk.original.st_size,"diskFormat":"asif","layerCount":layers.count,"configLayerBytes":imageConfig.count,"minHostMajor":26,"osMajor":26]
 let receipt:[String:Any]=["kind":"aglit-native-mac-template-export-v1","firstBootReceiptSha256":receiptHash,"capacitySha256":sha(capacityBytes),"configurationSha256":sha(configBytes),"diskSha256":diskHash,"auxiliaryStorageSha256":sha(nvramBytes),"candidate":candidate,"repositoryAdmissionRequired":true,"coldRestartObserved":coldHash != nil,"coldRestartReceiptSha256":coldHash as Any? ?? NSNull(),"bootstrapQualified":false,"runtimeReady":false,"distributionEligible":false]
 try reserve(0);try outputHeld.current();try blobs.current();for (file,expected) in outputStamps{var actual=stat();try need(lstat(file,&actual)==0 && stamp(actual)==expected)};try stopped();try writeNew(output+"/export.json",json(receipt));FileHandle.standardOutput.write(try json(receipt)+Data([10]))
}
do {
 try need(CommandLine.arguments.count==3 && CommandLine.arguments[1]=="--input" && ProcessInfo.processInfo.operatingSystemVersion.majorVersion>=26)
 let input=try Held(CommandLine.arguments[2],16384);let(value,_)=try input.object();try exportTemplate(value);try input.current()
} catch {FileHandle.standardError.write(Data("Stopped native template export refused; preserve original inputs and any private candidate.\n".utf8));exit(1)}
