'use strict';
// Finder localizes a bundle only when its raw display name matches its disk name.
// Keep the established bundle/executable paths; change these two display keys
// before signing in every shipped locale, including the development fallback.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const need=value=>{if(!value)throw Error('Mac app display localization refused');};
function directory(file){const s=fs.lstatSync(file);need(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(file)===file);}
const exists=file=>{try{fs.lstatSync(file);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}};
function dictionary(file){const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size<=1048576);const value=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',file],{encoding:'utf8',timeout:10000,maxBuffer:1048576}));need(value&&typeof value==='object'&&!Array.isArray(value));return value;}
function identity(flavor){
 if(flavor==='desktop-dev'||flavor==='desktop-staging'){
  const value=require('../../packages/desktop-app/shared/desktop-environment.cjs').descriptor(flavor.slice('desktop-'.length));
  return{name:value.productName,bundle:value.appId,display:value.productName};
 }
 need(flavor===undefined||flavor==='mac-app-store'||flavor==='computer-use');
 return flavor==='mac-app-store'?{name:'Aglit',bundle:'ai.aglit.mobile',display:'Aglit Mini Computer'}:{name:'Aglit AI',bundle:'ai.aglit.desktop',display:flavor==='computer-use'?'Aglit Computer Use':'Aglit Mini Computer'};
}
const escape=value=>value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
// Electron's native startup looks up helpers using the raw main CFBundleName.
// executableName controls the outer filename but does not control builder helper
// names. Refuse a mismatch before signing, while keeping visible localization.
function assertMacAppHelperLookup(app,flavor){
 const expected=identity(flavor);
 need(typeof app==='string'&&path.isAbsolute(app)&&path.basename(app)===expected.name+'.app');directory(app);
 const contents=path.join(app,'Contents');directory(contents);
 const info=dictionary(path.join(contents,'Info.plist'));
 need(info.CFBundleName===expected.name&&info.CFBundleExecutable===expected.name&&info.CFBundleIdentifier===expected.bundle);
 const frameworks=path.join(contents,'Frameworks');directory(frameworks);
 for(const [suffix,id]of [['',''],[' (GPU)','.GPU'],[' (Plugin)','.Plugin'],[' (Renderer)','.Renderer']]){
  const name=info.CFBundleName+' Helper'+suffix,helper=path.join(frameworks,name+'.app');directory(helper);
  const root=path.join(helper,'Contents'),macos=path.join(root,'MacOS');directory(root);directory(macos);
  const metadata=dictionary(path.join(root,'Info.plist')),executable=path.join(macos,name),file=fs.lstatSync(executable);
  need(metadata.CFBundleExecutable===name&&metadata.CFBundleIdentifier===info.CFBundleIdentifier+'.helper'+id&&
    file.isFile()&&!file.isSymbolicLink()&&file.nlink===1&&fs.realpathSync(executable)===executable&&Boolean(file.mode&0o111));
 }
}
function localizeMacAppDisplayName(app,flavor){
 const expected=identity(flavor);
 need(typeof app==='string'&&path.isAbsolute(app)&&path.basename(app)===expected.name+'.app');directory(app);
 const contents=path.join(app,'Contents'),resources=path.join(contents,'Resources');directory(contents);directory(resources);
 const info=dictionary(path.join(contents,'Info.plist'));need(info.CFBundleName===expected.name&&info.CFBundleDisplayName===expected.name&&info.CFBundleIdentifier===expected.bundle&&info.CFBundleDevelopmentRegion==='en');
 const locales=fs.readdirSync(resources).filter(name=>name.endsWith('.lproj'));need(locales.length<=128&&locales.every(name=>/^[A-Za-z0-9_-]+\.lproj$/.test(name)));
 if(!locales.includes('en.lproj'))locales.push('en.lproj');
 // Admit all destinations before changing any locale. Preserve every unrelated
 // localized usage-description key rather than replacing an existing table.
 const tables=locales.sort().map(name=>{const dir=path.join(resources,name);if(exists(dir))directory(dir);const file=path.join(dir,'InfoPlist.strings'),value=exists(file)?dictionary(file):{};need(Object.keys(value).length<=1024&&Object.entries(value).every(([key,text])=>typeof text==='string'&&key.length<=1024&&text.length<=65536));return{dir,file,value};});
 for(const{dir,file,value}of tables){if(!exists(dir))fs.mkdirSync(dir,{mode:0o755});value.CFBundleName=expected.display;value.CFBundleDisplayName=expected.display;const body=Object.keys(value).sort().map(key=>'<key>'+escape(key)+'</key><string>'+escape(value[key])+'</string>').join('\n');const bytes='<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n'+body+'\n</dict></plist>\n';need(Buffer.byteLength(bytes)<=1048576);const temporary=file+'.aglit-name-'+process.pid;let created=false;try{fs.writeFileSync(temporary,bytes,{flag:'wx',mode:0o644});created=true;fs.renameSync(temporary,file);created=false;}finally{if(created)fs.unlinkSync(temporary);}}
 return{locales:tables.length};
}
module.exports={localizeMacAppDisplayName,assertMacAppHelperLookup};
