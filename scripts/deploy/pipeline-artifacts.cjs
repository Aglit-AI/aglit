'use strict';
// Candidate payloads are frozen once; adapter deployments never rebuild them.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
function digestPathInput(root) {
  const hash = crypto.createHash('sha256');
  const base = path.resolve(root);
  function visit(target, relative) {
    const stat = fs.lstatSync(target);
    hash.update(JSON.stringify([relative, stat.mode & 0o777]));
    if (stat.isSymbolicLink()) {
      const link = fs.readlinkSync(target);
      const resolved = path.resolve(path.dirname(target), link);
      if (path.isAbsolute(link) || resolved !== base && !resolved.startsWith(base + path.sep)) throw Error('Artifact symlink escapes sealed payload');
      hash.update('link:' + link);
    } else if (stat.isDirectory()) {
      hash.update('directory');
      for (const name of fs.readdirSync(target).sort()) visit(path.join(target,name), relative + '/' + name);
    } else if (stat.isFile()) { hash.update('file'); hash.update(fs.readFileSync(target)); }
    else throw Error('Unsupported artifact entry');
  }
  visit(base,''); return hash.digest('hex');
}
function originalNormalInput(root) {
  if(process.platform!=='darwin'||typeof root!=='string'||!path.isAbsolute(root))return false;
  let current=root;for(let i=0;i<12;i++){if(fs.existsSync(path.join(current,'allocation-owner.json')))return true;if(current===path.dirname(current))break;current=path.dirname(current);}return false;
}
function digestPath(root) {
  if(originalNormalInput(root))return require('./package-output-use.cjs').withReadSync(root,'pipeline-controller-app-input',()=>digestPathInput(root));
  return digestPathInput(root);
}
function writeCandidate(directory, sha, payloads) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Candidate requires exact source SHA');
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const receiptPath=path.join(directory,'receipt.json');
  if(fs.existsSync(receiptPath))throw Error('Candidate already sealed; never overwrite it');
  const sealed={};
  for(const [platform,payload] of Object.entries(payloads)) {
    const freeze = () => {
    const target=path.join(directory,platform,path.basename(payload.sourceApp));fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});
    if(process.platform==='darwin'&&platform==='mac'){
      execFileSync('/usr/bin/python3',[path.join(__dirname,'clone-controller-app.py'),payload.sourceApp,target],
        {timeout:150000,maxBuffer:32768,stdio:['ignore','pipe','pipe']});
    }else{
      fs.cpSync(payload.sourceApp,target,{recursive:true,dereference:false,verbatimSymlinks:true,errorOnExist:true,force:false});
    }
    sealed[platform]={...payload,sourceApp:target,digest:digestPath(target)};
    };
    if(originalNormalInput(payload.sourceApp))require('./package-output-use.cjs').withReadSync(payload.sourceApp,'pipeline-controller-app-input',freeze);else freeze();
  }
  fs.writeFileSync(receiptPath,JSON.stringify({version:1,sha,payloads:sealed},null,2),{flag:'wx',mode:0o600});
}
function readCandidate(directory, sha, platforms) {
  const receipt=JSON.parse(fs.readFileSync(path.join(directory,'receipt.json'),'utf8'));
  if(receipt.version!==1||receipt.sha!==sha)throw Error('Candidate source mismatch');
  const result={};
  for(const platform of platforms) {
    const payload=receipt.payloads[platform];
    if(!payload||!['fast-patch','full'].includes(payload.mode)||
       !path.resolve(payload.sourceApp).startsWith(path.resolve(directory)+path.sep)||
       !Array.isArray(payload.extraArgs)||payload.extraArgs.some(arg=>!['--no-sign','--unpacked-runtime-only'].includes(arg))||
       (payload.extraArgs.includes('--unpacked-runtime-only')&&payload.mode!=='fast-patch')||
       digestPath(payload.sourceApp)!==payload.digest)throw Error('Candidate artifact mismatch: '+platform);
    result[platform]={sourceApp:payload.sourceApp,mode:payload.mode,extraArgs:payload.extraArgs};
  }
  return result;
}
module.exports={digestPath,writeCandidate,readCandidate};
