'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {buildRoot}=require('../../../scripts/deploy/pipeline-storage-paths.cjs');
const surfaces={website:'dist',app:'dist-app'};
function directory(parts,create){
 const home=path.resolve(os.homedir());
 if(fs.realpathSync(home)!==home)throw Error('Canonical Web output home required');
 const expected=path.join(buildRoot(home),'web-app',...parts);
 let current=home;
 for(const part of path.relative(home,expected).split(path.sep)){
  current=path.join(current,part);
  if(!fs.existsSync(current)){
   // lstat also rejects dangling links before creating or traversing a path.
   try{fs.lstatSync(current);throw Error('Canonical Web output directory required');}catch(error){if(error.code!=='ENOENT')throw error;}
   if(!create)throw Error('Web output has not been built');
   fs.mkdirSync(current,{mode:0o700});
  }
  const stat=fs.lstatSync(current);
  if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(current)!==current||
     typeof process.getuid==='function'&&stat.uid!==process.getuid())throw Error('Canonical owned Web output directory required');
 }
 return expected;
}
function surface(value){if(!Object.hasOwn(surfaces,value))throw Error('Exact Web surface required');return surfaces[value];}
function outputDirectory(value,create=false){
 const slot=process.env.AGLIT_WEB_OUTPUT_SLOT || 'current';
 if(!['current','environment-mirror'].includes(slot))throw Error('Closed Web output slot required');
 return directory([slot,surface(value)],create);
}
function viteCacheDirectory(value){surface(value);return directory(['cache','vite',value],true);}
module.exports={outputDirectory,viteCacheDirectory};
