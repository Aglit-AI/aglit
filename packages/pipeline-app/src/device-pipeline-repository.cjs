'use strict';

// Pure canonical Git URL validation and repository identity.
function repositoryUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\x00-\x1f\x7f]/.test(value) || value.startsWith('-')) throw Error('Invalid Git repository URL');
  // Credential-free SSH is preferred. Use the device account's existing SSH
  // identity and known_hosts; never copy credentials or disable host checks.
  if (/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._/-]+(?:\.git)?$/.test(value)) return value;
  const url = new URL(value);
  if (!['ssh:','https:'].includes(url.protocol) || url.password || url.search || url.hash || (url.protocol === 'https:' && url.username) || !/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(url.hostname) || !/^\/[A-Za-z0-9._/-]+$/.test(url.pathname) || /\.\.(?:\/|$)/.test(url.pathname)) throw Error('Repository must use credential-free SSH or HTTPS');
  return value;
}
function repositoryIdentity(value){
  repositoryUrl(value);
  const scp=/^([A-Za-z0-9._-]+)@([A-Za-z0-9.-]+):(.+)$/.exec(value);
  const url=scp?null:new URL(value);
  const host=(scp?scp[2]:url.hostname).toLowerCase();
  const user=scp?scp[1]:(url.username||'git');
  const pathname=(scp?scp[3]:url.pathname).replace(/^\/+|\/+$/g,'').replace(/\.git$/i,'');
  if(host==='github.com')return 'github.com/'+pathname.toLowerCase();
  return (scp||url.protocol==='ssh:'?'ssh:'+user+'@'+host+':'+(url?.port||'22'):'https:'+host+':'+(url.port||'443'))+'/'+pathname;
}

function pipelineDefinitionIdentity(url, configPath) {
  // This source move keeps the same Store job, native grants and run history.
  if(configPath==='packages/desktop-app/store/.aglit/pipelines.yaml'&&repositoryIdentity(url)==='github.com/aglit-ai/monorepo')
    return 'packages/host-app/.aglit/pipelines.yaml';
  return configPath;
}

module.exports={validateRepositoryUrl:repositoryUrl,repositoryIdentity,pipelineDefinitionIdentity};
