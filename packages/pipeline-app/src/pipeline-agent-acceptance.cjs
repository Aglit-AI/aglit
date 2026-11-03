'use strict';
const schema=require('./pipeline-agent-acceptance.schema.json');
const closed=(value,rule)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===rule.required.slice().sort().join(',');
const text=(value,max)=>typeof value==='string'&&value.trim().length>0&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value);
// Task success proves execution closure. This separately admits the canary outcome.
function admitAgentAcceptance(policy,receipt,sourceCommit,context){
 if(policy?.target==='iris'){
  if(receipt?.status!=='succeeded'||receipt.closureConfirmed!==true)return receipt;
  try{if(receipt.result?.truncated||typeof receipt.result?.message!=='string'||receipt.result.message.length>32768)throw Error();require('../../../scripts/deploy/cli-device-acceptance.cjs').admitReport(JSON.parse(receipt.result.message),context);return receipt;}catch{const {exitCode,executionStarted,...blocked}=receipt;return {...blocked,status:'waiting',error:'Blocked: original Iris native CLI lifecycle proof is missing or differs from this candidate'};}
 }
 if(!policy||receipt?.status!=='succeeded'||receipt.closureConfirmed!==true)return receipt;
 let reason='Canary acceptance report is missing, invalid, or differs from this frozen run';
 try{
  if(!receipt.result||receipt.result.truncated||typeof receipt.result.message!=='string'||receipt.result.message.length>32768)throw Error();
  const report=JSON.parse(receipt.result.message),properties=schema.properties,rule=properties.cases.items;
  if(!closed(report,schema)||report.kind!==properties.kind.const||report.sourceCommit!==sourceCommit||report.target!==policy.target||!properties.target.enum.includes(report.target)||
    !text(report.expectedVersion,128)||!text(report.installedVersion,128)||!Array.isArray(report.cases)||report.cases.length!==properties.cases.minItems)throw Error();
  const seen=new Set();
  for(const item of report.cases){
   if(!closed(item,rule)||!rule.properties.id.enum.includes(item.id)||seen.has(item.id)||!rule.properties.status.enum.includes(item.status)||!Array.isArray(item.evidence)||item.evidence.length>8||item.evidence.some(value=>!text(value,2048)))throw Error();
   seen.add(item.id);
  }
  if(report.installedVersion!==report.expectedVersion)reason='Canary installed version differs from the admitted candidate';
  else{
   const failures=report.cases.filter(item=>item.status!=='passed'||item.evidence.length===0);
   if(!failures.length)return receipt;
   reason='Canary acceptance did not pass: '+failures.map(item=>item.id+' ('+(item.status==='passed'?'missing evidence':item.status)+')').join(', ');
  }
 }catch{/* Invalid or partial output cannot promote a candidate. */}
 return {...receipt,status:'failed',error:reason,log:(receipt.log?String(receipt.log)+'\n':'')+reason};
}
module.exports={admitAgentAcceptance};
