'use strict';
// Private one-time operator transport. A viewer/HTTP request cannot install or
// select this receipt. The receiver itself runs the pinned existing SSH peer,
// waits for its actual successful exit, then seals the bytes on original Agle.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {assertOriginalAglePipelineIdentity}=require('./original-agle-pipeline-identity.cjs');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const HOST='allens-windows.tailnet.ts.net';
const OWNER={deviceId:'ecc0ab8810cb1ebf',hostBinding:'customer-windows:676c8bd13d9372bb52c15e70399f4aeb32cb3939d7bd34ef780b0f44df72a34c',vmId:'5eb1bdb1-aa98-4a45-ae82-45bbb9dc0691',runtimeSid:'S-1-5-21-1778931381-4266543411-850914771-1001',publicKeyFingerprint:'d8fe6a00faa2d4b6716a8f3c7d39d30deccec9d8e48d6406f13e774a57521339',enrollmentSha256:'d3df62a35fbb18c7b30489018af1299bc44e1cee06d1358656db379738f7bd3f'};
const receiptDirectory=()=>path.join(os.homedir(),'.aglit-ai/pipelines/physical-host-handoff');
const receiptFile=()=>path.join(receiptDirectory(),'original-eglit-on-agle.json');
function held(file,maximum,privateOnly=true){
 const before=fs.lstatSync(file);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>maximum||before.uid!==process.getuid()||before.mode&(privateOnly?0o077:0o022)||fs.realpathSync(file)!==file)throw Error('Original operator file custody required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const bytes=fs.readFileSync(fd),actual=fs.fstatSync(fd),after=fs.lstatSync(file);if(['dev','ino','size','mode','uid','nlink','mtimeMs','ctimeMs'].some(key=>before[key]!==actual[key]||actual[key]!==after[key]))throw Error('Original operator file changed');return bytes;}finally{fs.closeSync(fd);}
}
function certificate(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>1048576)throw Error('Bounded original physical certificate required');
 const value=JSON.parse(bytes);
 if(value.version!==1||value.kind!=='aglit-original-windows-pipeline-handoff-v1'||Object.keys(OWNER).some(key=>value.owner?.[key]!==OWNER[key])||value.vmName!=='Aglit-Windows-VM'||!Number.isFinite(Date.parse(value.retiredAt))||Date.parse(value.retiredAt)>Date.now()+60000)throw Error('Original retired Eglit identity differs');
 if(typeof value.configurationText!=='string'||hash(Buffer.from(value.configurationText))!==value.configurationSha256)throw Error('Exact original configuration bytes required');
 const config=JSON.parse(value.configurationText),snapshot=value.nativeSnapshot;
 if(config.branch!=='master'||config.report?.runner!=='eglit'||config.targets?.length!==1||config.targets[0].id!=='desktop-app-win'||config.targets[0].package!=='packages/desktop-app'||snapshot?.version!==1||snapshot.kind!=='aglit-original-windows-pipeline-snapshot-v1'||snapshot.runnerId!=='eglit'||snapshot.sourceDeviceId!==OWNER.deviceId||snapshot.blockers?.length!==0||JSON.stringify(snapshot.targets)!==JSON.stringify(config.targets))throw Error('Original companion configuration and snapshot differ');
 const {sha256,...body}=snapshot;if(hash(Buffer.from(JSON.stringify(body)))!==sha256||value.nativeSnapshotSha256!==sha256)throw Error('Original native snapshot digest differs');
 return value;
}
function readOriginalWindowsHandoffOnAgle(){
 assertOriginalAglePipelineIdentity();
 const bytes=held(receiptFile(),1500000),packet=JSON.parse(bytes);
 if(packet.version!==1||packet.kind!=='aglit-original-eglit-ssh-receipt-v1'||packet.host!==HOST||packet.user!=='shiki'||packet.destinationDeviceId!=='6274c588cc041450'||!['knownHostsSha256','exporterSha256','certificateSha256'].every(key=>/^[a-f0-9]{64}$/.test(packet[key]||''))||typeof packet.certificateBase64!=='string'||!Number.isFinite(Date.parse(packet.receivedAt)))throw Error('Actual original SSH transport receipt required');
 const source=Buffer.from(packet.certificateBase64,'base64');if(source.toString('base64')!==packet.certificateBase64||hash(source)!==packet.certificateSha256)throw Error('Original certificate bytes differ');
 const value=certificate(source);
 return {owner:value.owner,certificateSha256:packet.certificateSha256,installedReceiptSha256:hash(bytes),certificate:value,nativeSnapshot:value.nativeSnapshot,configuration:JSON.parse(value.configurationText),configurationText:value.configurationText};
}
async function transferOriginalWindowsHandoffToAgle({exporterFile,exporterSha256}){
 assertOriginalAglePipelineIdentity();
 if(!/^[a-f0-9]{64}$/.test(exporterSha256||'')||!path.isAbsolute(exporterFile||''))throw Error('Reviewed standalone exporter path and SHA required');
 const exporter=held(exporterFile,4*1024*1024,false);if(hash(exporter)!==exporterSha256)throw Error('Reviewed exporter bytes differ');
 const knownHosts=path.join(os.homedir(),'.ssh/known_hosts'),pins=held(knownHosts,1048576,false),knownHostsSha256=hash(pins);
 const bootstrap="const fs=require('node:fs'),c=require('node:crypto'),M=require('node:module');const b=Buffer.from(fs.readFileSync(0,'utf8'),'base64');if(c.createHash('sha256').update(b).digest('hex')!=='"+exporterSha256+"')throw Error('Reviewed exporter mismatch');const m=new M('aglit-original-operator-export');m.filename='aglit-original-operator-export.cjs';m.paths=[];m._compile(b.toString('utf8'),m.filename);m.exports.exportOriginalWindowsPipelineHandoff("+JSON.stringify('C:\\Users\\shiki\\AppData\\Roaming\\Aglit Customer Host\\pipelines\\original-eglit-handoff.json')+").catch(()=>{console.error('Original physical export unavailable');process.exitCode=1});";
 const ps="$ErrorActionPreference='Stop'; & 'C:\\Program Files\\nodejs\\node.exe' -e '"+bootstrap.replace(/'/g,"''")+"';exit $LASTEXITCODE";
 const args=['-F','/dev/null','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','ConnectTimeout=8','-o','ConnectionAttempts=1','-o','GlobalKnownHostsFile=/dev/null','-o','UserKnownHostsFile='+knownHosts,'-o','HostKeyAlias='+HOST,'-o','CheckHostIP=no','-o','UpdateHostKeys=no','-o','VerifyHostKeyDNS=no','-o','ControlMaster=no','-o','ControlPath=none','shiki@'+HOST,'powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(ps,'utf16le').toString('base64')];
 const source=await new Promise((resolve,reject)=>{
  const child=spawn('/usr/bin/ssh',args,{stdio:['pipe','pipe','pipe'],env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:os.homedir()}});const chunks=[];let size=0,stderr=0,failed=false;
  const fail=()=>{if(failed)return;failed=true;child.kill('SIGTERM');reject(Error('Original pinned SSH export did not close successfully'));};
  const timer=setTimeout(fail,180000);
  child.on('error',fail);child.stdin.on('error',fail);child.stdout.on('data',bytes=>{size+=bytes.length;if(size>1048576)return fail();chunks.push(bytes);});child.stderr.on('data',bytes=>{stderr+=bytes.length;if(stderr>16384)fail();});
  child.on('close',(code,signal)=>{clearTimeout(timer);if(!failed&&code===0&&!signal)resolve(Buffer.concat(chunks));else if(!failed)fail();});child.stdin.end(exporter.toString('base64'));
 });
 if(hash(held(knownHosts,1048576,false))!==knownHostsSha256||hash(held(exporterFile,4*1024*1024,false))!==exporterSha256)throw Error('Operator transport source or host pins changed');
 assertOriginalAglePipelineIdentity();certificate(source);
 const packet={version:1,kind:'aglit-original-eglit-ssh-receipt-v1',host:HOST,user:'shiki',destinationDeviceId:'6274c588cc041450',knownHostsSha256,exporterSha256,certificateSha256:hash(source),certificateBase64:source.toString('base64'),receivedAt:new Date().toISOString()};
 const directory=receiptDirectory();fs.mkdirSync(directory,{recursive:true,mode:0o700});const entry=fs.lstatSync(directory);if(!entry.isDirectory()||entry.isSymbolicLink()||entry.uid!==process.getuid()||entry.mode&0o077||fs.realpathSync(directory)!==directory)throw Error('Private original receipt directory required');
 if(fs.existsSync(receiptFile())){const previous=readOriginalWindowsHandoffOnAgle();if(previous.certificateSha256!==packet.certificateSha256)throw Error('Another original physical handoff is already installed');return previous;}
 const temp=path.join(directory,'.original-eglit-'+crypto.randomUUID()+'.tmp'),fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
 try{try{fs.writeFileSync(fd,JSON.stringify(packet));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.linkSync(temp,receiptFile());}finally{fs.unlinkSync(temp);}

 const parent=fs.openSync(directory,'r');try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}return readOriginalWindowsHandoffOnAgle();
}
module.exports={readOriginalWindowsHandoffOnAgle,transferOriginalWindowsHandoffToAgle};
