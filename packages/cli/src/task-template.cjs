'use strict';
const fs = require('node:fs');
const path = require('node:path');

function check(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Expected a mapping for '+label);
  for (const key of Object.keys(value))
    if (!keys.includes(key)) throw Error('Unknown '+label+' field '+key);
}

function loadTemplate(values) {
  if (values.template === undefined) {
    if (values.input) throw Error('--input requires --template');
    return;
  }
  for (const key of Object.keys(values))
    if (!['template','input','status','dry-run','json','environment','source-session','channel'].includes(key))
      throw Error('Cannot override template with --'+key);
  const {config,read} = project();
  if (!Object.hasOwn(config.templates ?? {},values.template))
    throw Error('Expected version 1 and a known template in .aglit/tasks.yaml');
  const t = config.templates[values.template];
  check(t,['name','promptFile','employee','provider','model','reasoningEffort','notifications','requireReview','concurrency'],'template');
  const inputs = new Map();
  for (const pair of values.input ?? []) {
    const match = /^([a-zA-Z][\w-]*)=(.+)$/.exec(pair);
    if (!match || !match[2].trim() || inputs.has(match[1]) || /[\x00-\x1f]|{{|}}/.test(match[2]))
      throw Error('Use unique --input key=value pairs with plain single-line values');
    inputs.set(match[1],match[2]);
  }
  const used = new Set();
  function render(text) {
    if (typeof text !== 'string') throw Error('Expected a template string');
    const result = text.replace(/{{([a-zA-Z][\w-]*)}}/g,(_,key)=>{
      if (!inputs.has(key)) throw Error('Missing --input '+key+'=VALUE');
      used.add(key);
      return inputs.get(key);
    });
    if (/{{|}}/.test(result)) throw Error('Invalid template placeholder');
    return result;
  }
  values.name = render(t.name);
  values.message = render(read(t.promptFile)).trim();
  if (!values.message || values.message.length > 20000 || used.size !== inputs.size)
    throw Error('Check for unused inputs and a prompt of 1–20000 characters');
  if (t.employee !== undefined && typeof t.employee !== 'string') throw Error('Invalid employee');
  values.employee = t.employee ?? 'any';
  setGroup(config,t.concurrency,values);
  const options = {};
  for (const [key,field] of [['provider','provider'],['model','chat_model']]) {
    if (t[key] === undefined) continue;
    if (typeof t[key] !== 'string' || !/^[\w][\w./:-]{0,199}$/.test(t[key])) throw Error('Invalid '+key);
    options[field] = t[key];
  }
  if (t.reasoningEffort !== undefined) {
    if (!['low','medium','high'].includes(t.reasoningEffort)) throw Error('Invalid reasoningEffort');
    options.complexity = t.reasoningEffort;
  }
  for (const [key,field] of [['notifications','notifications'],['requireReview','require_review']]) {
    if (t[key] === undefined) continue;
    if (typeof t[key] !== 'boolean') throw Error('Expected boolean '+key);
    options[field] = t[key];
  }
  return options;
}

function project() {
  const root = path.resolve('.aglit');
  function read(file) {
    if (typeof file !== 'string' || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(file) || file.split('/').includes('..'))
      throw Error('Use a relative path under .aglit');
    const target = path.join(root,file);
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.size > 131072 || fs.realpathSync(target) !== target)
      throw Error('Expected a regular file under .aglit up to 128 KiB without symlinks');
    return fs.readFileSync(target,'utf8');
  }
  const config = require('yaml').parse(read('tasks.yaml'),{maxAliasCount:0});
  check(config,['version','templates','concurrency'],'config');
  if (config.version !== 1) throw Error('Expected version 1 in .aglit/tasks.yaml');
  return {config,read};
}

function setGroup(config,name,values,only) {
  if (name !== undefined) {
    if (typeof name !== 'string' || !Object.hasOwn(config.concurrency ?? {},name))
      throw Error('Unknown concurrency group');
    const group = config.concurrency[name];
    check(group,['team','employee'],'concurrency');
    if (!group.team && !group.employee) throw Error('Empty concurrency group');
    for (const scope of ['team','employee']) {
      const entry = group[scope];
      if (entry === undefined) continue;
      check(entry,['id','limit'],scope);
      if (typeof entry.id !== 'string' || !Number.isSafeInteger(entry.limit) || entry.limit < 0)
        throw Error('Expected concurrency id and nonnegative integer limit');
      if (only && only !== scope) continue;
      values[scope+'-concurrency-id'] = entry.id;
      values[scope+'-max-concurrency'] = String(entry.limit);
    }
  }
}

function applyGroup(values) {
  if (values.cursor !== undefined || Object.keys(values).some(key=>key.includes('concurrency')) || values.employee === 'any')
    throw Error('Use --apply-group NAME alone or with one --employee ID');
  const scope = values.employee ? 'employee' : 'team';
  setGroup(project().config,values['apply-group'],values,scope);
  if (!values[scope+'-concurrency-id']) throw Error('Missing '+scope+' configuration');
}

module.exports = {loadTemplate,applyGroup};
