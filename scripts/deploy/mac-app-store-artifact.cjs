'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const team='JXF6MR68Q8',bundle='ai.aglit.desktop.store';
function command(program,args,options={}){try{return execFileSync(program,args,{stdio:['pipe','pipe','pipe'],timeout:120000,maxBuffer:2097152,...options});}catch{throw Error('Mac App Store native artifact validation failed');}}
function admitInstallerIdentity(sha1){
 if(typeof sha1!=='string'||! /^[A-F0-9]{40}$/.test(sha1))throw Error('Exact approved MAS installer identity required');
 const keychain=process.env.CSC_KEYCHAIN;
 if(keychain!==undefined){if(typeof keychain!=='string'||!path.isAbsolute(keychain)||path.resolve(keychain)!==keychain)throw Error('Canonical Store signing keychain required');const stat=fs.lstatSync(keychain);if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid()||(stat.mode&0o077))throw Error('Private Store signing keychain required');}
 const scope=keychain?[keychain]:[];
 const name='3rd Party Mac Developer Installer',valid=command('/usr/bin/security',['find-identity','-v',...scope]).toString('utf8');
 const candidates=[...new Set(valid.split('\n').filter(line=>line.includes('"'+name+': ')&&line.endsWith('('+team+')"')).map(line=>/([A-F0-9]{40}) "/.exec(line)?.[1]))];
 if(candidates.length!==1||candidates[0]!==sha1)throw Error('One exact valid current-team MAS installer key required');
 const pem=command('/usr/bin/security',['find-certificate','-a','-c',name,'-p',...scope]).toString('utf8');
 const certificates=[...new Map((pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g)||[]).map(text=>new crypto.X509Certificate(text)).filter(cert=>cert.fingerprint.replaceAll(':','')===sha1).map(cert=>[cert.fingerprint256,cert])).values()];
 if(certificates.length!==1)throw Error('Exact MAS installer certificate required');
 const cert=certificates[0],subject=Object.fromEntries(cert.subject.split('\n').map(line=>{const at=line.indexOf('=');return[line.slice(0,at),line.slice(at+1)];}));
 if(subject.OU!==team||!subject.CN?.startsWith(name+': ')||!subject.CN.endsWith('('+team+')')||Date.parse(cert.validTo)<=Date.now())throw Error('Current-team MAS installer certificate required');
 return Object.freeze({sha1,sha256:cert.fingerprint256.replaceAll(':',''),name:subject.CN});
}
function verifyPackageReport(report,installer){
 const statuses=report.split(/\r?\n/).filter(line=>/^[ \t]*Status:/.test(line)).map(line=>line.trim());
 const leaf=/^\s*1\.\s+([^\n]+)$/m.exec(report)?.[1].trim(),fingerprint=/SHA256 Fingerprint:\s*((?:[A-Fa-f0-9]{2}[: \t\r\n]*){32})/.exec(report)?.[1].replace(/[^A-Fa-f0-9]/g,'').toUpperCase();
 if(statuses.length!==1||!['Status: signed by a developer certificate issued by Apple for distribution','Status: signed by a developer certificate issued by Apple (Development)'].includes(statuses[0])||leaf!==installer.name||fingerprint!==installer.sha256)throw Error('MAS package does not match the exact approved installer identity');
}
function verifyPackage(file,installer){
 const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.mode,s.uid,s.nlink].join(':'),before=fs.lstatSync(file);
 if(!file.endsWith('.pkg')||!before.isFile()||before.isSymbolicLink()||before.uid!==process.getuid()||before.nlink!==1||(before.mode&0o022)||fs.realpathSync(file)!==file)throw Error('Owned MAS installer package required');
 verifyPackageReport(command('/usr/sbin/pkgutil',['--check-signature',file],{env:{...process.env,LC_ALL:'C',LANG:'C'}}).toString('utf8'),installer);
 if(stamp(fs.lstatSync(file))!==stamp(before))throw Error('MAS package changed during signature validation');
}
function verifyApplication(app,{version,build,profile,source}){
 const st=fs.lstatSync(app);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o022)||fs.realpathSync(app)!==app)throw Error('Original owned MAS app directory required');
 const plist=file=>JSON.parse(command('/usr/bin/plutil',['-convert','json','-o','-',file]).toString('utf8'));
 const info=plist(path.join(app,'Contents/Info.plist'));
 if(info.CFBundleIdentifier!==bundle||info.CFBundleShortVersionString!==version||info.CFBundleVersion!==build)throw Error('Exact MAS app identity/version required');
 const entry=require('./package-customer-mac.cjs').validate(require('./customer-controller-mac-store-entry.schema.json'),JSON.parse(fs.readFileSync(path.join(app,'Contents/Resources/customer-host-entry.json'),'utf8')));
 if(entry.sourceCommit!==source||entry.version!==version)throw Error('Exact source-owned MAS app required');
 command('/usr/bin/codesign',['--verify','--deep','--strict','-R','=anchor apple generic and identifier "'+bundle+'" and certificate leaf[subject.OU] = "'+team+'" and certificate leaf[field.1.2.840.113635.100.6.1.7] exists',app]);
 const entitlements=JSON.parse(command('/usr/bin/plutil',['-convert','json','-o','-','-'],{input:command('/usr/bin/codesign',['--display','--entitlements',':-',app])}).toString('utf8'));
 if(entitlements['com.apple.security.app-sandbox']!==true||entitlements['com.apple.security.get-task-allow']===true||entitlements['get-task-allow']===true||entitlements['com.apple.developer.team-identifier']!==team||entitlements['com.apple.application-identifier']!==team+'.'+bundle)throw Error('Distribution sandbox entitlements required');
 if(!fs.readFileSync(path.join(app,'Contents/embedded.provisionprofile')).equals(profile))throw Error('Exact embedded MAS distribution profile required');
}
module.exports={admitInstallerIdentity,verifyPackageReport,verifyPackage,verifyApplication};
