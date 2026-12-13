// A private per-tab Debian guest renders the web. Only Wayland pixels and input
// cross the display boundary. Clipboard, host storage and file drops stay off.
import {createKernel} from '/kernel/web.mjs';
import {createWland} from '/wland/client.mjs';
import {createStreamLink} from '/wland/link-stream.mjs';

let boot;
async function start(surface,report){
  // Wland listens on document and identifies the canvas by event.target.
  // Slot it through the studio shadow root so pointer and IME targets survive.
  const slot=document.createElement('slot');
  slot.name='linux-display';
  surface.replaceChildren(slot);
  const host=surface.getRootNode().host;
  const container=document.createElement('div');
  container.slot=slot.name;
  container.style.cssText='width:100%;height:100%;position:relative;overflow:hidden;touch-action:none';
  host.replaceChildren(container);
  report('Starting Debian · loading Linux image…');
  const vm=await createKernel({
    memoryMiB:2048,worker:true,shm:true,cmdline:'console=hvc0 rdinit=/init kw.wayland=1',
    distro:location.origin+'/kernel/desktop.erofs',
    net:{kind:'net',backend:{kind:'wisp',servers:location.origin.replace(/^http/,'ws')+'/wisp/'}},
  });
  report('Connecting Wayland display…');
  const link=createStreamLink(vm.vsock.listen(1023));
  const buffers={
    async open({id,size}){
      const file=await vm.shm.openId(id);
      if(file.size!==size){await file.close();throw Error('Window buffer size changed');}
      return file;
    },
    close:file=>{void file.close();},
    async read(file,offset,dst){dst.set(await file.read(offset,dst.length));},
    view(file,offset,length){
      try{return file.inPlace?file.views(offset,length):null;}
      catch(e){if(e.code==='EAGAIN')return null;throw e;}
    },
  };
  let desktop;
  const seen=new Set();
  desktop=await createWland({
    container,link,buffers,clipboard:false,dnd:false,scale:1,decorations:'server',
    onWindowsChange(){
      for(const entry of desktop?.windows() || []){
        if(seen.has(entry.key))continue;
        seen.add(entry.key);
        entry.setMaximized(true);
        entry.raise();
      }
    },
  });
  return {vm,desktop};
}

export async function openWeb(container,url,report){
  const address=new URL(url);
  if(!['https:','http:'].includes(address.protocol) || address.username || address.password) throw Error('Enter a web address');
  const {vm,desktop}=await (boot??=start(container,report).catch(e=>{boot=null;throw e;}));
  report('Launching Chromium · first launch can take a minute…');
  const scale=Math.max(.6,Math.min(1,Math.floor(container.clientWidth/540*20)/20));
  const command='nohup dbus-run-session -- chromium --no-first-run --no-default-browser-check --disable-background-networking --start-maximized --force-device-scale-factor='+scale+' "$1" </dev/null >/tmp/browser.log 2>&1 &';
  const result=await vm.exec('/bin/sh',['-lc',command,'browser',address.href]);
  if(result.exitCode) throw Error(result.stderr||'Chromium launch failed');
  for(let attempt=0;attempt<90;attempt++){
    if(desktop.windows().length){report('Chromium · Debian · Wisp on Agle');return;}
    await new Promise(resolve=>setTimeout(resolve,1000));
    if(attempt%5===4){
      const check=await vm.exec('sh',['-c','pidof chromium >/dev/null || tail -c 500 /tmp/browser.log']);
      if(check.stdout.trim()) throw Error(check.stdout.trim());
      report('Starting Chromium · '+(attempt+1)+' s');
    }
  }
  throw Error('Chromium did not open a window.');
}

