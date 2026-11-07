'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {auditTar}=require('./audit-package.cjs');
const privacy=require('../../../scripts/deploy/release-privacy-policy.cjs');
const {assertPublicHostBytes}=require('../../../scripts/deploy/host-release-privacy.cjs');
function safePublicExamples(text) {
  // Public documentation/namespace syntax, not operator values. The original
  // bytes are always checked against the private-identity policy first.
  return text.replaceAll('/REDACTED PRIVATE KEY/g','PUBLIC_PEM_DELIMITER_REGEX')
    .replaceAll('.replace(/-----BEGIN PRIVATE KEY-----/,"")','.replace(PUBLIC_PEM_BEGIN_REGEX,"")')
    .replace(/\/users\/(?:me|auth|oauth)\//g,'PUBLIC_ACCOUNT_ROUTE/')
    .replace(/aglit-workspace:\/\/preview\/home\/[^/\s"']+\/<project>\/index\.html/g,'PUBLIC_VIRTUAL_WORKSPACE_EXAMPLE')
    .replaceAll('https://www.tiktok.com/@aglit.ai','PUBLIC_SOCIAL_URL')
    .replaceAll('dotenv://:allen@aglit.ai/vault/.env.vault?environment=development','PUBLIC_LIBRARY_HELP')
    .replaceAll('dotenv://:allen@aglit.ai/vault/.env.vault?environment=development','PUBLIC_LIBRARY_HELP')
    .replaceAll('*@company.com','PUBLIC_WILDCARD_EXAMPLE')
    .replaceAll("allen@aglit.ai",'PUBLIC_GENERIC_PLACEHOLDER')
    .replace(/x_\$\{[A-Za-z_$][A-Za-z0-9_$]*\}@users\.x\.aglit\.local/g,'PUBLIC_SYNTHETIC_ID')
    .replace(/x-\$\{[A-Za-z_$][A-Za-z0-9_$]*\}@x\.aglit\.ai/g,'PUBLIC_SYNTHETIC_ID')
    .replace(/[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]{1,128}@(?:[A-Za-z0-9.-]+\.)?(?:example\.(?:com|net|org)|invalid|test)\b/g,'PUBLIC_RESERVED_EXAMPLE');
}
function auditPublicationTar(file,{sourceRoot=path.resolve(__dirname,'../../..')}={}) {
  auditTar(file);
  const source=fs.readFileSync(path.join(sourceRoot,'packages/public-api/src/worker/review-login-accounts.ts'),'utf8');
  if (/export const (?:APP_REVIEW_LOGIN_EMAIL|NO_DEVICE_REVIEW_LOGIN_EMAIL|REVIEW_LOGIN_CODE)\s*=/.test(source)) {
    throw Error('Hardcoded hosted review data is forbidden');
  }
  const retired=path.join(require('node:os').homedir(),'.aglit-ai/pipelines/server-staging-npm/retired-review-values.private.json');
  const review=JSON.parse(fs.readFileSync(retired,'utf8'));
  if(!Array.isArray(review)||review.length!==3||review.some(value=>typeof value!=='string'||!value))throw Error('Retired review-data privacy guard is unavailable');
  const members=execFileSync('/usr/bin/tar',['-tzf',file],{encoding:'utf8'}).trim().split('\n');
  for(const member of members){
    console.log('Publication audit inspecting '+member);
    const bytes=execFileSync('/usr/bin/tar',['-xOzf',file,member],{maxBuffer:128*1024*1024});
    privacy.assertPrivateIdentityAbsent(bytes);
    const text=bytes.toString('utf8'),decoded=text.replace(/\\(?:u00|x)([a-f0-9]{2})/gi,(_,v)=>String.fromCharCode(parseInt(v,16)));
    privacy.assertPrivateIdentityAbsent(decoded);
    for(const value of review)for(const encoding of ['utf8','base64','hex']){
      const forbidden=encoding==='utf8'?value:Buffer.from(value).toString(encoding);
      if(text.includes(forbidden)||decoded.includes(forbidden))throw Error('Publication rejected hosted review data in '+member);
    }
    let view=safePublicExamples(decoded);
    if(member==='package/dist/THIRD_PARTY_NOTICES.txt'){
      // Required upstream attribution is generated from dependency licenses;
      // private identities and every non-email privacy rule still apply.
      view=view.replace(/[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]{1,128}@[A-Za-z0-9.-]+/g,'PUBLIC_UPSTREAM_ATTRIBUTION');
    }
    try{assertPublicHostBytes(Buffer.from(view));}catch(e){throw Error('Publication privacy rejected '+member+' ('+String(e.message).split(': ').pop()+'); values withheld');}
  }
  console.log('Publication identity, review-data, email, credential, path and network checks passed.');
}
module.exports={auditPublicationTar};
if(require.main===module)try{if(process.argv.length!==3)throw Error('Pass the exact server archive');auditPublicationTar(path.resolve(process.argv[2]));}catch(e){console.error(e.message);process.exitCode=1;}
