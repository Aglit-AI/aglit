'use strict';
// Shared, dependency-free contract. YAML is decoded only at the source boundary.
const id = /^[a-z0-9][a-z0-9-]{0,63}$/;
// Steps may use a product/action id inside their platform lane.
const stepId = /^[a-z0-9][a-z0-9-]{0,63}(?:\/[a-z0-9][a-z0-9-]{0,63})?$/;
const employee = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function object(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) throw Error('Invalid pipeline ' + label);
}
function text(value, maximum, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /[\x00-\x1f\x7f]/.test(value)) throw Error('Invalid pipeline ' + label);
}
// A file holds one pipeline (name + stages) or a list of them (pipelines: [...]).
// Each listed pipeline is a straight sequence of stages; its id prefixes its step
// keys, so 'ios' yields ios/build, ios/staging and so on.
function pipelineEntries(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'pipelines')) return [{ id: null, config: value }];
  object(value, ['version', 'pipelines'], 'configuration');
  if (value.version !== 1) throw Error('Unsupported pipeline config version');
  if (!Array.isArray(value.pipelines) || !value.pipelines.length || value.pipelines.length > 16) throw Error('A pipeline list needs 1 to 16 pipelines');
  const ids = new Set();
  return value.pipelines.map(entry => {
    object(entry, ['id', 'name', 'description', 'watch', 'stages'], 'pipeline');
    if (!id.test(entry.id || '') || ids.has(entry.id)) throw Error('Each listed pipeline needs a unique id');
    ids.add(entry.id);
    const { id: _, ...config } = entry;
    return { id: entry.id, config: { version: 1, ...config } };
  });
}
function parsePipelineConfig(value) {
  const entries = pipelineEntries(value);
  if (entries.length !== 1) throw Error('Compile each listed pipeline separately');
  parseOne(entries[0].config, entries[0].id ?? '');
  // Clone so a caller cannot mutate a validated persisted plan through aliases.
  return JSON.parse(JSON.stringify(value));
}
function parseOne(value, root) {
  object(value, ['version', 'name', 'description', 'watch', 'stages'], 'configuration');
  if (value.version !== 1) throw Error('Unsupported pipeline config version');
  text(value.name, 160, 'name');
  if (value.description !== undefined) text(value.description, 2000, 'description');
  if (value.watch !== undefined) {
    if (!Array.isArray(value.watch) || !value.watch.length || value.watch.length > 128 ||
        new Set(value.watch).size !== value.watch.length || value.watch.some(input => typeof input !== 'string' || input.length > 1024 ||
          // A leading "/" names a repository-root path (shared workspace packages,
          // lockfile, scripts); other entries stay package-relative.
          !/^\/?[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(input) || input.replace(/^\//, '').split('/').some(part => part === '.' || part === '..'))) throw Error('Invalid pipeline watch paths');
  }
  let commands = 0, branches = 0;
  const keys = new Set(),candidateCommands=new Set();
  function command(item, workflow, scope, terminal = false) {
    const common = ['id', 'name', 'command', 'task', 'acceptance', 'retry', 'workingDirectory', 'employeeId'];
    object(item, workflow ? common : [...common, 'url', 'text', 'metadata', 'workflows', 'enabledByDefault', 'needs', 'manualPromotion', 'manualApproval'], workflow ? 'workflow' : 'stage');
    if (!stepId.test(item.id || '') || Number(Object.hasOwn(item,'command')) + Number(Object.hasOwn(item,'task')) !== 1) throw Error('Pipeline steps require an id and exactly one execution kind');
    if (Object.hasOwn(item,'command')) text(item.command, 4096, 'shell command');
    if (item.workingDirectory !== undefined && (typeof item.workingDirectory !== 'string' ||
        item.workingDirectory.length > 1024 ||
        !/^(?:\.|[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)$/.test(item.workingDirectory) ||
        item.workingDirectory !== '.' && item.workingDirectory.split('/').some(part => ['.','..','.git','node_modules'].includes(part))))
      throw Error('Pipeline working directory must be relative to the repository root');
    if (Object.hasOwn(item,'employeeId') && (Object.hasOwn(item,'task') || typeof item.employeeId !== 'string' || !employee.test(item.employeeId)))
      throw Error('Pipeline commands use employeeId and tasks use task.employeeId');
    if (Object.hasOwn(item,'task')) {
      object(item.task, ['employeeId', 'message', 'model', 'timeoutMinutes'], 'task');
      const { employeeId, message, model, timeoutMinutes } = item.task;
      // Agent workflows that never report would otherwise hold a run for hours.
      if (timeoutMinutes !== undefined && (!Number.isInteger(timeoutMinutes) || timeoutMinutes < 1 || timeoutMinutes > 1440))
        throw Error('Pipeline task timeoutMinutes must be an integer from 1 to 1440');
      if (typeof employeeId !== 'string' || !employee.test(employeeId)) throw Error('Pipeline task requires an employeeId');
      if (typeof message !== 'string' || !message.trim() || message.length > 16000 || message.includes('\0')) throw Error('Invalid pipeline task message');
      if (model !== undefined) {
        object(model,['provider','model','reasoningEffort'],'task model');
        if (!['aglit','claude','codex','gemini','grok','qwen','copilot','ollama','custom'].includes(model.provider) ||
            typeof model.model !== 'string' || model.model.length > 160 || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model.model) ||
            !['low','medium','high','xhigh'].includes(model.reasoningEffort)) throw Error('Invalid pipeline task model');
      }
    }
    if(item.acceptance!==undefined){
      const policy=item.acceptance;
      object(policy,policy?.target==='cli'?['target']:['target','feature','candidate'],'task acceptance');
      if(!item.task||!['mac','windows','ios','android','cli'].includes(policy.target))throw Error('Invalid pipeline task acceptance');
      if(policy.target!=='cli'){
        if(!require('../src/pipeline-agent-acceptance.schema.json').properties.cases.items.properties.id.enum.includes(policy.feature)||typeof policy.candidate!=='string'||!stepId.test(policy.candidate)||!candidateCommands.has(scope+'/'+policy.candidate))throw Error('Acceptance requires one feature and an earlier native candidate command in the same branch');
        if(policy.feature==='apple-login'&&policy.target!=='ios'||policy.feature==='agent-settings'&&!['mac','windows'].includes(policy.target))throw Error('QA feature is unsupported on this native target');
      }
    }
    if (item.retry !== undefined && !['manual','automatic'].includes(item.retry)) throw Error('Invalid pipeline retry policy');
    if (item.enabledByDefault !== undefined && typeof item.enabledByDefault !== 'boolean') throw Error('Invalid pipeline initial gate');
    if (item.manualPromotion !== undefined && typeof item.manualPromotion !== 'boolean') throw Error('Invalid pipeline manual promotion');
    if (item.manualApproval !== undefined && typeof item.manualApproval !== 'boolean') throw Error('Invalid pipeline manual approval');
    if (item.manualPromotion !== undefined && item.manualApproval !== undefined && item.manualPromotion !== item.manualApproval)
      throw Error('Pipeline manualPromotion and manualApproval must agree during migration');
    const key = scope + '/' + item.id;
    // `needs` names earlier steps of the same branch. On the last stage it makes
    // an optional terminal stage behind a closed gate. Earlier in a sequence it
    // makes a side stage: it starts once its needs succeed, beside the stages
    // in between, and the next stage waits for both (Desktop's production build
    // beside Staging, packages/cli/.aglit/pipelines.yaml).
    if(item.needs!==undefined&&(!Array.isArray(item.needs)||!item.needs.length||item.needs.length>32||new Set(item.needs).size!==item.needs.length||item.needs.some(dependency=>typeof dependency!=='string'||!stepId.test(dependency)||!keys.has(scope+'/'+dependency))||item.workflows?.length))throw Error('A stage with needs requires only earlier dependencies in the same branch and no workflows');
    if(item.needs!==undefined&&terminal&&item.enabledByDefault!==false)throw Error('Optional terminal stage requires only earlier dependencies in the same branch and an initially disabled gate');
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
    if (item.workflows !== undefined) {
      if (!Array.isArray(item.workflows) || item.workflows.length > 16) throw Error('Invalid pipeline workflows');
      for (const child of item.workflows) command(child, true, scope);
    }
  }
  function sequence(items, scope, depth) {
    if (!Array.isArray(items) || !items.length || items.length > 32 || depth > 8) throw Error('Invalid pipeline sequence');
    for (const [index,item] of items.entries()) {
      if (item && Object.hasOwn(item, 'parallel')) {
        if (root) throw Error('Listed pipelines are straight sequences; add another pipeline instead of parallel');
        object(item, ['parallel'], 'parallel group');
        const group = item.parallel;
        if (!group || typeof group !== 'object' || Array.isArray(group) || Object.keys(group).length < 2 || Object.keys(group).length > 16) throw Error('Parallel requires at least two named branches');
        for (const [name, children] of Object.entries(group)) {
          if (!id.test(name) || ++branches > 32) throw Error('Invalid pipeline branch');
          sequence(children, scope ? scope + '/' + name : name, depth + 1);
        }
      } else command(item, false, scope, index === items.length - 1);
    }
  }
  sequence(value.stages, root, 0);
}
/** Lists are sequential, named parallel members split, following entries join.
 * Same-stage workflows fork after their stage and all join before the next stage. */
function compilePipelineConfig(input) {
  const config = parsePipelineConfig(input), nodes = [], [entry] = pipelineEntries(config);
  const executionFields = item => {
    if (item.task) return {agent:item.task.message,...(item.task.model ? {agentModel:{...item.task.model}} : {}),
      ...(item.task.timeoutMinutes !== undefined ? {agentTimeoutMinutes:item.task.timeoutMinutes} : {})};
    // The exact pnpm form keeps the existing script hash, specialized publisher
    // authorization and bundled pnpm execution for Aglit's existing packages.
    const script = /^pnpm run ([a-z0-9][a-z0-9:-]{0,127})$/.exec(item.command);
    if (script) return {command:script[1]};
    return {command:'exec', shellCommand:item.command};
  };
  function sequence(items, scope, predecessors, employeeId) {
    let tail = predecessors;
    for (const item of items) {
      if (Object.hasOwn(item, 'parallel')) {
        tail = Object.entries(item.parallel).flatMap(([name, children]) =>
          sequence(children, scope ? scope + '/' + name : name, tail, employeeId));
      } else {
        employeeId = item.task?.employeeId ?? item.employeeId ?? employeeId;
        const key = (scope ? scope + '/' : '') + item.id;
        nodes.push({key, branch:scope, stageId:item.id, ...executionFields(item),
          ...(item.acceptance?{acceptance:{...item.acceptance}}:{}),
          ...(item.workingDirectory ? {packageSource:item.workingDirectory} : {}),
          name:item.name ?? item.id, retry:item.retry ?? 'manual', needs:item.needs?item.needs.map(dependency=>(scope?scope+'/':'')+dependency):[...tail], ...((item.manualPromotion ?? item.manualApproval) === true ? {manualApproval:true,enabledByDefault:false} : item.enabledByDefault === false ? {enabledByDefault:false} : {}), ...(employeeId ? {employeeId} : {})});
        tail = item.needs ? [...new Set([...tail,key])] : [key];
        const workflowKeys = [];
        for (const workflow of item.workflows ?? []) {
          const workflowKey = (scope ? scope + '/' : '') + workflow.id;
          const workflowEmployee=workflow.task?.employeeId ?? workflow.employeeId ?? employeeId;
          nodes.push({key:workflowKey, branch:scope, stageId:item.id, workflow:true,
            ...(workflow.workingDirectory ? {packageSource:workflow.workingDirectory} : {}),
            ...executionFields(workflow), ...(workflow.acceptance?{acceptance:{...workflow.acceptance}}:{}), name:workflow.name ?? workflow.id, retry:workflow.retry ?? 'manual', needs:[key], ...(workflowEmployee ? {employeeId:workflowEmployee} : {})});
          workflowKeys.push(workflowKey);
        }
        if (workflowKeys.length) tail = tail.flatMap(predecessor => predecessor === key ? workflowKeys : [predecessor]);
      }
    }
    return tail;
  }
  sequence(entry.config.stages, entry.id ?? '', [], undefined);
  return {config, nodes};
}
/** Every pipeline a file defines. A listed pipeline keeps its own one-entry
 * file form as its config, so it recompiles to the same step keys. */
function compilePipelineFile(input, schedules) {
  if (schedules !== undefined) {
    object(schedules, ['version', 'branches'], 'independent schedules');
    if (schedules.version !== 1 || !schedules.branches || typeof schedules.branches !== 'object' || Array.isArray(schedules.branches))
      throw Error('Invalid independent Pipeline schedules');
    // The native destination authenticates every step against this complete graph.
    // A single root fork has no shared predecessors or successors to discard.
    parsePipelineConfig(input);
    const branches = input.stages?.length === 1 && input.stages[0].parallel;
    if (!branches || Object.keys(schedules.branches).length !== Object.keys(branches).length ||
        Object.keys(branches).some(id => !Object.hasOwn(schedules.branches, id)))
      throw Error('Independent schedules must name every branch of a single root parallel group');
    const pipelines = Object.entries(branches).map(([id, stages]) => ({
      id, name: schedules.branches[id], stages,
      ...(input.watch ? {watch:input.watch} : {}),
      ...(input.description ? {description:input.description} : {}),
    }));
    // Listed-pipeline validation also rejects nested forks and invalid display names.
    return compilePipelineFile({version:1, pipelines});
  }
  return pipelineEntries(input).map(entry => {
    const config = entry.id === null ? input : { version: 1, pipelines: [input.pipelines.find(value => value.id === entry.id)] };
    return { id: entry.id, name: entry.config.name, ...compilePipelineConfig(config) };
  });
}
/** A pipeline's stages with step ids qualified by its list id, for display. */
function pipelineStages(config) {
  const [entry] = pipelineEntries(config);
  if (entry.id === null) return entry.config.stages;
  const qualify = item => ({ ...item, id: entry.id + '/' + item.id, ...(item.workflows ? { workflows: item.workflows.map(qualify) } : {}) });
  return entry.config.stages.map(qualify);
}
module.exports = {parsePipelineConfig, compilePipelineConfig, compilePipelineFile, pipelineStages};
