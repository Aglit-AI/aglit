#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const {parseArgs}=require('node:util');
const {filesForDist,auditTar}=require('./audit-package.cjs');
function main(){
 const {values}=parseArgs({options:{outdir:{type:'string'},dist:{type:'string'}}});
 if(!values.outdir)throw Error('Use --outdir ABSOLUTE_ARTIFACT_DIRECTORY');
 const pkg=path.resolve(__dirname,'..'),out=path.resolve(values.outdir);
 const distribution=values.dist?path.resolve(values.dist):path.join(pkg,'dist');
 const allowedFiles=filesForDist(distribution);
 const checkout=path.resolve(pkg,'../..');
 if(out===checkout||out.startsWith(checkout+path.sep))throw Error('Keep artifacts outside the package');
 fs.mkdirSync(out,{recursive:true,mode:0o700});
 const directory=fs.lstatSync(out);if(!directory.isDirectory()||directory.isSymbolicLink()||fs.realpathSync(out)!==out||directory.uid!==process.getuid()||(directory.mode&0o077))throw Error('Private canonical artifact directory required');
 const manifest=JSON.parse(fs.readFileSync(path.join(pkg,'package.json'),'utf8'));
 if(manifest.name!=='@aglit-ai/server'||! /^[0-9]+[.][0-9]+[.][0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version))throw Error('Unexpected server package identity');
 const expected='aglit-ai-server-'+manifest.version+'.tgz';
 if(fs.existsSync(path.join(out,expected)))throw Error('Archive already exists; preserve it or explicitly retire the owned artifact first');
 const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-server-pack-'));fs.chmodSync(temporary,0o700);
 try{
  const stage=path.join(temporary,'package');fs.mkdirSync(stage,{mode:0o700});
  for(const relative of allowedFiles){
   const input=relative.startsWith('dist/')?path.join(distribution,relative.slice(5)):path.join(pkg,relative),stat=fs.lstatSync(input);
   if(!stat.isFile()||stat.isSymbolicLink()||fs.realpathSync(input)!==input)throw Error('Canonical regular package inputs required');
   const target=path.join(stage,relative);fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});fs.copyFileSync(input,target);fs.chmodSync(target,relative==='dist/cli.cjs'?0o755:0o644);
  }
  const home=path.join(temporary,'home');fs.mkdirSync(home,{mode:0o700});
  const userConfig=path.join(temporary,'user.npmrc'),globalConfig=path.join(temporary,'global.npmrc');fs.writeFileSync(userConfig,'');fs.writeFileSync(globalConfig,'');
  const nodeBin=path.dirname(process.execPath),candidates=[path.join(nodeBin,'npm'),...(path.isAbsolute(process.argv0)?[path.join(path.dirname(process.argv0),'npm')]:[])];
  const npm=candidates.find(file=>fs.existsSync(file))||'npm';
  const env={PATH:[nodeBin,...(path.isAbsolute(npm)?[path.dirname(npm)]:[]),process.env.PATH||'/usr/bin:/bin'].join(path.delimiter),HOME:home,NO_COLOR:'1',NPM_CONFIG_USERCONFIG:userConfig,NPM_CONFIG_GLOBALCONFIG:globalConfig,NPM_CONFIG_CACHE:path.join(temporary,'cache'),NPM_CONFIG_REGISTRY:'https://registry.npmjs.org'};
  // Offline, script-free packing of an explicit staging allowlist. No project,
  // user or global registry credentials are loaded from the operator's checkout.
  const packed=spawnSync(npm,['pack','--offline','--ignore-scripts','--json','--pack-destination',temporary],{cwd:stage,env,encoding:'utf8',maxBuffer:1024*1024});
  if(packed.status!==0)throw Error('Isolated npm pack failed ('+(packed.error?.code||packed.status)+')');
  const report=JSON.parse(packed.stdout);
  if(report.length!==1||report[0].filename!==expected)throw Error('Unexpected npm archive');
  const file=path.join(temporary,expected);auditTar(file);
  fs.copyFileSync(file,path.join(out,expected),fs.constants.COPYFILE_EXCL);
  console.log('Prepared audited server archive: '+path.join(out,expected));
 }finally{fs.rmSync(temporary,{recursive:true,force:true});}
}
try{main();}catch(error){console.error(error.message);process.exitCode=1;}
