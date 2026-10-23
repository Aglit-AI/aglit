import { createHash, createPublicKey } from 'node:crypto';

type CustomerWindowsGuestArchive = Readonly<{
  platform:'win32';arch:'x64';sourceCommit:string;version:string;
  url:string;bytes:number;sha256:string;baselineFingerprint:string;
  launcher:'Aglit AI.exe';supervisor:'resources/app.asar.unpacked/dist-electron/desktop-app/electron/runtime-supervisor.js';
  codexBinary:string;codexSha256:string;signingPolicy:'unsigned-user-accepted';fastGitUpdates:false;
  files:readonly Readonly<{path:string;bytes:number;sha256:string}>[];
}>;
export type CustomerWindowsGuestBaseline = CustomerWindowsGuestArchive & (
  | Readonly<{kind:'aglit-customer-windows-native-archive-v2'}>
  | Readonly<{kind:'aglit-customer-windows-native-baseline-v1';gitBinary:string;gitSha256:string;
      runtimeReleaseKeyId:string;runtimeReleasePublicKey:string;runtimeReleaseFeedUrl:string}>
);
/** Local software only; never a public release, signing acceptance or guest readiness claim. */
export type CustomerWindowsDevelopmentGuestBaseline = Omit<CustomerWindowsGuestArchive,'url'|'signingPolicy'> & Readonly<{
  kind:'aglit-development-windows-guest-v1';url?:never;signingPolicy?:never;
}>;
type WindowsGuestBaseline = CustomerWindowsGuestBaseline | CustomerWindowsDevelopmentGuestBaseline;
const sha=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
// This one official vendor resource is public CA certificates, byte-identical
// to its selected ca-bundle.crt. Every other PEM/private-key path remains denied.
const publicGitCa='resources/app.asar.unpacked/dist-electron/runtime/git/ucrt64/etc/ssl/cert.pem';
const publicGitCaSha='f345ac0d7dbd1a584dd80ff96eb2919e8dac68e962db2e7111401b434e888493';
// Exact authored runtime/schema resources, not a user profile tree. A new leaf
// needs source review; arbitrary profile folders remain private.
const authoredProfileResources=new Set<string>([
  "resources/app.asar.unpacked/dist-electron/desktop-app/api/src/services/profile",
  "resources/app.asar.unpacked/dist-electron/desktop-app/api/src/services/profile/base-profile-service.js",
  "resources/app.asar.unpacked/dist-electron/desktop-app/api/src/services/profile/browser-profile-service.js",
  "resources/app.asar.unpacked/dist-electron/desktop-app/api/src/services/profile/defaults",
  "resources/app.asar.unpacked/dist-electron/desktop-app/api/src/services/profile/defaults/browser-profile-defaults.js",
  "resources/app.asar.unpacked/dist-electron/desktop-app/api/src/services/profile/defaults/index.js",
  "resources/app.asar.unpacked/dist-electron/desktop-app/api/src/services/profile/desktop-app-profile-service.js",
  "resources/app.asar.unpacked/dist-electron/types/schema/tool-schemas/profile",
  "resources/app.asar.unpacked/dist-electron/types/schema/tool-schemas/profile/actions.yaml",
  "resources/app.asar.unpacked/dist-electron/types/schema/tool-schemas/profile/browser.yaml",
  "resources/app.asar.unpacked/dist-electron/types/schema/tool-schemas/profile/desktop.yaml",
  "resources/app.asar.unpacked/dist-electron/types/schema/tool-schemas/profile/error.yaml",
  "resources/app.asar.unpacked/dist-electron/types/schema/tool-schemas/profile/p1_profile.yaml",
  "resources/app.asar.unpacked/dist-electron/types/schema/tool-schemas/profile/success.yaml",
  "resources/app.asar.unpacked/node_modules/@aglit-ai/types/schema/tool-schemas/profile",
  "resources/app.asar.unpacked/node_modules/@aglit-ai/types/schema/tool-schemas/profile/actions.yaml",
  "resources/app.asar.unpacked/node_modules/@aglit-ai/types/schema/tool-schemas/profile/browser.yaml",
  "resources/app.asar.unpacked/node_modules/@aglit-ai/types/schema/tool-schemas/profile/desktop.yaml",
  "resources/app.asar.unpacked/node_modules/@aglit-ai/types/schema/tool-schemas/profile/error.yaml",
  "resources/app.asar.unpacked/node_modules/@aglit-ai/types/schema/tool-schemas/profile/p1_profile.yaml",
  "resources/app.asar.unpacked/node_modules/@aglit-ai/types/schema/tool-schemas/profile/success.yaml"
]);
// Preserve selected public vendor source distributions intact (Qwen 0.22.0 and
// onnxruntime-node 1.14.0). File hashes remain pinned by the actual descriptor;
// recursive byte privacy inspection still runs against every packaged byte.
const publicVendorSources=new Set<string>([
  "resources/app.asar.unpacked/node_modules/@qwen-code/qwen-code/bundled/loop/autonomous-loop.ts",
  "resources/app.asar.unpacked/node_modules/@qwen-code/qwen-code/bundled/loop/loop-task-file.ts",
  "resources/app.asar.unpacked/node_modules/@qwen-code/qwen-code/bundled/loop/loop-tick-resolver.ts",
  "resources/app.asar.unpacked/node_modules/@qwen-code/qwen-code/bundled/qc-helper/docs/configuration/_meta.ts",
  "resources/app.asar.unpacked/node_modules/@qwen-code/qwen-code/bundled/qc-helper/docs/extension/_meta.ts",
  "resources/app.asar.unpacked/node_modules/@qwen-code/qwen-code/bundled/qc-helper/docs/features/channels/_meta.ts",
  "resources/app.asar.unpacked/node_modules/@qwen-code/qwen-code/bundled/qc-helper/docs/features/_meta.ts",
  "resources/app.asar.unpacked/node_modules/@qwen-code/qwen-code/bundled/qc-helper/docs/ide-integration/_meta.ts",
  "resources/app.asar.unpacked/node_modules/@qwen-code/qwen-code/bundled/qc-helper/docs/reference/_meta.ts",
  "resources/app.asar.unpacked/node_modules/@qwen-code/qwen-code/bundled/qc-helper/docs/support/_meta.ts",
  "resources/app.asar.unpacked/node_modules/@qwen-code/qwen-code/bundled/qc-helper/docs/_meta.ts",
  "resources/app.asar.unpacked/node_modules/onnxruntime-node/lib/backend.ts",
  "resources/app.asar.unpacked/node_modules/onnxruntime-node/lib/binding.ts",
  "resources/app.asar.unpacked/node_modules/onnxruntime-node/lib/index.ts"
]);
// CPython 3.12.8 / pip 24.3.1 package and typing markers plus node-addon-api's
// empty translation unit. These exact public files must remain, not be pruned.
export const windowsBaselineEmptyFilePaths:readonly string[]=Object.freeze([
  "resources/app.asar.unpacked/node_modules/@hurdlegroup/robotjs/node_modules/node-addon-api/nothing.c",
  "resources/python-standalone/python/Lib/email/mime/__init__.py",
  "resources/python-standalone/python/Lib/pydoc_data/__init__.py",
  "resources/python-standalone/python/Lib/site-packages/pip/_internal/operations/build/__init__.py",
  "resources/python-standalone/python/Lib/site-packages/pip/_internal/operations/__init__.py",
  "resources/python-standalone/python/Lib/site-packages/pip/_internal/resolution/legacy/__init__.py",
  "resources/python-standalone/python/Lib/site-packages/pip/_internal/resolution/resolvelib/__init__.py",
  "resources/python-standalone/python/Lib/site-packages/pip/_internal/resolution/__init__.py",
  "resources/python-standalone/python/Lib/site-packages/pip/_internal/utils/__init__.py",
  "resources/python-standalone/python/Lib/site-packages/pip/_vendor/cachecontrol/py.typed",
  "resources/python-standalone/python/Lib/site-packages/pip/_vendor/certifi/py.typed",
  "resources/python-standalone/python/Lib/site-packages/pip/_vendor/distro/py.typed",
  "resources/python-standalone/python/Lib/site-packages/pip/_vendor/idna/py.typed",
  "resources/python-standalone/python/Lib/site-packages/pip/_vendor/packaging/py.typed",
  "resources/python-standalone/python/Lib/site-packages/pip/_vendor/platformdirs/py.typed",
  "resources/python-standalone/python/Lib/site-packages/pip/_vendor/resolvelib/compat/__init__.py",
  "resources/python-standalone/python/Lib/site-packages/pip/_vendor/resolvelib/py.typed",
  "resources/python-standalone/python/Lib/site-packages/pip/_vendor/rich/py.typed",
  "resources/python-standalone/python/Lib/site-packages/pip/_vendor/truststore/py.typed",
  "resources/python-standalone/python/Lib/site-packages/pip/_vendor/urllib3/contrib/_securetransport/__init__.py",
  "resources/python-standalone/python/Lib/site-packages/pip/_vendor/urllib3/contrib/__init__.py",
  "resources/python-standalone/python/Lib/site-packages/pip/_vendor/urllib3/packages/backports/__init__.py",
  "resources/python-standalone/python/Lib/site-packages/pip/_vendor/urllib3/packages/__init__.py",
  "resources/python-standalone/python/Lib/site-packages/pip-24.3.1.dist-info/REQUESTED",
  "resources/python-standalone/python/Lib/urllib/__init__.py",
  "resources/python-standalone/python/Lib/__phello__/ham/eggs.py",
  "resources/python-standalone/python/Lib/__phello__/ham/__init__.py",
  "resources/python-standalone/python/Scripts/.empty"
]);
const emptyFilePaths=new Set(windowsBaselineEmptyFilePaths);
const emptySha='e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
// Byte-identical to pypa/pip tag 24.3.1 src/pip/_vendor/certifi/cacert.pem.
const publicPythonCa='resources/python-standalone/python/Lib/site-packages/pip/_vendor/certifi/cacert.pem';
const publicPythonCaSha='94edeb66e91774fcae93a05650914e29096259a5c7e871a1f65d461ab5201b47';
export function windowsBaselineFileBytes(file:string,bytes:unknown):bytes is number {
  return Number.isSafeInteger(bytes)&&typeof bytes==='number'&&bytes>=0&&bytes<=8589934592&&
    (bytes>0||emptyFilePaths.has(file));
}
export function windowsBaselineRelativePath(value:unknown):value is string {
  return typeof value==='string'&&value.length<=512&&value.length>0&&!/[\\:\x00-\x1f\x7f<>"|?*]/.test(value)&&
    value.split('/').every(part=>part!==''&&part!=='.'&&part!=='..'&&!/[. ]$/.test(part)&&! /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))&&
    !/(^|\/)(?:\.env(?:\.[^/]*)?|\.git|\.ssh|\.codex|auth\.json|credentials(?:\.[^/]*)?|storage-v2\.sqlite|user-data)(\/|$)/i.test(value)&&
    (!/(^|\/)profiles?(\/|$)/i.test(value)||authoredProfileResources.has(value))&&
    (!/\.(?:map|tsx?|pem|pfx|key|dpapi)$/i.test(value)||value===publicGitCa||value===publicPythonCa||publicVendorSources.has(value));
}
/** Real release-owner pins only. Routing/public keys are never enrollment authority. */
export function parseCustomerWindowsGuestBaseline(value:unknown):CustomerWindowsGuestBaseline {
  const parsed=parseWindowsGuestBaseline(value,false);
  if(parsed.kind==='aglit-development-windows-guest-v1')throw Error('Public Windows baseline required');
  return parsed;
}
export function parseCustomerWindowsDevelopmentGuestBaseline(value:unknown):CustomerWindowsDevelopmentGuestBaseline {
  const parsed=parseWindowsGuestBaseline(value,true);
  if(parsed.kind!=='aglit-development-windows-guest-v1')throw Error('Local development baseline required');
  return parsed;
}
function parseWindowsGuestBaseline(value:unknown,development:boolean):WindowsGuestBaseline {
  const archive=!!value&&typeof value==='object'&&'kind' in value&&value.kind==='aglit-customer-windows-native-archive-v2';
  const keys=development?'arch,baselineFingerprint,bytes,codexBinary,codexSha256,fastGitUpdates,files,kind,launcher,platform,sha256,sourceCommit,supervisor,version':archive?'arch,baselineFingerprint,bytes,codexBinary,codexSha256,fastGitUpdates,files,kind,launcher,platform,sha256,signingPolicy,sourceCommit,supervisor,url,version':'arch,baselineFingerprint,bytes,codexBinary,codexSha256,fastGitUpdates,files,gitBinary,gitSha256,kind,launcher,platform,runtimeReleaseFeedUrl,runtimeReleaseKeyId,runtimeReleasePublicKey,sha256,signingPolicy,sourceCommit,supervisor,url,version';
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==keys)throw Error('Reviewed Windows native baseline unavailable');
  const v=value as WindowsGuestBaseline;
  if((development?v.kind!=='aglit-development-windows-guest-v1':(!archive&&v.kind!=='aglit-customer-windows-native-baseline-v1'))||v.platform!=='win32'||v.arch!=='x64'||(!development&&v.signingPolicy!=='unsigned-user-accepted')||v.fastGitUpdates!==false||
    typeof v.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(v.sourceCommit)||typeof v.version!=='string'||!/^\d+\.\d+\.\d+$/.test(v.version)||
    !Number.isSafeInteger(v.bytes)||v.bytes<65536||v.bytes>8589934592||![v.sha256,v.baselineFingerprint,v.codexSha256].every(sha)||
    (!development&&(typeof v.url!=='string'||
    !/^https:\/\/github\.com\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+\/releases\/download\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.zip$/.test(v.url)))||
    v.launcher!=='Aglit AI.exe'||v.supervisor!=='resources/app.asar.unpacked/dist-electron/desktop-app/electron/runtime-supervisor.js'||
    !windowsBaselineRelativePath(v.codexBinary)||!/^resources\/app\.asar\.unpacked\/node_modules\/@openai\/codex(?:-win32-x64)?\/(?:[A-Za-z0-9._-]+\/)*codex\.exe$/.test(v.codexBinary)||
    !Array.isArray(v.files)||v.files.length<13||v.files.length>20000)throw Error('Closed separately pinned Windows native baseline required');
  const legacy=v.kind==='aglit-customer-windows-native-baseline-v1'?v:undefined;
  if(legacy){
    if(!sha(legacy.runtimeReleaseKeyId)||!sha(legacy.gitSha256)||typeof legacy.runtimeReleasePublicKey!=='string'||legacy.runtimeReleasePublicKey.length>256||
      !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/]{59}=\r?\n-----END PUBLIC KEY-----(?:\r?\n)?$/.test(legacy.runtimeReleasePublicKey)||
      typeof legacy.runtimeReleaseFeedUrl!=='string'||!/^https:\/\/github\.com\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+\.git#runtime-production\/win32\/x64\/[A-Za-z0-9_-]+$/.test(legacy.runtimeReleaseFeedUrl)||
      !windowsBaselineRelativePath(legacy.gitBinary)||!/^resources\/app\.asar\.unpacked\/dist-electron\/runtime\/git\/(?:[A-Za-z0-9._-]+\/)*git\.exe$/.test(legacy.gitBinary))throw Error('Closed legacy Git baseline required');
    const key=createPublicKey(legacy.runtimeReleasePublicKey);
    if(key.asymmetricKeyType!=='ed25519'||createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex')!==legacy.runtimeReleaseKeyId)throw Error('Actual native embedded verification key required');
  }
  const files=new Map<string,Readonly<{path:string;bytes:number;sha256:string}>>();let total=0;
  for(const row of v.files){if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).sort().join(',')!=='bytes,path,sha256'||!windowsBaselineRelativePath(row.path)||files.has(row.path.toLowerCase())||
    !(windowsBaselineFileBytes(row.path,row.bytes)||(development&&row.path==='resources/workspaces/.keep'&&row.bytes===0))||!sha(row.sha256)||row.bytes===0&&row.sha256!==emptySha||
    row.path===publicGitCa&&(row.bytes!==185311||row.sha256!==publicGitCaSha)||
    row.path===publicPythonCa&&(row.bytes!==299427||row.sha256!==publicPythonCaSha))throw Error('Exact native baseline file closure required');
    total+=row.bytes;if(total>17179869184)throw Error('Native baseline expansion budget exceeded');files.set(row.path.toLowerCase(),Object.freeze({...row}));}
  for(const file of [v.launcher,v.supervisor,'resources/app.asar','resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json',
    'resources/app.asar.unpacked/dist-electron/desktop-app/native/WindowsInputHelper.exe','resources/app.asar.unpacked/dist-electron/runtime/node.exe','resources/chrome-extension/manifest.json',
    ...(!development?['resources/customer-fleet-public-keys.json']:[]),
    ...(legacy?['resources/app.asar.unpacked/dist-electron/runtime/git/portable-git.json',legacy.gitBinary]:[]),
    'resources/app.asar.unpacked/dist-electron/desktop-app/electron/customer-windows-guest-worker.js',
    'resources/app.asar.unpacked/dist-electron/desktop-app/electron/customer-gemini-worker.js',v.codexBinary])
    if(!files.has(file.toLowerCase()))throw Error('Actual Electron/native/Chrome baseline closure unavailable');
  if((legacy&&files.get(legacy.gitBinary.toLowerCase())!.sha256!==legacy.gitSha256)||files.get(v.codexBinary.toLowerCase())!.sha256!==v.codexSha256)throw Error('Actual native tool hashes differ');
  return Object.freeze({...v,files:Object.freeze([...files.values()])});
}
