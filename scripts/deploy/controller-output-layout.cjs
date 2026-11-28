'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');

const layoutMarker='scripts/deploy/controller-output-layout.cjs';
const namePattern=/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

function controllerOutputRoot(root,source){
 if(typeof root!=='string'||!path.isAbsolute(root)||path.resolve(root)!==root||!/^[a-f0-9]{40}$/.test(source))throw Error('Exact controller output source required');
 const env={...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1'};
 for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE'])delete env[key];
 const entry=execFileSync('git',['-C',root,'ls-tree',source,'--',layoutMarker],{encoding:'utf8',timeout:10000,maxBuffer:4096,windowsHide:true,env,stdio:['ignore','pipe','ignore']}).trim();
 if(!entry)return path.join(root,'packages/host-app/.build');
 if(!/^100644 blob [a-f0-9]{40}\t/.test(entry)||entry.split('\t')[1]!==layoutMarker)throw Error('Original controller output layout marker required');
 return path.join(root,'packages/desktop-app/.build');
}

function controllerOutput(root,source,suffix){
 if(typeof suffix!=='string'||!namePattern.test(suffix))throw Error('Exact controller output suffix required');
 return path.join(controllerOutputRoot(root,source),'customer-controller-'+suffix);
}

function hostOutputPaths(root,source,jobId){
 return [controllerOutput(root,source,jobId),path.join(root,'release','customer-'+jobId)];
}

module.exports={controllerOutputRoot,controllerOutput,hostOutputPaths};
