'use strict';
// Public publisher pins are release inputs, never signing credentials or grants.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const schema=require('./customer-installer-windows-manifest.schema.json');
function parseWindowsPublisher(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='certificateThumbprint,subject'||
   typeof value.subject!=='string'||value.subject.length>1024||!/(?:^|,\s*)CN=Aglit AI(?:,|$)/.test(value.subject)||/[\r\n\0]/.test(value.subject)||
   typeof value.certificateThumbprint!=='string'||!/^[A-F0-9]{40}$/.test(value.certificateThumbprint))throw Error('Exact public Windows publisher pin required');
 return value;
}
function parseWindowsInstallerManifest(value,managedExisting=false){
 if(typeof managedExisting!=='boolean')throw Error('Explicit Windows artifact flavor required');
 require('./package-customer-mac.cjs').validate(managedExisting?require('./managed-host-windows-installer-manifest.schema.json'):schema,value);
 if(typeof value.signed!=='boolean'||(value.signed?!Object.hasOwn(value,'publisher'):Object.hasOwn(value,'publisher')))throw Error('Windows manifest signing identity required');
 if(value.signed)parseWindowsPublisher(value.publisher);
 return value;
}
function admitWindowsSignature(file,publisher,allowUnsigned=false){
 if(process.platform!=='win32'||process.arch!=='x64'||!path.isAbsolute(file))throw Error('Native Windows signature admission required');
 if(publisher)parseWindowsPublisher(publisher);else if(allowUnsigned!==true)throw Error('Signed Windows publisher required');
 const before=fs.lstatSync(file),stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>8*1024**3||fs.realpathSync(file).toLowerCase()!==path.resolve(file).toLowerCase())throw Error('Canonical actual Windows executable required');
 const script="$ErrorActionPreference='Stop';$s=Get-AuthenticodeSignature -LiteralPath $env:AGLIT_CUSTOMER_SIGNATURE_FILE;if($env:AGLIT_CUSTOMER_SIGNATURE_SUBJECT){if($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -cne $env:AGLIT_CUSTOMER_SIGNATURE_SUBJECT -or $s.SignerCertificate.Thumbprint.ToUpperInvariant() -cne $env:AGLIT_CUSTOMER_SIGNATURE_THUMBPRINT){throw 'Windows publisher rejected'};[Console]::Out.Write('authenticode-windows')}elseif($env:AGLIT_CUSTOMER_SIGNATURE_ALLOW_UNSIGNED -eq '1' -and $s.Status -eq 'NotSigned'){[Console]::Out.Write('explicit-unsigned-windows')}else{throw 'Windows signature rejected'}";
 let proof;
 try{proof=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,AGLIT_CUSTOMER_SIGNATURE_FILE:file,AGLIT_CUSTOMER_SIGNATURE_SUBJECT:publisher?.subject||'',AGLIT_CUSTOMER_SIGNATURE_THUMBPRINT:publisher?.certificateThumbprint||'',AGLIT_CUSTOMER_SIGNATURE_ALLOW_UNSIGNED:!publisher&&allowUnsigned===true?'1':'0'},encoding:'utf8',timeout:15000,maxBuffer:4096,windowsHide:true});}
 catch{throw Error('Native Windows publisher signature rejected');}
 if(stamp(fs.lstatSync(file))!==stamp(before)||proof!==(publisher?'authenticode-windows':'explicit-unsigned-windows'))throw Error('Windows executable changed or signature admission failed');
 return proof;
}
module.exports={parseWindowsPublisher,parseWindowsInstallerManifest,admitWindowsSignature};
