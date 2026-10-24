#!/usr/bin/env node
'use strict';
// Actual canonical version helper + actual manifest writer. No app, signing,
// installed baseline qualification, assembly or native adoption is performed.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process'),{createRequire}=require('node:module');
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'installed-version-check-')));
const source=process.argv[2]||path.join(root,'source'),git=args=>execFileSync('/usr/bin/git',args,{cwd:source,encoding:'utf8',stdio:'pipe'}).trim();
try{
if(!process.argv[2]){
 fs.mkdirSync(source);
 for(const relative of ['packages/desktop-app/scripts/write-build-info.js','packages/desktop-app/scripts/utils/electron-dist-paths.js','packages/desktop-app/scripts/utils/build-info-fingerprint.js','packages/desktop-app/electron-bootstrap.js','packages/desktop-app/package.json','scripts/deploy/package-release-version.cjs']){const target=path.join(source,relative);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(path.resolve(__dirname,'../..',relative),target);}
 git(['init','--quiet']);git(['config','user.name','Version fixture']);git(['config','user.email','version-fixture@example.invalid']);git(['add','.']);git(['-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','--quiet','-m','Own exact writer fixture']);
}

const revision=git(['rev-parse','HEAD']),file=path.resolve(__dirname,'../deploy/pipeline-controller-artifacts.cjs'),m={exports:{}};
vm.runInNewContext(fs.readFileSync(file,'utf8')+'\nmodule.exports.fixtureVersionEnvironment=installedVersionEnvironment;',{require:createRequire(file),module:m,exports:m.exports,__filename:file,__dirname:path.dirname(file),process,Buffer,console},{filename:file});
const version=require('../deploy/package-release-version.cjs').packageVersion(source,'desktop-app',revision,true),base=JSON.parse(git(['show',revision+':packages/desktop-app/package.json'])).version;
assert.notEqual(version,base,'Fixture needs a real continuous version distinct from package base');
const dist=path.join(root,'dist'),manifest=path.join(dist,'desktop-app/build-info.json');
let passed=0;
const check=(name,fn)=>{fn();passed++;console.log('PASS '+name);};
const env={...process.env,AGLIT_ELECTRON_DIST_DIR:dist,AGLIT_DEPLOY_SOURCE_COMMIT:revision,AGLIT_VITE_BUILD_OUT_DIR:path.join(root,'no-ui')};
for(const key of ['AGLIT_PACKAGE_RELEASE_VERSION','AGLIT_GITHUB_RELEASE','AGLIT_GITHUB_RELEASE_PACKAGE','AGLIT_PACKAGE_CD_SOURCE_COMMIT','AGLIT_CONTROLLER_SERVICE_REVISION_BASELINE','AGLIT_RUNTIME_RELEASE_PUBLIC_KEY','AGLIT_BUILD_RUNTIME_RELEASE'])delete env[key];
function rewrite(extra={}){execFileSync(process.execPath,[path.join(source,'packages/desktop-app/scripts/write-build-info.js')],{cwd:source,env:{...env,...extra},stdio:'pipe',timeout:30000});return JSON.parse(fs.readFileSync(manifest));}
 check('old actual writer resets continuous baseline to package default',()=>assert.equal(rewrite().version,base));
 const accepted=m.exports.fixtureVersionEnvironment(source,revision,{version});
 check('existing canonical source helper binds exact admitted baseline version',()=>{assert.equal(accepted.AGLIT_PACKAGE_RELEASE_VERSION,version);assert.equal(accepted.AGLIT_PACKAGE_CD_SOURCE_COMMIT,revision);assert.equal(accepted.AGLIT_GITHUB_RELEASE_PACKAGE,'desktop-app');assert.equal(accepted.AGLIT_GITHUB_RELEASE,'1');});
 check('actual writer retains exact validated original baseline version',()=>{const value=rewrite(accepted);assert.equal(value.version,version);assert.equal(value.gitCommit,revision);});
 check('changed claimed installed version is denied before writer',()=>assert.throws(()=>m.exports.fixtureVersionEnvironment(source,revision,{version:'9.9.9999'}),/differs from original source/));
 check('missing installed version cannot select a new version',()=>assert.throws(()=>m.exports.fixtureVersionEnvironment(source,revision,{}),/differs from original source/));
 check('actual writer rejects manually substituted release version',()=>assert.throws(()=>rewrite({...accepted,AGLIT_PACKAGE_RELEASE_VERSION:'9.9.9999'}),/Command failed/));
 console.log(JSON.stringify({passed,source,revision,baseVersion:base,baselineVersion:version,actualHelper:true,actualManifestWriter:true,assembly:false,signing:false,serviceAdoption:false}));
}finally{fs.rmSync(root,{recursive:true,force:true});}
