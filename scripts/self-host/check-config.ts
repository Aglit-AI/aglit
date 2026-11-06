#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {parse} from 'dotenv';
import {validateDeploymentEnvironment, deploymentPolicy} from '../../packages/public-api/src/auth/deployment';
const {values}=parseArgs({options:{config:{type:'string'},'env-file':{type:'string'}}});
if(!values.config)throw Error('Use --config <installation.json> [--env-file <private env>]');
let config;
try{config=JSON.parse(fs.readFileSync(path.resolve(values.config),'utf8'));}
catch{throw Error('Installation configuration must contain valid JSON');}
let secrets:Record<string,string>={};
if(values['env-file']){
 const file=path.resolve(values['env-file']);const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||process.platform!=='win32'&&(stat.uid!==process.getuid()||(stat.mode&0o077)))throw Error('Private env file required');
 secrets=parse(fs.readFileSync(file));
}
const env={...config.environment,AGLIT_APP_ORIGIN:config.publicOrigin,...secrets};
const policy=deploymentPolicy(env),missing=validateDeploymentEnvironment(env);
console.log(JSON.stringify({mode:policy.mode,billing:policy.billing,providers:[...policy.builtinIds,...policy.oidc.map(value=>value.id)],missing},null,2));
if(missing.length)process.exitCode=1;
