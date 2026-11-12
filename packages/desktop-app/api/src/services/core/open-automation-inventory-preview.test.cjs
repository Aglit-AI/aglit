const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const Module=require('node:module');
const {transformSync}=require('esbuild');
const filename=path.join(__dirname,'open-automation-inventory-preview.ts');
const compiled=new Module(filename,module);compiled.filename=filename;compiled.paths=module.paths;
compiled._compile(transformSync(fs.readFileSync(filename,'utf8'),{loader:'ts',format:'cjs',target:'node20'}).code,filename);
const {openAutomationInventoryPreview:preview}=compiled.exports;
const call=(backend,tool,text)=>({backend,tool,result:{content:[{type:'text',text}]}});
test('app discovery shows actual app names and running state',()=>{
  const summary=preview(call('open-computer-use','list_apps','Chrome — com.google.Chrome [running, uses=8]\nNotes -- com.apple.Notes [last-used=2026-11-11]'));
  assert.equal(summary,'Applications (2)\n• Chrome · Running\n• Notes');
  assert.ok(!summary.includes('com.google'));
});
test('tab discovery uses titles without leaking URL query strings or routing IDs',()=>{
  const summary=preview(call('open-browser-use','getUserTabs',JSON.stringify([{id:7,title:'Pipelines',url:'https://example.test/?token=private'}])));
  assert.equal(summary,'Browser tabs (1)\n• Pipelines');
  assert.ok(!summary.includes('private'));
});
test('arbitrary native outputs are never copied into a result card',()=>{
  assert.equal(preview(call('open-computer-use','get_app_state','AX secret value')),undefined);
  assert.equal(preview(call('open-browser-use','executeCdp','private form data')),undefined);
});
test('empty inventories remain meaningful results',()=>{
  assert.equal(preview(call('open-browser-use','getTabs','[]')),'Browser tabs (0)\nNo visible entries');
});
