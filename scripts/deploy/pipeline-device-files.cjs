'use strict';
const fs=require('node:fs'),path=require('node:path');
function privateDirectory(directory,create=false){if(!path.isAbsolute(directory))throw Error('Absolute device service directory required');if(create)try{fs.mkdirSync(directory,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
 const s=fs.lstatSync(directory);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)||fs.realpathSync(directory)!==directory)throw Error('Private original device service directory required');return directory;
}
function regular(file,maximum=65536,privateFile=true){if(!path.isAbsolute(file)||fs.realpathSync(file)!==file)throw Error('Canonical original device file required');const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const before=fs.fstatSync(fd);if(!before.isFile()||before.nlink!==1||before.uid!==process.getuid()||before.size>maximum||privateFile&&(before.mode&0o077))throw Error('Original device file custody unavailable');const bytes=fs.readFileSync(fd),after=fs.lstatSync(file);if(bytes.length!==before.size||['dev','ino','uid','mode','size','mtimeMs','ctimeMs','nlink'].some(k=>before[k]!==after[k]))throw Error('Original device file changed');return bytes;}finally{fs.closeSync(fd);}
}
function atomicBytes(file,bytes){const temporary=file+'.'+require('node:crypto').randomUUID()+'.tmp',fd=fs.openSync(temporary,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temporary,file);const parent=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}}
function atomic(file,value){atomicBytes(file,Buffer.from(JSON.stringify(value)+'\n'));}
function endpoint(config){const directory=privateDirectory(path.join(config.stateDirectory,'device-service'));
 const value=JSON.parse(regular(path.join(directory,'endpoint.json')));if(Object.keys(value).sort().join(',')!=='deviceId,epoch,pid,socketPath,source,version'||value.version!==1||value.deviceId!=='6274c588cc041450'||!Number.isSafeInteger(value.pid)||value.pid<2||!/^[a-f0-9]{40}$/.test(value.source)||value.epoch!==null&&!/^[a-f0-9-]{36}$/.test(value.epoch)||path.dirname(value.socketPath)!==directory||!/^service-[0-9]+-[a-f0-9]{16}\.sock$/.test(path.basename(value.socketPath)))throw Error('Original device service endpoint unavailable');
 const st=fs.lstatSync(value.socketPath);if(!st.isSocket()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o777)!==0o600)throw Error('Original device service socket custody unavailable');return value;
}
module.exports={privateDirectory,regular,atomic,atomicBytes,endpoint};
