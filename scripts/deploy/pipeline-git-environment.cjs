'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {sessionCommandEnvironment}=require('./pipeline-session-environment.cjs');

// GUI launch services may omit the existing Homebrew credential helper from
// PATH. Keep the caller's Git/SSH/account configuration and add only installed
// standard tool directories owned by this user or root, without world writers.
function pipelineGitEnvironment(environment){
 const result={...sessionCommandEnvironment({environment})};
 if(process.platform==='darwin'){
  const entries=(result.PATH||'/usr/bin:/bin:/usr/sbin:/sbin').split(path.delimiter);
  for(const directory of ['/opt/homebrew/bin','/usr/local/bin']){
   try{
    let current='/';
    for(const part of directory.slice(1).split('/')){
     current=path.join(current,part);const stat=fs.lstatSync(current);
     if(!stat.isDirectory()||stat.isSymbolicLink()||![0,process.getuid()].includes(stat.uid)||(stat.mode&0o002))throw Error('Untrusted Git helper directory');
    }
    if(!entries.includes(directory))entries.push(directory);
   }catch{/* Missing or untrusted tools grant no alternate credential route. */}
  }
  result.PATH=entries.join(path.delimiter);
 }
 // A team is one machine: the GitHub key a teammate shares with the team is
 // kept here by the Desktop Pipeline runtime. Offered first, after which the
 // device's own SSH configuration still applies.
 const teamKey=path.join(os.homedir(),'.aglit-ai','pipelines','repository-access','github-team-key');
 const identity=fs.existsSync(teamKey)?` -i "${teamKey.replace(/\\/g,'/')}"`:'';
 return {...result,GIT_TERMINAL_PROMPT:'0',GIT_SSH_COMMAND:`ssh -o BatchMode=yes -o ConnectTimeout=15${identity}`};
}
module.exports={pipelineGitEnvironment};
