// Prepare a disposable Debian desktop image using signed Debian packages.
import {homedir} from 'node:os';
import {writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const dir=homedir()+'/.aglit-ai/development/unkernel';
process.env.UNKERNEL_CACHE_DIR=dir;
const {createKernel,directBackend,fetchDistro,MemoryFs}=await import(pathToFileURL(dir+'/package/dist/node.mjs'));
const out=new MemoryFs();
const vm=await createKernel({distro:await fetchDistro('debian'),memoryMiB:2400,net:directBackend(),mounts:{'/export':out}});
async function step(cmd){
  console.log(new Date(),cmd.slice(0,80));
  const r=await vm.exec('sh',['-ec','export DEBIAN_FRONTEND=noninteractive; '+cmd],{user:'root',maxBuffer:1000000,signal:AbortSignal.timeout(600000)});
  console.log(r.stdout.slice(-420),r.stderr.slice(-660));
  if(r.exitCode) throw Error('Debian build exited '+r.exitCode);
}
try{
  await step("sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/*.sources; apt-get -o Acquire::Languages=none -o Acquire::Retries=2 update --error-on=any");
  await step("apt-get install --no-install-recommends -y erofs-utils chromium fonts-liberation dbus-daemon busybox-static; apt-get clean; df -h /");
  await step("mkdir -p /mnt/root; mount --bind / /mnt/root; mkfs.erofs -zlz4 -L kwroot /tmp/desktop.erofs /mnt/root >/tmp/mk.log; ls -lh /tmp/desktop.erofs; cp /tmp/desktop.erofs /export/desktop.erofs");
  writeFileSync(dir+'/desktop.erofs',out.readFile('/desktop.erofs'));
  process.exit(0);
} catch(e){console.error(e.message);process.exit(1);}

