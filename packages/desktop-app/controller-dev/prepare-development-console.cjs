#!/usr/bin/env node
'use strict';
const path=require('node:path'),{createRequire}=require('node:module'),{pathToFileURL}=require('node:url');
async function prepareDevelopmentConsole(){
 const host=path.resolve(__dirname,'../../host-app'),desktop=path.resolve(host,'../desktop-app'),resolve=createRequire(path.join(desktop,'package.json'));
 const env={NODE_ENV:'development',AGLIT_LOCAL_DEV_BUILD:'1',AGLIT_VITE_MINIFY:'0',AGLIT_VITE_MAIN_ENTRY_ONLY:'1',AGLIT_VITE_ENABLE_CHECKER:'0',AGLIT_VITE_BUILD_OUT_DIR:path.join(host,'.dev','console-ui')};
 const cwd=process.cwd();process.chdir(desktop);
 const saved=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));Object.assign(process.env,env);
 try{const vite=await import(pathToFileURL(resolve.resolve('vite')).href);await vite.build({root:desktop,base:'/',configFile:path.join(desktop,'vite.config.ts'),mode:'production',build:{emptyOutDir:false,reportCompressedSize:false}});}
 finally{process.chdir(cwd);for(const [key,value]of Object.entries(saved)){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
}
module.exports=prepareDevelopmentConsole;
if(require.main===module)prepareDevelopmentConsole().catch(error=>{console.error(error.message);process.exitCode=1;});
