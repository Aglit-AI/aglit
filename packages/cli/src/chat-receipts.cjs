'use strict';
const {DatabaseSync}=require('node:sqlite');
const {createHash}=require('node:crypto');
const path=require('node:path');
// The destination owns admission. Keep only a digest and non-content receipt,
// never replay across a dropped connection or an ambiguous process exit.
function record(config,employeeId,requestId,body,receipt) {
  const db=new DatabaseSync(path.join(path.dirname(path.dirname(config)),'cli-chat-receipts.sqlite'));
  try{
    db.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS sends(employee TEXT, request TEXT, fingerprint TEXT NOT NULL, receipt TEXT, created INTEGER NOT NULL, PRIMARY KEY(employee,request))');
    const digest=body&&createHash('sha256').update(JSON.stringify(body)).digest('hex');
    if(receipt){
      const result=db.prepare('UPDATE sends SET receipt=? WHERE employee=? AND request=? AND fingerprint=? AND receipt IS NULL')
        .run(JSON.stringify(receipt),employeeId,requestId,digest);
      if(!result.changes)throw Error('Chat accepted but receipt was not persisted. Inspect the original chat.');
      return receipt;
    }
    if(body&&db.prepare('INSERT OR IGNORE INTO sends VALUES(?,?,?,NULL,?)').run(employeeId,requestId,digest,Date.now()).changes)return null;
    const row=db.prepare('SELECT fingerprint,receipt,created FROM sends WHERE employee=? AND request=?').get(employeeId,requestId);
    if(body&&row.fingerprint!==digest)throw Error('Request ID already identifies different input');
    if(row?.receipt)return {...JSON.parse(row.receipt),replayed:true};
    if(body)throw Error('Unconfirmed request '+requestId+'. Inspect the original chat. No message was resent.');
    return {employeeId,requestId,delivery:row?'unconfirmed':'unknown',created:row?.created};
  }finally{db.close();}
}
module.exports={record};

