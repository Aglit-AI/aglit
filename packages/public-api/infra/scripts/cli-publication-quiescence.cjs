'use strict';
// Current native process evidence only; never a synthetic historical job receipt.
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const need=value=>{if(!value)throw Error('CLI publication is not quiescent');};
function command(executable,args,cwd){
  const r=spawnSync(executable,args,{cwd,encoding:'utf8',timeout:10000,maxBuffer:4*1024*1024,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'}});
  need(!r.error&&r.signal===null);return r;
}
function assertCliPublicationQuiescent(root){
  need(process.platform==='darwin'&&path.isAbsolute(root)&&process.cwd()===root);
  const ps=command('/bin/ps',['-ww','-axo','pid=,command='],root);need(ps.status===0&&!ps.stderr);
  for(const line of ps.stdout.trim().split('\n')){
    const m=line.match(/^\s*(\d+)\s+(.*)$/);need(m);
    if(Number(m[1])!==process.pid&&Number(m[1])!==ps.pid&&m[2].includes(root))need(false);
  }
  const list=command('/usr/sbin/lsof',['-nP','-a','-u',String(process.getuid()),'-d','cwd','-Fpn'],root);
  need(list.status===0&&!list.stderr);let pid,record='pid',own=false;const seen=new Set();
  for(const line of list.stdout.trim().split('\n')){
    if(/^p\d+$/.test(line)){need(record==='pid');pid=Number(line.slice(1));need(pid>0&&!seen.has(pid));seen.add(pid);record='cwd';}
    else if(line==='fcwd'){need(record==='cwd');record='path';}
    else if(line.startsWith('n')){need(record==='path');const directory=line.slice(1);need(path.isAbsolute(directory));const scoped=directory===root||directory.startsWith(root+path.sep);if(pid===process.pid&&scoped)own=true;if(pid!==process.pid&&pid!==list.pid&&scoped)need(false);record='pid';}
    else need(false);
  }
  need(own&&record==='pid');
  const birth=command('/bin/ps',['-p',String(process.pid),'-o','lstart='],root);
  need(birth.status===0&&!birth.stderr&&birth.stdout.trim());return {observerPid:process.pid,observerBirth:birth.stdout.trim()};
}
module.exports={assertCliPublicationQuiescent};
