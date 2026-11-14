const {test}=require('node:test');
const assert=require('node:assert/strict');
const {modelAccountKey}=require('./model-account-identity.cjs');
const {flattenModelConnections}=require('./model-connections.cjs');
const jwt=claims=>'header.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.signature';
const auth=(sub,workspace='workspace',extra={})=>({tokens:{account_id:workspace,id_token:jwt({iss:'https://auth.openai.com',sub,...extra})}});
test('same provider identity is stable across token refresh; owner and workspace stay distinct',()=>{
 const key=modelAccountKey('owner','codex',auth('user'));
 assert.match(key,/^[a-f0-9]{64}$/);
 assert.equal(key,modelAccountKey('owner','codex',auth('user','workspace',{exp:9999})));
 assert.notEqual(key,modelAccountKey('other','codex',auth('user')));
 assert.notEqual(key,modelAccountKey('owner','codex',auth('user','other')));
 assert.notEqual(key,modelAccountKey('owner','codex',auth('another-user')));
 assert.equal(modelAccountKey('owner','codex',{email:'same@example.com'}),undefined);
 assert.equal(modelAccountKey('owner','codex',{OPENAI_API_KEY:'secret',...auth('user')}),undefined);
});
const model={id:'model',name:'Model',provider:'codex'};
const row=(id,kind,key,available=true,models=[model])=>({id,kind,account_key:key,name:'Account',available,models});
test('copies collapse to a stable account and prefer an available local route',()=>{
 const key='a'.repeat(64),local=row('local:a','local',key),remote={...row('remote:b:a','remote',key),device_id:'b',source_connection_id:'local:copy'};
 const grouped=flattenModelConnections([remote,local]);
 assert.equal(grouped.length,1);assert.equal(grouped[0].id,'account:'+key);
 assert.equal(grouped[0].routing_connection_id,'local:a');
 local.available=false;
 const fallback=flattenModelConnections([local,remote])[0];
 assert.equal(fallback.id,grouped[0].id);assert.equal(fallback.routing_connection_id,remote.id);
 assert.equal(flattenModelConnections([local,{...remote,available:false}])[0].available,false);
 assert.equal(flattenModelConnections([local])[0].connection_ids.includes(remote.id),false);
});
test('routing respects model availability and never merges unknown accounts by display name',()=>{
 const key='b'.repeat(64);
 const rows=[row('local:a','local',key,true,[{...model,id:'other'}]),{...row('remote:b:a','remote',key),source_connection_id:'local:a',device_id:'b'}];
 assert.equal(flattenModelConnections(rows,'model')[0].routing_connection_id,'remote:b:a');
 assert.equal(flattenModelConnections([row('local:a','local'),row('local:b','local')]).length,2);
 assert.equal(flattenModelConnections([row('local:a','local',key),row('local:b','local','c'.repeat(64))]).length,2);
});
