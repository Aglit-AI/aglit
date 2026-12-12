'use strict';
// Package selection only. Store identifiers grant no device or SDK authority.
const {fields}=require('../../../scripts/deploy/github-package-contract.cjs');
const schema=require('../schema/windows-store-identity.schema.json');
const UNSIGNED_TEST_OID='OID.2.25.311729368913984317654407730594956997722=1';
function parseIdentity(value){
 if(!fields(value,schema)||value.packageFamilyName.split('_')[0]!==value.identityName)throw Error('Exact Microsoft Store package identity required');
 return Object.freeze({...value});
}
function options(identity,mode){
 const value=parseIdentity(identity);
 if(mode!=='local-test')throw Error('Only local development packaging is supported');
 return {applicationId:'Aglit',identityName:value.identityName+'.Development',
  publisher:value.publisher+', '+UNSIGNED_TEST_OID,
  publisherDisplayName:value.publisherDisplayName,displayName:'Aglit Mini Computer Development',
  customManifestPath:'AppxManifest.xml',backgroundColor:'transparent',languages:['en-US'],minVersion:'10.0.22000.0',maxVersionTested:'10.0.26100.0',
  capabilities:['runFullTrust'],addAutoLaunchExtension:false,setBuildNumber:false,
  artifactName:'Aglit.${version}-windows-x64-development.appx'};
}
module.exports={parseIdentity,options};
