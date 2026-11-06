const crypto=require('node:crypto');
// This publisher key is fixed by the release compiler in both Node and Worker.
const publisherPublicKey=__AGLIT_SERVER_LICENSE_PUBLIC_KEY__;
function verifyEnvelope(value,publicOrigin,now=Math.floor(Date.now()/1000)){
 try{
  if(!value||Object.keys(value).sort().join(',')!=='payload,signature'||! /^[A-Za-z0-9_-]+$/.test(value.payload)||! /^[A-Za-z0-9_-]+$/.test(value.signature))throw Error();
  const bytes=Buffer.from(value.payload,'base64url'),signature=Buffer.from(value.signature,'base64url');
  if(bytes.toString('base64url')!==value.payload||signature.length!==64||!crypto.verify(null,bytes,publisherPublicKey,signature))throw Error();
  const c=JSON.parse(bytes.toString('utf8'));
  if(Object.keys(c).sort().join(',')!=='company,expiresAt,licenseId,notBefore,product,publicOrigin,version'||c.version!==1||c.product!=='@aglit-ai/server'||c.publicOrigin!==publicOrigin||typeof c.company!=='string'||!c.company.trim()||c.company.length>200||typeof c.licenseId!=='string'||! /^[A-Za-z0-9_-]{1,100}$/.test(c.licenseId)||!Number.isSafeInteger(c.notBefore)||!Number.isSafeInteger(c.expiresAt)||c.notBefore>now||c.expiresAt<=now||c.expiresAt<=c.notBefore)throw Error();
  return {expiresAt:c.expiresAt};
 }catch{throw Error('valid_enterprise_license_required');}
}
module.exports={verifyEnvelope};
