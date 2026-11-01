'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
// Select the installed device compiler for this command and its children only.
// Never change xcode-select or install/download Apple platform components.
function selectXcode(environment=process.env){
 if(process.platform!=='darwin')throw Error('iOS builds require a Mac Xcode installation');
 const version=env=>execFileSync('/usr/bin/xcodebuild',['-version'],{env,encoding:'utf8',timeout:15000,maxBuffer:65536,stdio:['ignore','pipe','pipe']});
 if(environment.DEVELOPER_DIR){version(environment);return environment.DEVELOPER_DIR;}
 try{version(environment);return null;}catch{/* Command Line Tools can be selected while Xcode is installed. */}
 for(const developer of [path.join(os.homedir(),'Applications/Xcode.app/Contents/Developer'),'/Applications/Xcode.app/Contents/Developer']){
  if(!fs.existsSync(path.join(developer,'usr/bin/xcodebuild')))continue;
  version({...environment,DEVELOPER_DIR:developer});
  environment.DEVELOPER_DIR=developer;return developer;
 }
 throw Error('Xcode is unavailable; install Xcode or set DEVELOPER_DIR to its existing Contents/Developer directory');
}
module.exports={selectXcode};
