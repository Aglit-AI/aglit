const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {transformSync}=require('esbuild');
const moduleUnderTest={exports:{}};
vm.runInNewContext(transformSync(fs.readFileSync(__dirname+'/streamCollaboration.ts','utf8'),{loader:'ts',format:'cjs'}).code,{module:moduleUnderTest,exports:moduleUnderTest.exports,Date});
const {StreamCollaborationRoom}=moduleUnderTest.exports;
test('idle cursors expire while the viewer remains connected',()=>{
  const room=new StreamCollaborationRoom();let state;
  room.join('viewer','viewer@example.com',value=>state=value);
  room.receive('viewer',{type:'streamPresence',point:{x:0.5,y:0.5}});
  room.expireCursors(Date.now()+6000);
  assert.equal(state.viewers[0].point,null);
  assert.equal(room.hasControl('viewer'),true);
});

test('spectators annotate without taking input control; identities cannot be supplied in packets',()=>{
  const room=new StreamCollaborationRoom();const states={};
  room.join('allen','allen@aglit.ai',s=>states.allen=s);
  room.join('invited','allen+invited@aglit.ai',s=>states.invited=s);
  assert.equal(room.hasControl('allen'),true);assert.equal(room.hasControl('invited'),false);
  room.receive('invited',{type:'streamPresence',email:'spoof@invalid',viewerSessionId:'allen',point:{x:.25,y:.8}});
  room.receive('invited',{type:'streamAnnotate',strokeId:'a',point:{x:.25,y:.8}});
  assert.equal(room.hasControl('invited'),false);
  assert.equal(states.allen.viewers.find(v=>v.id==='invited').email,'allen+invited@aglit.ai');
  assert.equal(states.allen.strokes.length,1);
  room.receive('invited',{type:'takeControl',viewerSessionId:'allen'});
  assert.equal(room.hasControl('allen'),false);assert.equal(room.hasControl('invited'),true);
  room.leave('invited');assert.equal(room.hasControl('allen'),true);
  assert.equal(states.allen.viewers.length,1);assert.equal(states.allen.strokes.length,0);
});

test('rooms isolate targets, reject unbound viewers and invalid points, bound and clear owned annotations',()=>{
  const first=new StreamCollaborationRoom(),other=new StreamCollaborationRoom();let snapshot;
  first.join('a','a@aglit.ai',s=>snapshot=s);other.join('b','b@aglit.ai',()=>{});
  first.receive('b',{type:'takeControl'});assert.equal(first.hasControl('a'),true);
  first.receive('a',{type:'streamAnnotate',strokeId:'bad',point:{x:Infinity,y:.5}});
  assert.equal(snapshot.strokes.length,0);
  for(let i=0;i<30;i++)first.receive('a',{type:'streamAnnotate',strokeId:String(i),point:{x:.2,y:.3}});
  assert.equal(snapshot.strokes.length,20);
  first.receive('a',{type:'streamClear'});assert.equal(snapshot.strokes.length,0);
  assert.equal(other.hasControl('b'),true);
});
