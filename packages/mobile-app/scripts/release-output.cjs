'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync}=require('node:child_process');

function canonicalProspectivePath(target) {
  let parent = path.resolve(target);
  const suffix = [];
  while (!fs.existsSync(parent)) {
    if (parent === path.dirname(parent)) throw new Error('Missing output ancestor');
    suffix.unshift(path.basename(parent));
    parent = path.dirname(parent);
  }
  return path.join(fs.realpathSync(parent), ...suffix);
}
function isWithin(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}
function resolveReleaseOutput({ args = [], env = process.env, home = os.homedir(), repoRoot, version, build, uploadOnly = false }) {
  const index = args.indexOf('--output-dir');
  const override = index >= 0 ? args[index + 1] : env.AGLIT_IOS_OUTPUT_DIR;
  if (index >= 0 && (!override || override.startsWith('--'))) throw new Error('--output-dir requires a path');
  if (uploadOnly && !override) throw new Error('--upload-only requires --output-dir or AGLIT_IOS_OUTPUT_DIR');
  const target = override || path.join(home, '.aglit-ai', 'pipelines', 'release-artifacts', 'ios', 'current');
  const resolved = canonicalProspectivePath(target);
  const source = canonicalProspectivePath(repoRoot);
  if (isWithin(source, resolved) || resolved.split(path.sep).some(part =>
    ['.cache', 'Caches', 'committed-source', 'committed-sources'].includes(part)) ||
    [os.tmpdir(), '/tmp', '/var/tmp'].some(root => isWithin(canonicalProspectivePath(root), resolved))) {
    throw new Error('Release output must be durable and outside source, temporary and cache directories');
  }
  return resolved;
}
function replaceFixedReleaseOutput(target) {
  const releaseRoot=path.join(os.homedir(),'.aglit-ai','pipelines','release-artifacts');
  if(!['ios','android'].some(platform=>target===path.join(releaseRoot,platform,'current')))throw Error('Exact fixed mobile output required');
  if(!fs.existsSync(target))return;
  const stat=fs.lstatSync(target);
  if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(target)!==target)throw Error('Original mobile output required');
  if(process.platform==='win32'){
    const inventory=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command','Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress'],{encoding:'utf8',timeout:30000,maxBuffer:16*1024*1024});
    if(inventory.error||inventory.status!==0||inventory.stderr)throw Error('Native mobile output owner unavailable');
    const rows=JSON.parse(inventory.stdout),owners=Array.isArray(rows)?rows:rows?[rows]:[];
    const ancestors=new Set([process.pid]);let pid=process.ppid;
    for(let i=0;i<64&&pid>0&&!ancestors.has(pid);i++){ancestors.add(pid);pid=owners.find(row=>row.ProcessId===pid)?.ParentProcessId??0;}
    if(owners.some(row=>!ancestors.has(row.ProcessId)&&row.CommandLine?.includes(target)))throw Error('Mobile output is in active use');
  }else{
  const ps=spawnSync('/bin/ps',['-axo','pid=,ppid=,args='],{encoding:'utf8',timeout:10000,maxBuffer:16*1024*1024});
  const files=spawnSync('/usr/sbin/lsof',['-nP','-Fpn'],{encoding:'utf8',timeout:60000,maxBuffer:64*1024*1024});
  if(ps.error||ps.status!==0||ps.stderr||files.error||files.status!==0||files.stderr)throw Error('Native mobile output use unavailable');
  const rows=ps.stdout.split('\n').map(line=>/^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean).map(row=>({pid:Number(row[1]),parent:Number(row[2]),args:row[3]}));
  const ancestors=new Set([process.pid]);let pid=process.ppid;
  for(let i=0;i<64&&pid>0&&!ancestors.has(pid);i++){ancestors.add(pid);pid=rows.find(row=>row.pid===pid)?.parent??0;}
  if(rows.some(row=>!ancestors.has(row.pid)&&row.args.includes(target))||files.stdout.split('\n').some(line=>line==='n'+target||line.startsWith('n'+target+path.sep)))throw Error('Mobile output is in active use');
  }
  fs.rmSync(target,{recursive:true,force:false});
}
function reserveReleaseOutput(target, metadata) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if(target===path.join(os.homedir(),'.aglit-ai','pipelines','release-artifacts','ios','current'))replaceFixedReleaseOutput(target);
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, '.aglit-release-output.json'),
    JSON.stringify({ ...metadata, createdAt: new Date().toISOString(), status: 'reserved' }) + '\n', { flag: 'wx' });
  return target;
}
module.exports = { canonicalProspectivePath, isWithin, resolveReleaseOutput, reserveReleaseOutput, replaceFixedReleaseOutput };
