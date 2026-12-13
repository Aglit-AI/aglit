// Browser module, served only by the opt-in Unkernel Dev instance.
import {createKernel, MemoryFs} from '/kernel/web.mjs';

const disk = new MemoryFs();
const cwd = '/project';
let pending = Promise.resolve();
const run = job => {
  const task = pending.then(job);
  pending = task.catch(()=>{});
  return task;
};
const ready = (async () => {
  const net={kind:'net',backend:{kind:'wisp',servers:location.origin.replace(/^http/,'ws')+'/wisp/'}};
  const vm = await createKernel({net,memoryMiB:256,worker:true,distro:location.origin+"/kernel/alpine.erofs",mounts:{[cwd]:disk}});
  const apk=new Uint8Array(await (await fetch('/kernel/extras.apk')).arrayBuffer());
  const probe = await vm.exec('sh',['-ec',`
    cat >/tmp/extras.apk
    apk verify /tmp/extras.apk >&2
    tar xzf /tmp/extras.apk -C / bin/busybox-extras
    uname -srm
    echo "Alpine $(cat /etc/alpine-release) · $PWD"
    /bin/busybox-extras httpd -p 127.0.0.1:8080 -h /project </dev/null >/tmp/http.log 2>&1
  `],{cwd,user:'root',input:apk});
  if(probe.exitCode) throw Error(probe.stderr || 'Linux HTTP server failed');
  return {vm,info:probe.stdout.trim()};
})();
export const info = ready.then(result=>result.info);

function sync(files) {
  for (const name of disk.list('/')) if(!Object.hasOwn(files,name)) disk.rm('/'+name,{recursive:true});
  for(const [name,text] of Object.entries(files)) {
    const path='/'+name;
    if(disk.stat(path)?.type === 'file') {
      if(new TextDecoder().decode(disk.readFile(path))===text) continue;
    } else disk.rm(path,{recursive:true,force:true});
    disk.writeFile(path,text);
  }
}

export function execute(command,files,signal) {
  return run(async()=>{
    const {vm}=await ready;
    signal.throwIfAborted();
    sync(files);
    const output=await vm.exec('sh',['-c',command],{cwd,maxBuffer:64000,
      signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});
    const next=Object.create(null);
    let size=0;
    for(const name of disk.list('/')) {
      const path='/'+name;
      const attr=disk.stat(path);
      if(attr.type!=='file') throw Error('Only flat files sync. Use /tmp for directories.');
      size+=attr.size;
      if(size>24000) throw Error('Room files exceed 24 KB.');
      next[name]=new TextDecoder('utf-8',{fatal:true}).decode(disk.readFile(path));
    }
    const text=output.stdout+output.stderr+(output.exitCode===0?'':'\nExit '+(output.signal||output.exitCode));
    return {output:text.trimEnd(),files:next};
  });
}

export function page(files,name='index.html') {
  return run(async()=>{
    const {vm}=await ready;
    sync(files);
    if(!Object.hasOwn(files,name)) throw Error('File not found');
    // The guest may still have the previous 9p inode cached after a room edit.
    // A successful status alone cannot verify the version shown in Browser.
    const url='http://127.0.0.1:8080/'+encodeURIComponent(name);
    for(let attempt=0;attempt<3;attempt++){
      const res=await vm.fetch(url,{signal:AbortSignal.timeout(5000)});
      const text=await res.text();
      if(res.ok && text===files[name]) return text;
      if(attempt===2) throw Error(res.ok?'Guest still has an older copy. Reload the page.':'Guest HTTP '+res.status);
      await new Promise(resolve=>setTimeout(resolve,650));
    }
  });
}

// Only read public pages from the guest. Do not render third-party HTML or run its scripts.
export function readWeb(url){
  return run(async()=>{
    const {vm}=await ready;
    const source=new URL(url);
    if(source.protocol!=='https:' || !['www.yahoo.com','www.wikipedia.org','en.wikipedia.org'].includes(source.host))
      throw Error('Unsupported reader address');
    const output=await vm.exec('wget',['-T','12','-qO-',source.href],{maxBuffer:4800000,signal:AbortSignal.timeout(18000)});
    if(output.exitCode) throw Error(output.stderr || 'Unable to load page');
    const doc=new DOMParser().parseFromString(output.stdout,'text/html');
    doc.querySelectorAll('script,style,iframe,template,noscript').forEach(node=>node.remove());
    const stories=[];
    const wiki=source.hostname!=='www.yahoo.com';
    const article=source.hostname==='en.wikipedia.org';
    const selector=article?'p':wiki?'a.link-box':'h3 a[href]';
    for(const item of doc.querySelectorAll(selector)){
      const title=item.textContent.replace(/\s+/g,' ').trim().slice(0,article?1400:240);
      if(!title || (article && title.length<55) || stories.some(s=>s.title===title)) continue;
      const link=new URL(item.getAttribute('href') || source.href,source);
      if(link.protocol!=='https:' || !link.hostname.endsWith(wiki?'.wikipedia.org':'.yahoo.com')) continue;
      stories.push({title,url:link.origin+link.pathname});
      if(stories.length===(article?6:10)) break;
    }
    if(!stories.length) throw Error('No readable content returned.');
    return {stories,at:Date.now()};
  });
}
