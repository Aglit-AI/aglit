'use strict';
// Kept self-contained so the original verified Host transport can run the same
// inventory in either guest before executing any downloaded/bootstrap script.
function inspectCustomerCliBootstrapTree(root, onFile) {
  const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
  const records=[];let total=0;
  function walk(directory,relative) {
    const before=fs.lstatSync(directory);
    if(!before.isDirectory()||before.isSymbolicLink()||fs.realpathSync(directory)!==directory)throw Error('Canonical bootstrap directory required');
    for(const name of fs.readdirSync(directory).sort()) {
      const file=path.join(directory,name),entry=relative+'/'+name,stat=fs.lstatSync(file);
      if(stat.isDirectory()&&!stat.isSymbolicLink())walk(file,entry);
      else {
        if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||records.length>=15000||(total+=stat.size)>128*1024**2)throw Error('Bounded bootstrap files required');
        const bytes=fs.readFileSync(file),after=fs.lstatSync(file);
        if(bytes.length!==stat.size||['dev','ino','size','mtimeMs','ctimeMs'].some(key=>stat[key]!==after[key]))throw Error('Bootstrap file changed');
        records.push({path:entry,bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')});
        onFile?.(entry, bytes);
      }
    }
  }
  walk(path.join(root,'mini-computer-cli'),'mini-computer-cli');
  walk(path.join(root,'node_modules/npm'),'node_modules/npm');
  const rootNames=fs.readdirSync(root),moduleNames=fs.readdirSync(path.join(root,'node_modules'));
  if(rootNames.some(name=>!['mini-computer-cli','node_modules','node','node.exe','bootstrap.json','run-cli.cmd'].includes(name))||moduleNames.length!==1||moduleNames[0]!=='npm')throw Error('Unknown bootstrap payload preserved');
  records.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  return {treeSha256:crypto.createHash('sha256').update(JSON.stringify(records)).digest('hex'),fileCount:records.length,expandedBytes:total};
}
module.exports={inspectCustomerCliBootstrapTree};
