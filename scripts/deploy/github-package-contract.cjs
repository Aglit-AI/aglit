'use strict';
// Pure release data contract: safe to bundle in the public worker. No OS, I/O or credentials.
const receiptSchema=require('./github-package-release.schema.json');
const environmentSchema=require('./desktop-release-environment.schema.json');
const macSchema=require('./customer-installer-manifest.schema.json');
const windowsSchema=require('./customer-installer-windows-manifest.schema.json');
function fields(value,rule){
 if(rule.oneOf)return rule.oneOf.filter(alternative=>fields(value,alternative)).length===1;
 if(Array.isArray(rule.type))return rule.type.some(type=>fields(value,{...rule,type}));
 if(rule.$ref==='desktop-release-environment.schema.json')return fields(value,environmentSchema);
 if(rule.$ref){if(rule.$ref!=='customer-installer-windows-manifest.schema.json#/properties/publisher')return false;return fields(value,windowsSchema.properties.publisher);}
 if(Object.hasOwn(rule,'const')&&value!==rule.const)return false;
 if(rule.enum&&!rule.enum.includes(value))return false;
 switch(rule.type){
  case 'null':return value===null;
  case 'boolean':return typeof value==='boolean';
  case 'integer':return Number.isSafeInteger(value)&&(rule.minimum===undefined||value>=rule.minimum)&&(rule.maximum===undefined||value<=rule.maximum);
  case 'string':return typeof value==='string'&&(rule.minLength===undefined||value.length>=rule.minLength)&&(rule.maxLength===undefined||value.length<=rule.maxLength)&&(!rule.pattern||new RegExp(rule.pattern).test(value));
  case 'array':return Array.isArray(value)&&value.length>=rule.minItems&&value.length<=rule.maxItems&&value.every(item=>fields(item,rule.items));
  case 'object':return value!==null&&typeof value==='object'&&!Array.isArray(value)&&rule.required.every(key=>Object.hasOwn(value,key))&&Object.keys(value).every(key=>Object.hasOwn(rule.properties,key)&&fields(value[key],rule.properties[key]));
  default:return Object.hasOwn(rule,'const')||Boolean(rule.enum);
 }
}
function parsePublicationFailure(stderr){
 if(typeof stderr!=='string'||stderr.length>131072||new TextEncoder().encode(stderr).length>131072)return null;
 const lines=stderr.split(/\r?\n/).filter(line=>line.startsWith('Package release failure: '));
 if(lines.length!==1||new TextEncoder().encode(lines[0]).length>2048)return null;
 const raw=lines[0].slice('Package release failure: '.length);
 try{const value=JSON.parse(raw);return JSON.stringify(value)===raw&&fields(value,receiptSchema.$defs.failure)?Object.freeze(value):null;}catch{return null;}
}
function publicReleaseUrl(packageName,value){
 if(!['host-app','desktop-app'].includes(packageName))throw Error('package-release-url');
 const stable='https://github.com/Aglit-AI/'+packageName+'-release';
 if(value===undefined)return stable;
 if(value!==stable&&value!==stable+'-canary')throw Error('package-release-url');
 return value;
}
function assetNames(version,platform,packageName='desktop-app',environment){
 if(environment!==undefined&&(!fields(environment,environmentSchema)||packageName!=='desktop-app'))throw Error('exact-desktop-environment-required');
 if(!/^\d+\.\d+\.\d+$/.test(version)||!['mac','win'].includes(platform)||!['host-app','desktop-app'].includes(packageName))throw Error('package-platform-version');
 const stem=`${packageName==='host-app'?'Aglit.Customer':environment?'Aglit.'+environment.environment:'Aglit.AI'}-${version}-${platform==='mac'?'mac-arm64':packageName==='host-app'?'windows-x64':'win-x64'}`;
 if(platform==='mac')return packageName==='desktop-app'?[stem+'.zip',stem+'.zip.blockmap']:[stem+'.dmg',stem+'.zip',stem+'.zip.blockmap'];
 return [stem+'.exe',stem+'.exe.blockmap',stem+'.zip'];
}
function releaseAssetNames(version,platform,packageName){
 return [...assetNames(version,platform,packageName),platform==='mac'?'latest-mac.yml':'latest.yml',`github-release-${platform}.json`];
}
function parseReceipt(value){
 if(value?.kind!=='aglit-github-release-v1'||!fields(value,receiptSchema))throw Error('closed-inspection-receipt');
 const windowsHost=value.package==='host-app'&&value.platform==='win',unsigned=value.windowsSigningPolicy==='unsigned-user-accepted';
 const hostProtocol=value.hostUpdateProtocol==='warm-generation-v1'||value.platform==='mac'&&value.hostUpdateProtocol==='warm-generation-v2';
 if((value.package==='host-app'?!hostProtocol:Object.hasOwn(value,'hostUpdateProtocol'))||unsigned&&value.platform!=='win'||Object.hasOwn(value,'publisher')!==(windowsHost&&!unsigned)||JSON.stringify(value.assets.map(a=>a.name))!==JSON.stringify(assetNames(value.version,value.platform,value.package,value.aglitDesktopEnvironment)))throw Error('closed-inspection-receipt');
 if(value.aglitDesktopEnvironment)Object.freeze(value.aglitDesktopEnvironment);for(const row of value.assets)Object.freeze(row);Object.freeze(value.assets);if(value.publisher)Object.freeze(value.publisher);return Object.freeze(value);
}
function updater(receipt,assetPath=name=>name){
 parseReceipt(receipt);
 const selected=receipt.platform==='mac'?[receipt.assets[1],receipt.assets[0]]:[receipt.assets[0]];
 const lines=[`version: ${receipt.version}`,'files:'];
 for(const asset of selected)lines.push(`  - url: ${assetPath(asset.name)}`,`    sha512: ${asset.sha512}`,`    size: ${asset.size}`);
 lines.push(`path: ${assetPath(selected[0].name)}`,`sha512: ${selected[0].sha512}`);return lines.join('\n')+'\n';
}
function validCustomerInstaller(value,windows){
 return fields(value,windows?windowsSchema:macSchema)&&(!windows||Object.hasOwn(value,'publisher')===(value.signed===true));
}
function customerInstaller(receipt){
 parseReceipt(receipt);if(receipt.package!=='host-app')throw Error('host-release-required');
 const asset=receipt.assets[0],windows=receipt.platform==='win';
 const signed=receipt.windowsSigningPolicy!=='unsigned-user-accepted';
 const value={kind:'aglit-customer-installer',version:receipt.version,platform:windows?'windows':'mac',arch:windows?'x64':'arm64',sourceCommit:receipt.sourceCommit,fileName:asset.name,sha256:asset.sha256,size:asset.size,signed,notarized:!windows,...(windows&&signed?{publisher:receipt.publisher}:{})};
 if(!validCustomerInstaller(value,windows))throw Error('customer-installer-contract');return Object.freeze(value);
}
module.exports={environmentSchema,fields,parsePublicationFailure,publicReleaseUrl,assetNames,releaseAssetNames,parseReceipt,updater,customerInstaller,validCustomerInstaller};
