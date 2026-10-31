'use strict';
// Pure public projection only. Platform callers must admit frozen native-owned
// registry bytes first. It supplies exclusions, never account/identity authority.
const {createPublicKey}=require('node:crypto');
const schema=require('./customer-guest-public-fleet.schema.json');
function derivePublicFleetExclusions(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>1048576)throw Error('Admitted public registry bytes required');
 const rows=JSON.parse(bytes);
 if(!Array.isArray(rows)||rows.length<1||rows.length>100)throw Error('Actual public registry required');
 const publicKeys=rows.flatMap(row=>{
  if(!row||typeof row!=='object'||Array.isArray(row))throw Error('Actual public registry row required');
  // Metadata-only host registrations have no identity key to exclude.
  if(!Object.hasOwn(row,'deviceIdentity'))return [];
  const text=row.deviceIdentity?.publicKey;
  if(typeof text!=='string'||text.length>16384||!text.startsWith('-----BEGIN PUBLIC KEY-----')||text.includes('PRIVATE KEY'))throw Error('Public RSA registry key required');
  const key=createPublicKey(text);if(key.asymmetricKeyType!=='rsa')throw Error('Public RSA registry key required');
  const pem=key.export({type:'spki',format:'pem'}).toString();
  if(!new RegExp(schema.properties.publicKeys.items.pattern).test(pem)||text.trim()!==pem.trim())throw Error('Canonical public RSA SPKI required');return [pem];
 }).sort();
 if(publicKeys.length<schema.properties.publicKeys.minItems||new Set(publicKeys).size!==publicKeys.length)throw Error('Duplicate registry RSA keys');
 return Buffer.from(JSON.stringify({kind:schema.properties.kind.const,publicKeys})+'\n');
}
module.exports={derivePublicFleetExclusions};
