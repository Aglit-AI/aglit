// Launch with the checkout's pinned unpackaged Electron; never a shipped entry.
import {app} from 'electron';
import {existingMacStoreSourceDevelopment} from './existing-mac-store-source';
import {SourceDevelopmentDiagnostics} from './source-diagnostics';
const args=process.argv.slice(1),start=args.indexOf('--aglit-existing-mas-source');
const selected=start<0?[]:args.slice(start+1);
if(app.isPackaged||process.env.NODE_ENV!=='development'||selected.length!==3||selected[0]!=='--request'||!['inspect','run','run-host'].includes(selected[2]))throw Error('Explicit unpackaged MAS source development request required');
app.setActivationPolicy(selected[2]==='run-host'?'regular':'prohibited');
const lifetime=new AbortController();
app.on('before-quit',event=>{event.preventDefault();lifetime.abort();});
process.stdin.once('end',()=>lifetime.abort());process.stdin.resume();
process.once('SIGINT',()=>lifetime.abort());process.once('SIGTERM',()=>lifetime.abort());
void app.whenReady().then(async()=>{
 const diagnostics=new SourceDevelopmentDiagnostics(event=>console.error(JSON.stringify(event)));
 try{console.info(JSON.stringify(await existingMacStoreSourceDevelopment(selected[1],selected[2] as 'inspect'|'run'|'run-host',lifetime.signal,()=>lifetime.abort(),diagnostics)));app.exit(0)}
 catch{diagnostics.failed();console.error(JSON.stringify(diagnostics.result()));app.exit(1)}
});
