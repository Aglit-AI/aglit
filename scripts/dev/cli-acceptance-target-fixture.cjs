'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
function create(directory) {
 fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const file=path.join(directory,'README.md');fs.writeFileSync(file,'CLI acceptance source fixture\n');
 const git=args=>execFileSync('git',['-c','core.hooksPath=/dev/null','-c','commit.gpgsign=false','-c','user.name=Acceptance Fixture','-c','user.email=fixture@example.invalid','-C',directory,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git(['init','-q']);git(['add','README.md']);git(['commit','-qm','Fixture source']);
 return {sourceRoot:directory,sourceCommit:git(['rev-parse','HEAD']),file};
}
module.exports={create};
