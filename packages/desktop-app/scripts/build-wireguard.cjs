'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');

function buildWireGuard(platform, arch) {
  const GOOS = {win32:'windows',darwin:'darwin',linux:'linux'}[platform];
  const GOARCH = {arm64:'arm64',x64:'amd64'}[arch];
  if (!GOOS || !GOARCH) throw Error('Unsupported WireGuard build target');
  const tools = path.join(os.homedir(),'.aglit-ai/toolchains/go1.26.10');
  const exe = process.platform === 'win32' ? 'go.exe' : 'go';
  const go = [path.join(tools,'bin',exe),path.join(tools,'go/bin',exe)].find(p => fs.existsSync(p)) || exe;
  const dir = path.resolve(__dirname,'../.build/wireguard',arch);
  fs.mkdirSync(dir,{recursive:true});
  const binary = path.join(dir,platform === 'win32' ? 'aglit-wireguard.exe' : 'aglit-wireguard');
  execFileSync(go,['build','-mod=readonly','-p','2','-trimpath','-ldflags=-s -w','-o',binary,'./cmd/aglit-wireguard'],{
    cwd:path.resolve(__dirname,'../../mobile-app/native/project-smb'),
    env:{...process.env,GOOS,GOARCH,GOWORK:'off',CGO_ENABLED:'0',GOTOOLCHAIN:'go1.26.10'},
    stdio:'inherit',windowsHide:true,
  });
}
module.exports = {buildWireGuard};
if (require.main === module) buildWireGuard(process.platform,process.arch);
