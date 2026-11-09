'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const fs=require('node:fs'),os=require('node:os');
const isolated=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-web-cli-'));
test.after(()=>fs.rmSync(isolated,{recursive:true,force:true}));
const env=()=>Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('AGLIT_')));
function run(bin,args,extra={}){return spawnSync(process.execPath,[path.join(root,'bin',bin),...args],{env:{...env(),HOME:isolated,...extra},encoding:'utf8',timeout:15000});}
test('aglit-dev executes real CLI help including web and SSH without a fingerprint',()=>{
 const result=run('aglit-dev.cjs',['--help']);
 assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/aglit web/);
 assert.match(result.stdout,/aglit ssh DEVICE_ID \[--command COMMAND\]/);assert.doesNotMatch(result.stdout,/ssh DEVICE_ID --fingerprint/);
});
test('Dev launcher rejects environment switching before accessing another profile',()=>{
 for(const args of [['--environment','production','web'],['--environment','staging','web']]){
  const result=run('aglit-dev.cjs',args);assert.equal(result.status,1);assert.match(result.stderr,/Invalid command or environment/);
 }
 const result=run('aglit-dev.cjs',['web'],{AGLIT_CLI_ENVIRONMENT:'staging'});
 assert.equal(result.status,1);assert.match(result.stderr,/cannot adopt another/);
});
test('web rejects server overrides and SSH no longer accepts manual fingerprint',()=>{
 for(const [command,args] of [['web',['--server','https://example.com']],['ssh',['test-device','--fingerprint','a'.repeat(64)]]]){
  const result=run('aglit.cjs',[command,...args]);
  assert.equal(result.status,1);assert.match(result.stderr,/Invalid command or options/);
 }
});
