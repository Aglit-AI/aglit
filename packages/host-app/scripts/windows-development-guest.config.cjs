'use strict';
// Local development uses the same public-only projection as release packaging.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const repo=path.resolve(__dirname,'../../..'),desktop=path.join(repo,'packages/desktop-app');
if(process.platform!=='win32'||process.arch!=='x64'||process.env.AGLIT_LOCAL_WINDOWS_GUEST_BUILD!=='1'||process.env.NODE_ENV==='production')throw Error('Explicit local Windows guest development required');
const git=args=>cp.execFileSync('git',['--no-replace-objects','-C',repo,...args],{windowsHide:true,timeout:15000,maxBuffer:1048576});
const source=git(['rev-parse','HEAD']).toString().trim();
const registryRelative='packages/pipeline-app/data/managed-device-registry.json';
const registry=git(['show',source+':'+registryRelative]);
const {derivePublicFleetExclusions}=require('../../../scripts/deploy/customer-guest-public-fleet.cjs');
const bytes=derivePublicFleetExclusions(registry);
const output=process.env.AGLIT_WINDOWS_DEV_GUEST_OUTPUT;
if(typeof output!=='string'||path.dirname(output)!==path.join(desktop,'.cache')||!/^guest-native-custody-[0-9]{13}$/.test(path.basename(output))||fs.existsSync(output))throw Error('New isolated development guest output required');
const stage=fs.mkdtempSync(path.join(repo,'packages/host-app/.dev/windows-public-inventory-'));
const file=path.join(stage,'customer-fleet-public-keys.json');fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});
const verify=()=>{if(git(['rev-parse','HEAD']).toString().trim()!==source||git(['status','--porcelain','--untracked-files=no']).toString().trim()||!git(['show',source+':'+registryRelative]).equals(registry)||!fs.readFileSync(file).equals(bytes))throw Error('Frozen local public inventory changed');};
verify();
const config=require('../../desktop-app/electron-builder.config.cjs');
const hook=value=>{const loaded=typeof value==='string'?require(path.resolve(desktop,value)):value;const fn=loaded?.default??loaded;if(typeof fn!=='function')throw Error('Canonical Desktop packaging hook required');return fn;};
const before=hook(config.beforePack),after=hook(config.afterPack);
if((config.extraResources||[]).some(row=>row?.to==='customer-fleet-public-keys.json'))throw Error('One development public inventory required');
module.exports={...config,directories:{...config.directories,output},
 extraResources:[...(config.extraResources||[]),{from:file,to:'customer-fleet-public-keys.json'}],
 beforePack:async context=>{verify();if(context.electronPlatformName!=='win32'||context.arch!==1)throw Error('Windows x64 development guest required');await before?.(context);verify();},
 afterPack:async context=>{await after?.(context);verify();if(!fs.readFileSync(path.join(context.appOutDir,'resources/customer-fleet-public-keys.json')).equals(bytes))throw Error('Development guest public inventory omitted');},
};
