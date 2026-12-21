'use strict';
// Resolves this fleet's private Tailscale MagicDNS suffix (for example
// `tailXXXX.ts.net`) at run time, so no tracked file names the tailnet.
// Order: env AGLIT_TAILNET_SUFFIX, then `tailscale status --json`
// (.MagicDNSSuffix), else a clear error. Usable from .cjs and .mjs
// (`import tailnet from './lib/tailnet.cjs'`).
// CLI: `node scripts/lib/tailnet.cjs` prints the suffix;
//      `node scripts/lib/tailnet.cjs mike` prints `mike.<suffix>`.
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');

const SUFFIX=/^[a-z0-9-]+\.ts\.net$/;
const LABEL=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
// Generic shape of any tailnet host, for validators that cannot resolve.
const GENERIC_HOST=/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/;
let cached;

function normalize(value,source){
 const suffix=String(value??'').trim().toLowerCase().replace(/^\.+|\.+$/g,'');
 if(!SUFFIX.test(suffix))throw Error(`Tailnet suffix from ${source} is not a <name>.ts.net MagicDNS suffix: ${JSON.stringify(String(value??''))}`);
 return suffix;
}

function tailscaleCandidates(){
 const list=[];
 if(process.env.TAILSCALE_CLI)list.push(process.env.TAILSCALE_CLI);
 if(process.platform==='win32')list.push('C:\\Program Files\\Tailscale\\tailscale.exe','tailscale.exe');
 else list.push('/Applications/Tailscale.app/Contents/MacOS/Tailscale','/opt/homebrew/bin/tailscale','/usr/local/bin/tailscale','/usr/bin/tailscale','tailscale');
 return list.filter((p,i)=>list.indexOf(p)===i&&(!p.includes('/')&&!p.includes('\\')||fs.existsSync(p)));
}

function tailnetSuffix(){
 if(cached)return cached;
 if(process.env.AGLIT_TAILNET_SUFFIX)return cached=normalize(process.env.AGLIT_TAILNET_SUFFIX,'AGLIT_TAILNET_SUFFIX');
 const errors=[];
 for(const cli of tailscaleCandidates()){
  try{
   const out=execFileSync(cli,['status','--json'],{encoding:'utf8',timeout:10000,maxBuffer:64*1024*1024,stdio:['ignore','pipe','pipe'],windowsHide:true});
   const status=JSON.parse(out);
   const value=status.MagicDNSSuffix||status.CurrentTailnet?.MagicDNSSuffix;
   if(value)return cached=normalize(value,`${cli} status --json`);
   errors.push(`${cli}: no MagicDNSSuffix (BackendState ${status.BackendState||'unknown'})`);
  }catch(error){errors.push(`${cli}: ${String(error?.message||error).split('\n')[0]}`);}
 }
 throw Error('Tailnet suffix unavailable: set AGLIT_TAILNET_SUFFIX (for example <tailnet>.ts.net) or make `tailscale status --json` work on this device'+(errors.length?` (${errors.join('; ')})`:' (no Tailscale CLI found)'));
}

function tailnetHost(name){
 const label=String(name??'').trim().toLowerCase();
 if(!LABEL.test(label))throw Error(`Invalid tailnet device name: ${JSON.stringify(String(name??''))}`);
 return `${label}.${tailnetSuffix()}`;
}

const escapeRegExp=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
// /^[a-z0-9-]+\.<suffix>$/ for the resolved tailnet.
function tailnetHostPattern(){return new RegExp(`^[a-z0-9-]+\\.${escapeRegExp(tailnetSuffix())}$`);}
function isTailnetHost(host){return typeof host==='string'&&tailnetHostPattern().test(host);}

module.exports={tailnetSuffix,tailnetHost,tailnetHostPattern,isTailnetHost,GENERIC_TAILNET_HOST:GENERIC_HOST};

if(require.main===module){
 try{process.stdout.write((process.argv[2]?tailnetHost(process.argv[2]):tailnetSuffix())+'\n');}
 catch(error){process.stderr.write(error.message+'\n');process.exit(1);}
}
