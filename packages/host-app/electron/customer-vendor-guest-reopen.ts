import {spawn} from 'node:child_process';
import {shellQuote} from './customer-mac-guest-provisioning';

/** Absence is established on the original enrolled SSH peer, never from Host
 * metadata. Any partial install, running service or uncertain query is retained. */
export async function observeVendorGuestPresence(deps:{vmId:string;ssh:readonly string[];destination:string;signal:AbortSignal;assertLive():Promise<void>}):Promise<'absent'|'present'>{
  await deps.assertLive();
  if(deps.signal.aborted||!/^aglit-[a-f0-9-]{36}$/.test(deps.vmId)||!/^admin@(10\.|192\.168\.)[0-9.]+$/.test(deps.destination))throw Error('Original vendor guest observation required');
  const source=[
    'set -eu','uid="$(/usr/bin/id -u)"; test "$uid" = 501',
    'case "$(/usr/sbin/sysctl -n hw.model)" in VirtualMac*) ;; *) exit 1;; esac',
    'test "$(cd "$HOME" && /bin/pwd -P)" = "$HOME"',
    'parent="$HOME/Library/Application Support"',
    'for p in "$HOME/Library" "$parent"; do test -d "$p"; test ! -L "$p"; test "$(/usr/bin/stat -f %u "$p")" = "$uid"; done',
    'root="$parent/Aglit Customer Guest"',
    'if test -e "$root" || test -L "$root"; then printf present; exit 0; fi',
    'stamp="$(/usr/bin/stat -f %d:%i:%u:%p "$parent")"',
    'if /bin/launchctl print "gui/$uid/ai.aglit.customer-guest.'+deps.vmId+'" >/dev/null 2>&1; then printf present; exit 0; else code=$?; test "$code" = 113; fi',
    'if sockets="$(/usr/bin/sudo -n /usr/sbin/lsof -n -P -a -iTCP:49117 -sTCP:LISTEN 2>&1)"; then printf present; exit 0; else code=$?; test "$code" = 1; test -z "$sockets"; fi',
    'test ! -e "$root"; test ! -L "$root"; test "$(/usr/bin/stat -f %d:%i:%u:%p "$parent")" = "$stamp"',
    'printf absent',
  ].join('\n');
  const value=await new Promise<string>((resolve,reject)=>{
    const child=spawn('/usr/bin/ssh',[...deps.ssh,deps.destination,'/bin/sh -c '+shellQuote(source)],{stdio:['ignore','pipe','ignore']});
    let output='',failed=false,kill:ReturnType<typeof setTimeout>|undefined,settlement:ReturnType<typeof setTimeout>|undefined;
    const stop=()=>{failed=true;child.kill('SIGTERM');kill??=setTimeout(()=>child.kill('SIGKILL'),2000);settlement??=setTimeout(()=>reject(Error('Original vendor observation child remains unresolved')),7000);};
    const timer=setTimeout(stop,20000);deps.signal.addEventListener('abort',stop,{once:true});if(deps.signal.aborted)stop();
    child.once('error',()=>{failed=true;});child.stdout.on('data',(b:Buffer)=>{output+=b.toString('utf8');b.fill(0);if(output.length>32)stop();});
    child.once('close',code=>{clearTimeout(timer);clearTimeout(kill);clearTimeout(settlement);deps.signal.removeEventListener('abort',stop);!failed&&code===0&&!deps.signal.aborted?resolve(output):reject(Error('Original vendor guest observation unavailable'));});
  });
  if(value!=='absent'&&value!=='present')throw Error('Original vendor guest observation unavailable');
  await deps.assertLive();return value;
}
