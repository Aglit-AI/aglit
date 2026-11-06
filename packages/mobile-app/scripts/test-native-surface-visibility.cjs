'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ts=require('typescript');
const file=process.argv[2]||path.join(__dirname,'../App.tsx');
const source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(source.parseDiagnostics.length,0,'App must parse');
let nativeElement,remoteExpression;
function visit(node){
 if(ts.isCallExpression(node)&&ts.isIdentifier(node.expression)&&node.expression.text==='renderSurface'){
  let p=node.parent;while(p&&!ts.isJsxElement(p))p=p.parent;nativeElement=p;
 }
 if(ts.isJsxElement(node)&&node.openingElement.attributes.properties.some(p=>ts.isJsxAttribute(p)&&p.name.getText(source)==='testID'&&p.initializer&&ts.isStringLiteral(p.initializer)&&p.initializer.text==='aglit-mobile-remote-surface')){
  let p=node.parent;while(p&&!ts.isJsxExpression(p))p=p.parent;remoteExpression=p?.expression;
 }
 ts.forEachChild(node,visit);
}
visit(source);
assert.ok(nativeElement,'Find the native login/loading render slot');
assert.ok(remoteExpression,'Find the retained remote document slot');
function execute(expression,scope){
 const result=ts.transpileModule('function render(){return ('+expression.getText(source)+');} render();',{
  compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React,module:ts.ModuleKind.CommonJS},reportDiagnostics:true
 });
 assert.equal(result.diagnostics?.length??0,0);
 return vm.runInNewContext(result.outputText,{
  React:{createElement:(type,props,...children)=>({type,props,children})},View:'View',...scope
 },{timeout:1000});
}
let cases=0;
for(const computerVisible of [false,true])for(const invitationVisible of [false,true])for(const remoteSurfaceVisible of [false,true]){
 let paints=0;
 const element=execute(nativeElement,{computerVisible,invitationVisible,remoteSurfaceVisible,renderSurface(){paints++;return {type:'native-login-or-loading'};}});
 const foregroundOther=computerVisible||invitationVisible||remoteSurfaceVisible;
 assert.equal(paints,foregroundOther?0:1,'Only the foreground native login/loading screen may render: '+JSON.stringify({computerVisible,invitationVisible,remoteSurfaceVisible}));
 assert.equal(element.props.pointerEvents,foregroundOther?'none':'auto');
 assert.equal(element.props.accessibilityElementsHidden,foregroundOther);
 cases++;
}
for(const remoteSurfaceVisible of [false,true]){
 let mounts=0;
 const element=execute(remoteExpression,{
  remoteSurfaceVisible,remoteSurfaceMounted:{current:true},
  renderRemoteSurface(){mounts++;return {type:'existing-remote-chat'};}
 });
 assert.equal(mounts,1,'Switching to native setup retains the existing remote chat document');
 assert.equal(element.props.style.opacity,remoteSurfaceVisible?1:0);
 assert.equal(element.props.pointerEvents,remoteSurfaceVisible?'auto':'none');
 cases++;
}
let mounts=0;
execute(remoteExpression,{remoteSurfaceVisible:false,remoteSurfaceMounted:{current:false},renderRemoteSurface(){mounts++;}});
assert.equal(mounts,0,'Signed-out first launch does not create an unused remote document');
console.log('Passed '+(cases+1)+' native surface visibility and retained-document cases. Signed-device visual acceptance is separate.');
