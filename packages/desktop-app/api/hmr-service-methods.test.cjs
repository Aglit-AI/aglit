require('tsx/cjs');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createServiceMethodBoundary}=require('./hmr-service-methods.ts');

test('method update preserves original instance, constructor token, fields and static stores',()=>{
 class Original { static locks=new Map(); constructor(){this.count=4;} value(){return this.count;} lock(){Original.locks.set('original',true);} }
 class Candidate { static locks=new Map(); constructor(){this.count=4;} value(){return this.count+1;} lock(){Candidate.locks.set('changed',true);} added(){return 'added';} }
 const instance=new Original(),oldLocks=Original.locks,boundary=createServiceMethodBoundary(Original);
 const publish=boundary.prepare(Candidate);
 assert.equal(instance.value(),4);publish();instance.lock();
 assert.equal(instance.value(),5);assert.equal(instance.added(),'added');assert.equal(instance.constructor,Original);
 assert.equal(instance.count,4);assert.equal(Original.locks,oldLocks);assert.equal(oldLocks.get('changed'),true);
});

test('in-flight method keeps its generation across await and nested calls',async()=>{
 let release;const waiting=new Promise(resolve=>{release=resolve;});
 class Original {constructor(){this.count=4;} value(){return 'old';} async run(){await waiting;return this.value();}}
 class Candidate {constructor(){this.count=4;} value(){return 'new';} async run(){await waiting;return this.value();}}
 const instance=new Original(),boundary=createServiceMethodBoundary(Original),before=instance.run();
 boundary.prepare(Candidate)();release();assert.equal(await before,'old');assert.equal(await instance.run(),'new');
});

test('constructor/state changes reject without publishing or disposing the original',()=>{
 class Original {constructor(){this.count=4;} value(){return this.count;}}
 class Candidate {constructor(){this.count=5;} value(){return 'new';}}
 const instance=new Original(),boundary=createServiceMethodBoundary(Original);
 assert.throws(()=>boundary.prepare(Candidate),/layout changed/);assert.equal(instance.value(),4);
});

test('a prepared but unpublished candidate leaves every existing caller unchanged',()=>{
 class Original {constructor(){this.count=4;} value(){return 'old';}}
 class Candidate {constructor(){this.count=4;} value(){return 'new';}}
 const instance=new Original(),boundary=createServiceMethodBoundary(Original),retainedCall=instance.value;
 boundary.prepare(Candidate);assert.equal(retainedCall.call(instance),'old');
});

test('related service calls retain one cohort across an asynchronous handoff',async()=>{
 let release;const waiting=new Promise(resolve=>{release=resolve;});
 class Peer {constructor(){this.count=4;} value(){return 'old-peer';}}
 const peer=new Peer();
 class Original {constructor(){this.count=4;} async run(){await waiting;return peer.value();}}
 class NewPeer {constructor(){this.count=4;} value(){return 'new-peer';}}
 class Candidate {constructor(){this.count=4;} async run(){await waiting;return peer.value();}}
 const peerBoundary=createServiceMethodBoundary(Peer),boundary=createServiceMethodBoundary(Original),instance=new Original();
 const before=instance.run(),publishPeer=peerBoundary.prepare(NewPeer),publish=boundary.prepare(Candidate);
 publishPeer();publish();release();assert.equal(await before,'old-peer');assert.equal(await instance.run(),'new-peer');
});
