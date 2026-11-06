const fs=require('node:fs'),path=require('node:path');
function fail(){throw Error('private_file_required');}
function readPrivate(file,max=131072){
 if(!path.isAbsolute(file)||fs.realpathSync(path.dirname(file))!==path.dirname(file))fail();
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o077)||s.nlink!==1||s.size>max)fail();return fs.readFileSync(fd,'utf8');}finally{fs.closeSync(fd);}
}
function privateDirectory(directory){
 if(!path.isAbsolute(directory))fail();
 fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const s=fs.lstatSync(directory);
 if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(directory)!==directory||s.uid!==process.getuid()||(s.mode&0o077))fail();
}
function createPrivate(file,value){
 const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
 try{fs.writeFileSync(fd,value);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
module.exports={readPrivate,privateDirectory,createPrivate};
