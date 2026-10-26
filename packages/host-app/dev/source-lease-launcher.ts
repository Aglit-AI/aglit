/** Fixed launchd guardian for an explicitly leased source-development runtime.
 * The normal source watcher owns Electron's descendant groups and already joins
 * them on SIGTERM. Keep this guardian alive until that watcher closes. */
export const customerSourceLeaseLauncher = String.raw`
const cp=require('node:child_process');
const deadline=Number(process.argv[1]),script=process.argv[2];
if(!Number.isSafeInteger(deadline)||deadline<=Date.now()||deadline>Date.now()+120*60000||typeof script!=='string'||!script.endsWith('/packages/desktop-app/scripts/run-dev-electron.js'))throw Error('Bounded development source lease required');
const child=cp.spawn(process.execPath,[script],{stdio:'inherit',detached:true});
let closed=false,stopping=false,force;
const stop=()=>{if(closed||stopping)return;stopping=true;child.kill('SIGTERM');force=setTimeout(()=>{if(!closed&&child.pid)try{process.kill(-child.pid,'SIGKILL')}catch(error){if(error?.code!=='ESRCH')process.exitCode=1}},15000)};
const timer=setTimeout(stop,Math.max(1,deadline-Date.now()));
process.once('SIGTERM',stop);process.once('SIGINT',stop);
child.once('error',()=>{process.exitCode=1;stop()});
child.once('close',code=>{closed=true;clearTimeout(timer);if(force)clearTimeout(force);process.exitCode=code??1});
`;
