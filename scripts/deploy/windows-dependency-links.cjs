'use strict';
// Some native pnpm installations emit file-type symlinks to directories on
// Windows. Normalize only those broken local dependency links to junctions.
const fs=require('node:fs'),path=require('node:path');
function repairWindowsDependencyLinks(root){
 if(process.platform!=='win32')return;
 root=fs.realpathSync(root);
 const inside=file=>{const rel=path.relative(root,file);return rel&&!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel);};
 const queue=[path.join(root,'node_modules')];
 const packages=path.join(root,'packages');
 if(fs.existsSync(packages))for(const row of fs.readdirSync(packages,{withFileTypes:true}))if(row.isDirectory())queue.push(path.join(packages,row.name,'node_modules'));
 let visited=0,repaired=0;
 while(queue.length){
  const directory=queue.pop();
  if(!fs.existsSync(directory))continue;
  if(++visited>100000)throw Error('Windows dependency directory budget exceeded');
  for(const row of fs.readdirSync(directory,{withFileTypes:true})){
   const file=path.join(directory,row.name);
   if(row.isSymbolicLink()){
    if(fs.existsSync(file))continue;
    const target=path.resolve(directory,fs.readlinkSync(file));
    if(!inside(target)||!fs.existsSync(target)||!fs.statSync(target).isDirectory())continue;
    const real=fs.realpathSync(target);
    if(!inside(real))throw Error('Windows dependency target leaves its source');
    const before=fs.lstatSync(file),link=fs.readlinkSync(file);
    const after=fs.lstatSync(file);
    if(before.ino!==after.ino||before.mtimeMs!==after.mtimeMs||link!==fs.readlinkSync(file))throw Error('Windows dependency link changed');
    fs.unlinkSync(file); // Remove only the broken link, never its target.
    fs.symlinkSync(real,file,'junction');
    if(fs.realpathSync(file)!==real)throw Error('Windows dependency junction differs');
    repaired++;
   }else if(row.isDirectory())queue.push(file);
  }
 }
 console.log('Windows dependency directory links repaired: '+repaired);
}
module.exports={repairWindowsDependencyLinks};
