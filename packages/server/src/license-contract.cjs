const crypto=require('node:crypto');
// This publisher key is fixed by the release compiler in both Node and Worker.
const publisherPublicKey=__AGLIT_SERVER_LICENSE_PUBLIC_KEY__;
const V1_KEYS='company,expiresAt,licenseId,notBefore,product,publicOrigin,version';
// v2 adds the team edition: paid seats (people, the owner included) and the
// licensed features. v1 keeps its meaning: it only turns off login reporting.
const V2_KEYS='company,edition,expiresAt,features,licenseId,notBefore,product,publicOrigin,seats,version';
const FEATURES=new Set(['teams','sso','scim','audit','policies','pool','billing']);
function verifyEnvelope(value,publicOrigin,now=Math.floor(Date.now()/1000)){
 try{
  if(!value||Object.keys(value).sort().join(',')!=='payload,signature'||! /^[A-Za-z0-9_-]+$/.test(value.payload)||! /^[A-Za-z0-9_-]+$/.test(value.signature))throw Error();
  const bytes=Buffer.from(value.payload,'base64url'),signature=Buffer.from(value.signature,'base64url');
  if(bytes.toString('base64url')!==value.payload||signature.length!==64||!crypto.verify(null,bytes,publisherPublicKey,signature))throw Error();
  const c=JSON.parse(bytes.toString('utf8'));
  const keys=Object.keys(c).sort().join(',');
  if(!(c.version===1&&keys===V1_KEYS)&&!(c.version===2&&keys===V2_KEYS))throw Error();
  if(c.product!=='@aglit-ai/server'||c.publicOrigin!==publicOrigin||typeof c.company!=='string'||!c.company.trim()||c.company.length>200||typeof c.licenseId!=='string'||! /^[A-Za-z0-9_-]{1,100}$/.test(c.licenseId)||!Number.isSafeInteger(c.notBefore)||!Number.isSafeInteger(c.expiresAt)||c.notBefore>now||c.expiresAt<=now||c.expiresAt<=c.notBefore)throw Error();
  if(c.version===1)return {version:1,expiresAt:c.expiresAt};
  if(c.edition!=='ee'||!Number.isSafeInteger(c.seats)||c.seats<1||c.seats>100000||!Array.isArray(c.features)||c.features.length>FEATURES.size||new Set(c.features).size!==c.features.length||c.features.some(f=>!FEATURES.has(f)))throw Error();
  return {version:2,expiresAt:c.expiresAt,edition:'ee',seats:c.seats,features:[...c.features]};
 }catch{throw Error('valid_enterprise_license_required');}
}
module.exports={verifyEnvelope};
