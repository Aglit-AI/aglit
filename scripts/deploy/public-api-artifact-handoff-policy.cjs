"use strict";
// Trust pins belong to explicitly configured original builders, never a source roster.
const path=require('node:path'),os=require('node:os');
const {readOperatorFile}=require('./pipeline-operator-config.cjs');
const file=process.env.AGLIT_PUBLIC_API_BUILDERS_CONFIG||path.join(os.homedir(),'.aglit-ai/deployment/public-api/builders.json');
if(!path.isAbsolute(file))throw Error('Absolute builder setup file required');
const saved=JSON.parse(readOperatorFile(file,{bound:true,optional:false}));
const selector=/^[a-z0-9][a-z0-9-]{0,63}$/;
const fail=()=>{throw Error('Configure the original authenticated artifact builder before handoff');};
if(saved?.version!==1||!selector.test(saved.defaultBuilder)||!saved.builders||typeof saved.builders!=='object'||Array.isArray(saved.builders)||!Object.hasOwn(saved.builders,saved.defaultBuilder))fail();
for(const [name,policy] of Object.entries(saved.builders)){
 if(!selector.test(name)||!policy||typeof policy!=='object'||Array.isArray(policy)||Object.keys(policy).sort().join(',')!==['host','user','uid','hardwareUuid','sshHostKeySha256','sourceRoot','configurationRoot','capsuleRoot','node'].sort().join(',')||
   typeof policy.host!=='string'||!/^[a-z0-9][a-z0-9.-]*$/.test(policy.host)||typeof policy.user!=='string'||!/^[a-z_][a-z0-9_-]*$/.test(policy.user)||!Number.isSafeInteger(policy.uid)||policy.uid<0||
   typeof policy.hardwareUuid!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(policy.hardwareUuid)||!/^SHA256:[A-Za-z0-9+/]{43}$/.test(policy.sshHostKeySha256)||
   !['sourceRoot','configurationRoot','capsuleRoot','node'].every(k=>typeof policy[k]==='string'&&path.isAbsolute(policy[k])&&!policy[k].includes('\0')))fail();
 Object.freeze(policy);
}
module.exports=Object.freeze({...saved.builders[saved.defaultBuilder],defaultBuilder:saved.defaultBuilder,builders:Object.freeze(saved.builders)});
