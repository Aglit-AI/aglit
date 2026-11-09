const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const source=fs.readFileSync(path.join(__dirname,'remote-api-access-security-middleware.ts'),'utf8'),ast=ts.createSourceFile('security.ts',source,ts.ScriptTarget.Latest,true);let condition;
function visit(node){if(ts.isIfStatement(node)&&node.expression.getText(ast).startsWith("mode === 'remote'")&&node.thenStatement.getText(ast).includes('localOwnerEmail = await resolveLocalAttentionOwner'))condition=node.expression.getText(ast);ts.forEachChild(node,visit);}visit(ast);assert.ok(condition);
const needsOwner=(path,mode='remote')=>vm.runInNewContext(condition,{mode,normalizedSecurityPath:path,viewedUpdateMatch:null,isAgentSettingsOwnerRequest:false});
test('voice offer and stop resolve the existing original owner for canonical attention checks',()=>{
 assert.equal(needsOwner('/chats/original/voice/offer'),true);assert.equal(needsOwner('/chats/original/voice/stop'),true);
});
test('unrelated paths and non-viewer security modes gain no owner fallback',()=>{
 assert.equal(needsOwner('/chats/original/voice/unknown'),false);assert.equal(needsOwner('/tools/execute'),false);assert.equal(needsOwner('/chats/original/voice/offer','mcp'),false);
});
