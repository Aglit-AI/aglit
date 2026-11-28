'use strict';
// Reuse the thin Host compiler, native inputs, ASAR/resource admission and
// copied-byte checks. The Store owns the final package signature and updates.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {options}=require('../host-app/scripts/windows-store-options.cjs');
const mode=process.env.AGLIT_CUSTOMER_WINDOWS_STORE_MODE??'store';
if(!['store','local-test'].includes(mode))throw Error('Explicit Windows Store package mode required');
process.env.AGLIT_CUSTOMER_WINDOWS_STORE_MODE=mode;
const identityPath=path.join(__dirname,'../host-app/windows-store-identity.json'),identityBytes=fs.readFileSync(identityPath);
const root=path.resolve(__dirname,'../..'),source=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',windowsHide:true}).trim();
if(!identityBytes.equals(execFileSync('git',['show',source+':packages/host-app/windows-store-identity.json'],{cwd:root,windowsHide:true})))throw Error('Frozen Microsoft Store package identity required');
const appx=options(JSON.parse(identityBytes),mode);
const resources=process.env.AGLIT_CUSTOMER_WINDOWS_STORE_RESOURCES;
if(typeof resources!=='string'||path.resolve(resources)!==resources||!/^release\/windows-store-[a-f0-9-]{36}\/resources$/.test(path.relative(root,resources).split(path.sep).join('/')))throw Error('New task-owned Store build resources required');
const base=require('../host-app/electron-builder.windows-controller.config.cjs');
if(base.forceCodeSigning)throw Error('Store uploads use Microsoft package signing; no certificate-store substitution');
module.exports={...base,directories:{...base.directories,buildResources:resources},forceCodeSigning:false,win:{...base.win,target:[{target:'appx',arch:['x64']}],artifactName:appx.artifactName},nsis:undefined,appx};
