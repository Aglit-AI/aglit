'use strict';
// Fixed classifications only: provider bodies, paths, env and error stacks may
// contain credentials and must never be copied into Pipeline command logs.
const known=new Map([
  ['Public API release blocked: invalid package CD source commit.','SOURCE_INVALID'],
  ['Public API release blocked: release Git root does not match this checkout.','SOURCE_ROOT_MISMATCH'],
  ['Public API release blocked: admitted source commit differs from checkout HEAD.','SOURCE_MISMATCH'],
  ['Public API release blocked: exact authenticated Pipeline Worker source required.','SOURCE_ADMISSION_MISMATCH'],
  ['Public API release blocked: admitted queue source is not integrated in origin/master.','SOURCE_NOT_INTEGRATED'],
  ['Public API release blocked: manual releases require exact current origin/master.','SOURCE_NOT_CURRENT'],
  ['Public API release blocked: remote master changed during source verification.','SOURCE_CHANGED'],
  ['Pipeline release authorization denied; no upload started','SOURCE_AUTH_DENIED'],
  ['Pipeline release authorization unconfirmed','SOURCE_AUTH_UNCONFIRMED'],
  ['Pipeline release authorization transport unavailable; retained outputs remain protected','SOURCE_AUTH_UNAVAILABLE'],
  ['Unsafe Pipeline release authorization','SOURCE_AUTH_CUSTODY'],
  ['Invalid Pipeline release authorization','SOURCE_AUTH_INVALID'],
  ['Pipeline release job mismatch','SOURCE_AUTH_JOB_MISMATCH'],
  ['Absolute operator configuration directory required','OPERATOR_ROOT_INVALID'],
  ['Admitted pipeline source required','OPERATOR_SOURCE_INVALID'],
  ['Original private pipeline operator configuration unavailable','OPERATOR_CONFIG_UNAVAILABLE'],
  ['Original private pipeline operator configuration invalid','OPERATOR_CONFIG_INVALID'],
  ['Bound pipeline operator configuration root required','OPERATOR_ROOT_REQUIRED'],
  ['Pipeline operator configuration root differs from original machine binding','OPERATOR_ROOT_MISMATCH'],
  ['Private original operator configuration custody unavailable','OPERATOR_ENV_CUSTODY'],
  ['Operator configuration unavailable; credential contents withheld','OPERATOR_ENV_UNAVAILABLE'],
  ['Operator configuration changed','OPERATOR_ENV_CHANGED'],
  ['Public API production evidence is incomplete; preserve the original operation','EVIDENCE_UNCONFIRMED'],
  ['Required provider secret enrollment is incomplete; enroll or rotate credentials separately before code CD','PROVIDER_ENROLLMENT_INCOMPLETE'],
  ['Credential enrollment and rotation must be completed separately from code CD','CODE_CD_ROTATION_FORBIDDEN'],
]);
const phases=new Set([
  'operator-configuration','source-verification','ui-snapshot','operator-environment',
  'publication-preflight','pipeline-authorization','source-reverification','ui-verification','publication-completion',
  'publication-options','publication-snapshot','publication-credential','publication-lease',
  'publication-selection','publication-reconciliation','publication-source-unchanged','publication-intent',
  ...['wrangler.toml','wrangler-notification.toml','wrangler-subdomain-proxy.toml','wrangler-third-party-api.toml'].map(name=>'publish-'+name),
  ...['aglit-public-api','aglit-notification-capabilities','aglit-subdomain-proxy','aglit-3p-api'].flatMap(name=>['provider-active-'+name,'provider-enrollment-'+name]),
]);
function deploymentError(error,phase){
  const message=typeof error?.message==='string'?error.message:'';
  let code=known.get(message);
  if(!code&&message.startsWith('Public API release blocked: release requires a clean source checkout.'))code='SOURCE_DIRTY';
  if(!code&&/^Public API release blocked: Git (?:checkout-root|integrated-head|fetch-integrated-source|checkout-head|checkout-cleanliness|integration-ancestry) (?:timed out|failed \(exit (?:[0-9]+|unavailable)\)) after [0-9]+ ms\.$/.test(message))code=error.gitTimedOut===true?'SOURCE_GIT_TIMEOUT':'SOURCE_GIT_FAILED';
  if(!code&&['ENOENT','EACCES','EPERM','EBUSY','SQLITE_BUSY','ERR_SQLITE_ERROR','DEPLOYER_SECRET_NOT_FOUND','DEPLOYER_KEYCHAIN_FAILED'].includes(error?.code))code=error.code;
  return `[public-api-deployment] phase=${phases.has(phase)?phase:'unknown-phase'} code=${code||'UNCLASSIFIED'}`;
}
module.exports={deploymentError};
