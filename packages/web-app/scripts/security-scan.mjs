import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {packageRoot,pagesTargets,releaseRevision,snapshotPagesBuild} from './verify-deploy-build.mjs';
if(process.argv.length!==2)throw Error('Run the Web security scan without arguments.');
const revision=releaseRevision();
for(const target of pagesTargets)snapshotPagesBuild(target,revision);
const result=spawnSync(process.execPath,[resolve(packageRoot,'../../scripts/deploy/security-scan-web.js'),'--dirs',pagesTargets.map(target=>target.directory).join(',')],{cwd:packageRoot,stdio:'inherit',shell:false});
if(result.error||result.status!==0)process.exitCode=1;
