'use strict';
// Shared, dependency-free contract. YAML is decoded only at the source boundary.
const id = /^[a-z0-9][a-z0-9-]{0,63}$/;
const script = /^[a-z0-9][a-z0-9:-]{0,127}$/;
function object(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) throw Error('Invalid pipeline ' + label);
}
function text(value, maximum, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /[\x00-\x1f\x7f]/.test(value)) throw Error('Invalid pipeline ' + label);
}
function parsePipelineConfig(value) {
  const legacy = value?.version === 1;
  const shared = ['version', 'name', 'description', 'watch', 'stages'];
  object(value, legacy ? [...shared, 'selfUpdate', 'cache', 'inputs', 'sources', 'repair'] : shared, 'configuration');
  if (!legacy && value.version !== 2) throw Error('Unsupported pipeline config version');
  text(value.name, 160, 'name');
  if(value.selfUpdate!==undefined&&typeof value.selfUpdate!=='boolean')throw Error('Invalid pipeline self-update policy');
  if(value.repair!==undefined){object(value.repair,['enabled','notify'],'repair policy');if(Object.values(value.repair).some(item=>typeof item!=='boolean'))throw Error('Invalid pipeline repair policy');}
  if (value.description !== undefined) text(value.description, 2000, 'description');
  if (legacy) {
    object(value.cache, ['directory'], 'cache');
    text(value.cache.directory, 1024, 'cache directory');
  }
  if (value.inputs !== undefined && (!Array.isArray(value.inputs) || value.inputs.length > 128 ||
      value.inputs.some(input => typeof input !== 'string' || !input || input.length > 1024 || !/^[A-Za-z0-9._/*?{}-]+$/.test(input) || input.startsWith('/')))) throw Error('Invalid pipeline inputs');
  if (value.watch !== undefined) {
    if (!Array.isArray(value.watch) || !value.watch.length || value.watch.length > 128 ||
        new Set(value.watch).size !== value.watch.length || value.watch.some(input => typeof input !== 'string' || input.length > 1024 ||
          !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(input) || input.split('/').some(part => part === '.' || part === '..'))) throw Error('Invalid pipeline watch paths');
  }
  if (value.sources !== undefined) {
    if (!value.sources || typeof value.sources !== 'object' || Array.isArray(value.sources))
      throw Error('Invalid pipeline package sources');
    const sources = Object.entries(value.sources);
    if (!sources.length || sources.length > 16 ||
        sources.some(([name, directory]) => !id.test(name) || typeof directory !== 'string' ||
          directory.length > 1024 || !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(directory) ||
          directory.split('/').some(part => part === '.' || part === '..')))
      throw Error('Invalid pipeline package sources');
  }
  let commands = 0, branches = 0;
  const keys = new Set(),candidateCommands=new Set();
  function command(item, workflow, scope) {
    const routing = legacy ? ['source', 'runner'] : ['workingDirectory', 'employeeId'];
    const common = ['id', 'name', 'command', 'retry', ...routing];
    object(item, workflow ? [...common, 'agent', 'agentModel', 'acceptance']
      : [...common, ...(!legacy ? ['agent', 'agentModel', 'acceptance'] : []), 'url', 'text', 'metadata', 'workflows', 'enabledByDefault', 'needs', 'manualApproval'], workflow ? 'workflow' : 'stage');
    if (!id.test(item.id || '') || (workflow || !legacy ? Number(Object.hasOwn(item,'command')) + Number(Object.hasOwn(item,'agent')) !== 1 : !Object.hasOwn(item,'command'))) throw Error('Pipeline commands require an id and exactly one execution kind');
    if (item.command !== undefined) {
      if (legacy && (typeof item.command !== 'string' || !script.test(item.command))) throw Error('Invalid pipeline package script');
      if (!legacy) text(item.command, 4096, 'shell command');
    }
    if (item.workingDirectory !== undefined && (typeof item.workingDirectory !== 'string' ||
        item.workingDirectory.length > 1024 ||
        !/^(?:\.|[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)$/.test(item.workingDirectory) ||
        item.workingDirectory !== '.' && item.workingDirectory.split('/').some(part => ['.','..','.git','node_modules'].includes(part))))
      throw Error('Pipeline working directory must be relative to the repository root');
    if (item.employeeId !== undefined && (typeof item.employeeId !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(item.employeeId))) throw Error('Invalid pipeline runner employee');
    if (item.source !== undefined && (typeof item.source !== 'string' ||
        (!item.command && item.acceptance?.target !== 'cli') ||
        !value.sources || !Object.hasOwn(value.sources, item.source)))
      throw Error('Pipeline command requires a declared package source');
    if (item.agent !== undefined && (typeof item.agent !== 'string' || !item.agent.trim() || item.agent.length > 16000 || item.agent.includes('\0'))) throw Error('Invalid pipeline agent instruction');
    if(item.agentModel!==undefined){
      object(item.agentModel,['provider','model','reasoningEffort'],'workflow model');
      const selected=item.agentModel;
      if(!item.agent||!['aglit','claude','codex','gemini','grok','qwen','copilot','ollama','custom'].includes(selected.provider)||
        typeof selected.model!=='string'||selected.model.length>160||!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(selected.model)||
        !['low','medium','high','xhigh'].includes(selected.reasoningEffort))throw Error('Invalid pipeline workflow model');
    }
    if(item.acceptance!==undefined){
      const policy=item.acceptance;
      object(policy,policy?.target==='cli'?['target']:['target','feature','candidate'],'agent acceptance');
      if(!item.agent||!['mac','windows','ios','android','cli'].includes(policy.target))throw Error('Invalid pipeline agent acceptance');
      if(policy.target!=='cli'){
        if(!require('../src/pipeline-agent-acceptance.schema.json').properties.cases.items.properties.id.enum.includes(policy.feature)||typeof policy.candidate!=='string'||!id.test(policy.candidate)||!candidateCommands.has(scope+'/'+policy.candidate))throw Error('Acceptance requires one feature and an earlier native candidate command in the same branch');
        if(policy.feature==='apple-login'&&policy.target!=='ios'||policy.feature==='agent-settings'&&!['mac','windows'].includes(policy.target))throw Error('QA feature is unsupported on this native target');
      }
    }
    if (item.retry !== undefined && !['manual','automatic'].includes(item.retry)) throw Error('Invalid pipeline retry policy');
    if (item.enabledByDefault !== undefined && typeof item.enabledByDefault !== 'boolean') throw Error('Invalid pipeline initial gate');
    if (item.manualApproval !== undefined && typeof item.manualApproval !== 'boolean') throw Error('Invalid pipeline manual approval');
    const key = scope + '/' + item.id;
    if(item.needs!==undefined&&(!Array.isArray(item.needs)||!item.needs.length||item.needs.length>32||new Set(item.needs).size!==item.needs.length||item.needs.some(dependency=>typeof dependency!=='string'||!id.test(dependency)||!keys.has(scope+'/'+dependency))||item.enabledByDefault!==false||item.workflows?.length))throw Error('Optional terminal stage requires only earlier dependencies in the same branch and an initially disabled gate');
    if (keys.has(key) || ++commands > 128) throw Error('Duplicate or oversized pipeline command plan');
    keys.add(key);
    if(item.command)candidateCommands.add(key);
    if (item.name !== undefined) text(item.name, 160, 'stage name');
    if (item.text !== undefined) text(item.text, 2048, 'stage text');
    if (item.url !== undefined) {
      text(item.url, 2048, 'stage URL');
      const url = new URL(item.url);
      if (url.protocol !== 'https:' || url.username || url.password) throw Error('Pipeline stage URLs require HTTPS without credentials');
    }
    if (item.metadata !== undefined) {
      if (!Array.isArray(item.metadata) || item.metadata.length > 16) throw Error('Invalid pipeline stage metadata');
      for (const detail of item.metadata) {
        object(detail, ['label','text','url'], 'stage metadata');
        text(detail.label, 160, 'metadata label');
        if (detail.text === undefined && detail.url === undefined) throw Error('Pipeline metadata requires text or a URL');
        if (detail.text !== undefined) text(detail.text, 2048, 'metadata text');
        if (detail.url !== undefined) {
          text(detail.url, 2048, 'metadata URL');
          const url = new URL(detail.url);
          if (url.protocol !== 'https:' || url.username || url.password) throw Error('Pipeline metadata URLs require HTTPS without credentials');
        }
      }
    }
    if (item.runner !== undefined) {
      object(item.runner, ['platform','employeeId'], 'runner');
      if (!['darwin','win32','linux'].includes(item.runner.platform)) throw Error('Invalid pipeline runner platform');
      if (item.runner.employeeId !== undefined && (typeof item.runner.employeeId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(item.runner.employeeId))) throw Error('Invalid pipeline runner employee');
    }
    if (item.workflows !== undefined) {
      if (!Array.isArray(item.workflows) || item.workflows.length > 16) throw Error('Invalid pipeline workflows');
      for (const child of item.workflows) command(child, true, scope);
    }
  }
  function sequence(items, scope, depth) {
    if (!Array.isArray(items) || !items.length || items.length > 32 || depth > 8) throw Error('Invalid pipeline sequence');
    for (const [index,item] of items.entries()) {
      if(item?.needs!==undefined&&index!==items.length-1)throw Error('An optional dependency stage must be last in its sequence');
      if (item && Object.hasOwn(item, 'parallel')) {
        object(item, ['parallel'], 'parallel group');
        const group = item.parallel;
        if (!group || typeof group !== 'object' || Array.isArray(group) || Object.keys(group).length < 2 || Object.keys(group).length > 16) throw Error('Parallel requires at least two named branches');
        for (const [name, children] of Object.entries(group)) {
          if (!id.test(name) || ++branches > 32) throw Error('Invalid pipeline branch');
          sequence(children, scope ? scope + '/' + name : name, depth + 1);
        }
      } else command(item, false, scope);
    }
  }
  sequence(value.stages, '', 0);
  // Clone so a caller cannot mutate a validated persisted plan through aliases.
  return JSON.parse(JSON.stringify(legacy ? {...value,selfUpdate:value.selfUpdate ?? true,repair:{enabled:value.repair?.enabled ?? true,notify:value.repair?.notify ?? true}} : value));
}
/** Lists are sequential, named parallel members split, following entries join.
 * Same-stage workflows fork after their stage and all join before the next stage. */
function compilePipelineConfig(input) {
  const config = parsePipelineConfig(input), nodes = [];
  const commandFields = item => {
    if (!item.command || config.version === 1) return {command:item.command};
    // The exact pnpm form keeps the existing script hash, specialized publisher
    // authorization and bundled pnpm execution for Aglit's existing packages.
    const script = /^pnpm run ([a-z0-9][a-z0-9:-]{0,127})$/.exec(item.command);
    if (script) return {command:script[1]};
    return {command:'exec', shellCommand:item.command};
  };
  const workingDirectory = item => item.workingDirectory ?? (item.source ? config.sources[item.source] : undefined);
  function sequence(items, scope, predecessors, platform, employeeId) {
    let tail = predecessors;
    for (const item of items) {
      if (Object.hasOwn(item, 'parallel')) {
        tail = Object.entries(item.parallel).flatMap(([name, children]) =>
          sequence(children, scope ? scope + '/' + name : name, tail, platform, employeeId));
      } else {
        platform = item.runner?.platform ?? platform;
        employeeId = item.employeeId ?? (item.runner ? item.runner.employeeId : employeeId);
        const key = (scope ? scope + '/' : '') + item.id;
        nodes.push({key, branch:scope, stageId:item.id, ...(item.agent ? {agent:item.agent} : commandFields(item)),
          ...(item.agentModel?{agentModel:{...item.agentModel}}:{}), ...(item.acceptance?{acceptance:{...item.acceptance}}:{}),
          ...(workingDirectory(item) ? {packageSource: workingDirectory(item)} : {}),
          name:item.name ?? item.id, retry:item.retry ?? 'manual', needs:item.needs?item.needs.map(dependency=>(scope?scope+'/':'')+dependency):[...tail], ...(item.manualApproval === true ? {manualApproval:true,enabledByDefault:false} : item.enabledByDefault === false ? {enabledByDefault:false} : {}), ...(platform ? {platform} : {}), ...(employeeId ? {employeeId} : {})});
        tail = item.needs ? [...new Set([...tail,key])] : [key];
        const workflowKeys = [];
        for (const workflow of item.workflows ?? []) {
          const workflowKey = (scope ? scope + '/' : '') + workflow.id;
          const workflowPlatform=workflow.runner?.platform ?? platform, workflowEmployee=workflow.employeeId ?? (workflow.runner ? workflow.runner.employeeId : employeeId);
          nodes.push({key:workflowKey, branch:scope, stageId:item.id, workflow:true,
            ...(workingDirectory(workflow) ? {packageSource: workingDirectory(workflow)} : {}),
            ...(workflow.command ? commandFields(workflow) : {agent:workflow.agent}), ...(workflow.agentModel?{agentModel:{...workflow.agentModel}}:{}), ...(workflow.acceptance?{acceptance:{...workflow.acceptance}}:{}), name:workflow.name ?? workflow.id, retry:workflow.retry ?? 'manual', needs:[key], ...(workflowPlatform ? {platform:workflowPlatform} : {}), ...(workflowEmployee ? {employeeId:workflowEmployee} : {})});
          workflowKeys.push(workflowKey);
        }
        if (workflowKeys.length) tail = tail.flatMap(predecessor => predecessor === key ? workflowKeys : [predecessor]);
      }
    }
    return tail;
  }
  sequence(config.stages, '', [], undefined);
  return {config, nodes};
}
module.exports = {parsePipelineConfig, compilePipelineConfig};
