import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
const load=async file=>import('data:text/javascript;base64,'+Buffer.from(stripTypeScriptTypes(fs.readFileSync(new URL(file,import.meta.url),'utf8'))).toString('base64'));
const {parseCustomerHostComputersRequest:parse}=await load('../../host-setup-shared/src/contracts/customer-host-computers.ts');
test('computer IPC rejects caller paths, commands and extra fields',()=>{
 assert.deepEqual(parse({action:'list'}),{action:'list'});
 for(const input of [{action:'create'},{action:'create',profile:'/tmp/x'},{action:'select',computerId:'../original'},{action:'shutdown',computerId:'original',command:'halt'}])assert.throws(()=>parse(input),/Closed computer action/);
});
