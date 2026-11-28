const fs=require('node:fs'),path=require('node:path');
module.exports=async(esbuild,root,alias)=>{
 const supervisor=fs.readFileSync(path.join(root,'../desktop-app/api/src/services/deploy/runtime-generation-supervisor.ts'),'utf8');
 const section=(start,end)=>{const at=supervisor.indexOf(start),to=supervisor.indexOf(end,at);if(at<0||to<at)throw Error('Native process diagnostic source changed');return supervisor.slice(at,to);};
 let processSource=section('const readProcessList = async ():', '// Share only outstanding work:');
 processSource=processSource.replace('$ErrorActionPreference="Stop"','$ErrorActionPreference="Stop"\ntrap { [Console]::Error.WriteLine("NativeProcessObservation="+$_.Exception.GetType().Name+":"+$_.InvocationInfo.ScriptLineNumber); break }');
 processSource=processSource.replace('(error, output) => {','(error, output, diagnostic) => {');
 processSource=processSource.replace('if (error) {',`if (error) {
 const marker=/NativeProcessObservation=([A-Za-z]+Exception):([0-9]+)/.exec(diagnostic||'');
 (globalThis as any)[Symbol.for('aglit.native-process-diagnostic-failure')]={code:typeof error.code==='number'?error.code:typeof error.code==='string'&&/^[A-Z0-9_]{1,60}$/.test(error.code)?error.code:null,killed:Boolean(error.killed),nativeClass:marker?.[1],line:marker?Number(marker[2]):undefined};`);
 const processModule="import fs from 'node:fs';import {execFile} from 'node:child_process';\n"+processSource+'\nconst parseProcessList=readProcessList;\n'+section('const listProcessTreePids = async (','const terminateGenerationAppRoot = async (')+section('const isPidAlive = (','type ProviderProcessOccurrence =')+'\nexport {readProcessList,listProcessTreePids,isPidAlive};';
 const result=await esbuild.build({entryPoints:[path.join(root,'../desktop-app/controller-dev/windows-canary-probe.ts')],bundle:true,write:false,platform:'node',format:'cjs',target:'node22',external:['better-sqlite3','electron'],alias,
  plugins:[{name:'read-only-canary-phases',setup(build){
   build.onResolve({filter:/^aglit-windows-process-diagnostic$/},()=>({path:'native-process-observation',namespace:'diagnostic'}));
   build.onLoad({filter:/.*/,namespace:'diagnostic'},()=>({contents:processModule,loader:'ts'}));
   build.onLoad({filter:/customer-guest-service-custody\.ts$/},args=>{
   let source=fs.readFileSync(args.path,'utf8');
   const insert=(needle,phase)=>{
    if(source.split(needle).length!==2)throw Error('Native canary diagnostic marker changed: '+phase);
    source=source.replace(needle,`(globalThis as any)[Symbol.for('aglit.native-canary-diagnostic-stage')]=${JSON.stringify(phase)};\n${needle}`);
   };
   insert('await assertOwner(); const selected = selection(), file', 'database-proof');
   insert("for (const suffix of ['-wal', '-shm'])",'sidecar-proof');
   insert("try { const { DatabaseSync } = require('node:sqlite');",'sqlite-open');
   insert("db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 1000; BEGIN');",'sqlite-snapshot');
   insert('if (!matchesCustomerGuestLocalConfigurationReceipt(receipt, owner)', 'configuration-receipt');
   insert('if (actual.length !== 1 ||', 'registered-agent');
   insert("db.exec('COMMIT'); await assertOwner();",'selection-recheck');
   insert('for (const side of sidecars) if', 'sidecar-recheck');
   return {contents:source,loader:'ts'};
  });}}]});
 const source=result.outputFiles[0].text;
 if(Buffer.byteLength(source)>131072)throw Error('Native canary diagnostic exceeded its source bound');
 return source;
};
