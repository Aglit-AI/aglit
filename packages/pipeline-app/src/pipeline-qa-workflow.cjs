'use strict';
const fs=require('node:fs'),path=require('node:path');
const schema=require('./pipeline-qa-workflow.schema.json');
const text=(value,rule)=>typeof value==='string'&&value.trim().length>0&&value.length<=rule.maxLength&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);
function validateQaWorkflow(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==schema.required.slice().sort().join(','))throw Error('Closed feature workflow required');
 for(const [key,rule]of Object.entries(schema.properties)){
  const item=value[key];
  if(rule.const!==undefined&&JSON.stringify(item)!==JSON.stringify(rule.const)||rule.enum&&!rule.enum.includes(item)||rule.type==='string'&&!text(item,rule))throw Error('Invalid feature workflow '+key);
  if(rule.type==='array'&&(!Array.isArray(item)||item.length<rule.minItems||item.length>rule.maxItems||rule.uniqueItems&&new Set(item).size!==item.length||item.some(entry=>rule.items.enum?!rule.items.enum.includes(entry):!text(entry,rule.items))))throw Error('Invalid feature workflow '+key);
 }
 if(value.prompt.trim().split(/\s+/).length>180||!value.prdReferences.some(reference=>/^PRD\.md:\s*\S/.test(reference)))throw Error('Short PRD-linked feature prompt required');
 return value;
}
function readQaWorkflow(root,id,platform){
 if(!schema.properties.id.enum.includes(id))throw Error('Unknown feature workflow');
 const file=path.join(root,'skills/aglit-remote-qa/workflows',id+'.json'),stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16384)throw Error('Bounded frozen workflow source required');
 const value=validateQaWorkflow(JSON.parse(fs.readFileSync(file,'utf8')));
 if(value.id!==id||platform&&!value.platforms.includes(platform))throw Error('Feature workflow platform differs');
 return value;
}
module.exports={validateQaWorkflow,readQaWorkflow};
