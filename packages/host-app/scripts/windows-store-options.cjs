'use strict';
// Package selection only. Store identifiers grant no device or SDK authority.
const {fields}=require('../../../scripts/deploy/github-package-contract.cjs');
const schema=require('../schema/windows-store-identity.schema.json');
const UNSIGNED_TEST_OID='OID.2.25.311729368913984317654407730594956997722=1';
function parseIdentity(value){
 if(!fields(value,schema)||value.packageFamilyName.split('_')[0]!==value.identityName)throw Error('Exact Microsoft Store package identity required');
 return Object.freeze({...value});
}
function options(identity,mode='store'){
 const value=parseIdentity(identity);
 if(!['store','local-test'].includes(mode))throw Error('Use store or local-test Windows packaging');
 return {applicationId:'Aglit',identityName:value.identityName+(mode==='local-test'?'.Development':''),
  publisher:value.publisher+(mode==='local-test'?', '+UNSIGNED_TEST_OID:''),
  publisherDisplayName:value.publisherDisplayName,displayName:'Aglit Mini Computer'+(mode==='local-test'?' Development':''),
  customManifestPath:'AppxManifest.xml',backgroundColor:'transparent',languages:['en-US'],minVersion:'10.0.22000.0',maxVersionTested:'10.0.26100.0',
  capabilities:['runFullTrust','allowElevation'],addAutoLaunchExtension:false,setBuildNumber:false,
  artifactName:'Aglit.'+'$'+'{version}-windows-x64'+(mode==='local-test'?'-development':'')+'.appx'};
}
module.exports={parseIdentity,options};
