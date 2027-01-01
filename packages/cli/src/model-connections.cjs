'use strict';
const { REMOTE_ROUTE_PATTERNS } = require('./console-routes.generated.cjs');
/** UI-free selection policy lives in runtime-api; the CLI prompts only on its
 * explicit choice-required result, then persists the choice through native control. */
async function listModelConnections(control, localOnly = false) {
  try {
    const view = await (localOnly ? control('models-list', { local_only: 'true' }) : control('models-list'));
    if (!view || !Array.isArray(view.connections) || !view.selection || typeof view.selection.status !== 'string') throw Error('Invalid discovery response');
    return view;
  } catch {
    return { connections: [], selection: { status: 'discovery-unavailable', connection_id: null },
      warnings: ['Model endpoint discovery is unavailable. Existing provider settings are unchanged; retry aglit models list later.'] };
  }
}
async function chooseModelConnection(control, { provider, question, selectChoice, allowDeferred = false, localOnly: restrictToLocal = false } = {}) {
  let localOnly = restrictToLocal || Boolean(selectChoice);
  let view = await listModelConnections(control, localOnly);
  const deferred = () => ({ view, connectionId: null, unavailable: true });
  if ((!localOnly || restrictToLocal) && view.selection.status === 'discovery-unavailable') return deferred();
  if (restrictToLocal) view = { ...view, connections: view.connections.filter(value => value.kind === 'local' &&
    (value.source_connection_id ?? value.id) !== 'local:aglit-account-pool' &&
    !(value.source_connection_id ?? value.id).startsWith('local:team-pool:')) };
  if (selectChoice) {
    const getChoices = snapshot => {
      const choices = snapshot.connections.filter(value => value.models.length && value.available &&
      (!provider || ['auto','aglit'].includes(provider) || value.models.some(model=>model.provider===provider)));
      // A saved host-default alias is not an additional credential.
      return choices.filter(value => value.kind !== 'remote' || value.source_connection_id ||
        !choices.some(other => other.device_id === value.device_id && other.source_connection_id));
    };
    let choices = getChoices(view);
    if (!restrictToLocal && (!choices.length || view.preferred_connection_id && !choices.some(account =>
      account.id === view.preferred_connection_id || account.connection_ids?.includes(view.preferred_connection_id)))) {
      view = await listModelConnections(control);
      if (view.selection.status === 'discovery-unavailable') return deferred();
      localOnly = false;
      choices = getChoices(view);
    }
    const preferred = restrictToLocal && !choices.some(account => account.id === view.preferred_connection_id ||
      account.connection_ids?.includes(view.preferred_connection_id)) ? choices[0]?.id : view.preferred_connection_id;
    let choice = await selectChoice(choices, preferred, allowDeferred, localOnly && !restrictToLocal);
    if (choice?.showAll && !restrictToLocal) {
      const full = await listModelConnections(control);
      if (full.selection.status !== 'discovery-unavailable') view = full;
      choices = getChoices(view);
      choice = await selectChoice(choices, view.preferred_connection_id, allowDeferred);
    }
    if (allowDeferred && choice?.deferred) return deferred();
    if (choice?.refresh) return chooseModelConnection(control, { provider, question, selectChoice, allowDeferred, localOnly: restrictToLocal });
    if (choice?.addLocal) {
      if (!question) throw Error('Connect a provider in Settings > AI Models, then rerun aglit models setup.');
      await control('window', { mode: 'headed' });
      await question('In Aglit, open Settings > AI Models and connect a provider (for example OpenAI).\nAfter saving your credentials, press Enter to refresh: ');
      return chooseModelConnection(control, { provider, question, selectChoice, allowDeferred, localOnly: restrictToLocal });
    }
    const id = typeof choice === 'string' ? choice : choice?.connectionId;
    const selected = choices.find(value=>value.id===id); if (!selected) throw Error('Choose a listed model connection');
    if (typeof choice !== 'string' && !selected.models.some(model => model.id === choice.modelId && model.provider === choice.provider))
      throw Error('Choose a listed provider and model');
    // Commit only after all prompts finish, through configure/models-setup.
    // Cancelling a model choice must leave the saved connection unchanged.
    return {view,connectionId:id,...(typeof choice === 'string' ? {} : {modelId:choice.modelId,provider:choice.provider})};
  }
  if (restrictToLocal) {
    const choices = view.connections.filter(value => value.available && value.models.some(model =>
      !provider || ['auto','aglit'].includes(provider) || model.provider === provider));
    const selected = choices.find(value => value.id === view.preferred_connection_id ||
      value.connection_ids?.includes(view.preferred_connection_id)) ?? choices[0];
    if (!selected) return deferred();
    const model = selected.models.find(value => !provider || ['auto','aglit'].includes(provider) || value.provider === provider);
    return { view, connectionId: selected.id, modelId: model.id, provider: model.provider };
  }
  // Init/choose is an explicit connection action. Passive models-list never
  // prompts; reconnect only the saved/chosen endpoint, never every known host.
  if (!allowDeferred && ['preferred-unavailable','setup-required'].includes(view.selection.status)) {
    const remote = view.connections.filter(value => value.kind === 'remote');
    let target = view.preferred_connection_id ? remote.find(value => value.id === view.preferred_connection_id) : remote.length === 1 ? remote[0] : undefined;
    let chosen = false;
    if (!target && !view.preferred_connection_id && remote.length > 1) {
      if (!question) throw Error('More than one model connection is available. Run aglit models choose.');
      const answer = (await question(remote.map((value,index)=>`${index+1}. ${value.name}`).join('\n')+'\nModel connection: ')).trim();
      if (!/^[1-9]\d*$/.test(answer) || !remote[Number(answer)-1]) throw Error('Choose a listed model connection');
      target = remote[Number(answer)-1]; chosen = true;
    }
    if (target) {
      view = await modelCommand(control,'register',undefined,{device:target.device_id,fingerprint:target.identity_fingerprint,name:target.name},question);
      if (chosen) view = await control('models-prefer',{connection_id:target.id});
    }
  }
  let selection = view.selection;
  if (provider && provider !== 'auto' && provider !== 'aglit' && selection.status !== 'preferred-unavailable') {
    const candidates = view.connections.filter(value => value.available && value.models.some(model => model.provider === provider));
    const preferred = candidates.find(value => value.id === view.preferred_connection_id ||
      value.connection_ids?.includes(view.preferred_connection_id));
    const defaultPool = !view.preferred_connection_id && candidates.find(value =>
      (value.source_connection_id ?? value.id).startsWith('local:team-pool:'));
    if (preferred || defaultPool) {
      selection = { status: 'selected', connection_id: (preferred || defaultPool).id };
    } else if (allowDeferred && candidates.length === 1) return { view, connectionId: candidates[0].id };
    else if (allowDeferred && !candidates.length) return deferred();
    else if (candidates.length === 1) {
      view = await control('models-prefer', { connection_id: candidates[0].id }); selection = view.selection;
    } else if (!candidates.length) throw Error('No connected account supplies that provider');
    else { view = { ...view, connections: candidates }; selection = { status: 'choice-required', connection_id: null }; }
  }
  if (allowDeferred && selection.status !== 'selected' && !question) return deferred();
  if (selection.status === 'choice-required') {
    if (!question) throw Error('More than one model connection is available. Run aglit models choose or aglit models prefer CONNECTION_ID.');
    const choices = view.connections.filter(value => value.available && value.models.length);
    const answer = await question(choices.map((value,index)=>`${index+1}. ${value.name}`).join('\n')+'\nModel connection: ');
    if (!/^[1-9]\d*$/.test(answer.trim()) || !choices[Number(answer.trim())-1]) throw Error('Choose a listed model connection');
    view = await control('models-prefer', { connection_id: choices[Number(answer.trim())-1].id }); selection = view.selection;
  }
  if (selection.status === 'preferred-unavailable') throw Error('Your saved model connection is unavailable. Reconnect it or explicitly choose another with aglit models prefer CONNECTION_ID.');
  if (selection.status !== 'selected') throw Error('No model connection is ready. Connect a local provider or register an Aglit model endpoint.');
  return { view, connectionId: selection.connection_id };
}
function validateModelCommand(command, id, values) {
  if (command === 'pool-reserve') {
    if (Object.keys(values).some(key => key !== 'json') ||
        (id !== undefined && !/^(?:off|status|[1-9][0-9]?)$/.test(id)))
      throw Error('Use aglit models pool-reserve [status|off|1-99]');
    return;
  }
  const allowed = {grant:['device','fingerprint','json'],revoke:['device','fingerprint','json'],list:['json'],import:['home','name','json'],login:['json','reauth'],'login-status':['attempt','json'],test:['connection','model','harness'],setup:[],choose:[],register:['device','fingerprint','name','challenge','code'],prefer:[],remove:[]};
  if (!Object.hasOwn(allowed,command) || Object.keys(values).some(key=>!allowed[command].includes(key)) ||
      (!['prefer','remove','login','login-status','import','grant','revoke'].includes(command) && id) || (['prefer','remove','login','login-status','import','grant','revoke'].includes(command) && !id)) throw Error('Invalid model command or options');
  if(command==='import'&&(id!=='codex'||typeof values.home!=='string'||!require('node:path').isAbsolute(values.home)||values.home.length>4096||/[\x00-\x1f\x7f]/.test(values.home)||typeof values.name!=='string'||!values.name.trim()||values.name.length>100||/[\x00-\x1f\x7f]/.test(values.name)))throw Error('Use aglit models import codex --home ABSOLUTE_PROVIDER_HOME --name NAME');
  if(['login','login-status'].includes(command)&&(id!=='copilot'||command==='login-status'&&!/^[a-f0-9-]{36}$/.test(values.attempt??'')))throw Error('Use aglit models login copilot or aglit models login-status copilot --attempt ATTEMPT_ID');
  if(values.reauth!==undefined&&values.reauth!==true)throw Error('Use --reauth only to explicitly replace the Copilot login');
  if (command === 'register' && (!/^[A-Za-z0-9._:-]{1,180}$/.test(values.device || '') || !/^[a-f0-9]{64}$/.test(values.fingerprint || '')))
    throw Error('Use --device DEVICE_ID and --fingerprint with the endpoint SHA-256 fingerprint');
  if (Boolean(values.challenge) !== Boolean(values.code) || values.code && !/^[0-9]{4,12}$/.test(values.code) ||
      values.challenge && (!/^[A-Za-z0-9._:-]{1,256}$/.test(values.challenge))) throw Error('Supply both --challenge and a numeric --code');
  if (id && !/^[A-Za-z0-9._:-]{1,200}$/.test(id)) throw Error('Invalid model connection ID');
  if (command === 'remove' && !id.startsWith('remote:')) throw Error('A registered remote connection ID is required');
}
async function modelCommand(control, command, id, values, question, selectChoice, setupRepair) {
  validateModelCommand(command,id,values);
  if (command === 'pool-reserve') {
    const fs = require('node:fs/promises');
    const { profile } = require('./installation.cjs');
    const file = require('node:path').join(profile, 'team-pool-reserve.json');
    if (id === 'off') await fs.rm(file, { force: true });
    else if (id && id !== 'status') {
      await fs.mkdir(profile, { recursive: true });
      const tmp = file + '.' + require('node:crypto').randomUUID();
      try {
        await fs.writeFile(tmp, JSON.stringify({ remainingPercent: Number(id) }), { flag: 'wx', mode: 0o600 });
        await fs.rename(tmp, file);
      } finally { await fs.rm(tmp, { force: true }); }
    }
    let percent;
    try { percent = JSON.parse(await fs.readFile(file, 'utf8')).remainingPercent; }
    catch (error) { if (error.code !== 'ENOENT') throw error; else return { pool_reserve: 'off' }; }
    if (!Number.isInteger(percent) || percent < 1 || percent > 99) throw Error('Invalid team pool reserve');
    return { pool_reserve: 'on', remaining_percent: percent };
  }
  if(command==='grant'||command==='revoke') {
    if(!/^local:[A-Za-z0-9._:-]{1,180}$/.test(id)||!/^[A-Za-z0-9._:-]{1,180}$/.test(values.device||'')||!/^[a-f0-9]{64}$/.test(values.fingerprint||''))
      throw Error('Use aglit models '+command+' LOCAL_CONNECTION_ID --device DEVICE_ID --fingerprint SHA256. LOCAL_CONNECTION_ID starts with "local:". For an "account:" row in aglit models accounts --json, use its routing_connection_id.');
    return control('models-'+command,{connection_id:id,device_id:values.device,identity_fingerprint:values.fingerprint});
  }
  if(command==='import')return control('models-import',{provider_id:id,home:values.home,name:values.name});
  if (command === 'list') {
    const catalog = await listModelConnections(control);
    // Native status already contains the installed employee's saved model.
    // Listing connections must not dispatch a tool or require remote enrollment.
    const model = setupRepair?.preservationAvailable === true
      ? setupRepair.configuration?.employeeModel?.model : undefined;
    if (model === null || typeof model === 'string') return {...catalog, default_chat_model: model};
    return {...catalog, default_chat_model: null, warnings: [...(catalog.warnings ?? []),
      'The installed employee default chat model is unavailable from native status.']};
  }
  if(command==='login'||command==='login-status')return control(command==='login'?'models-login':'models-login-status',{provider_id:id,...(command==='login-status'?{attempt_id:values.attempt}:values.reauth?{reauth:'true'}:{})});
  if (command === 'test') {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(values.model || '') || values.connection && !/^[A-Za-z0-9._:-]{1,200}$/.test(values.connection)) throw Error('Use aglit models test --model MODEL_ID [--connection CONNECTION_ID]');
    return control('models-test', { model_id: values.model, ...(values.connection ? { connection_id: values.connection } : {}), ...(values.harness ? { harness: 'true' } : {}) });
  }
  if (command === 'register') {
    if (!values.device || !values.fingerprint || id) throw Error('Use aglit models register --device DEVICE_ID --fingerprint SHA256 [--name NAME]');
    if (Boolean(values.challenge) !== Boolean(values.code) || values.code && !/^[0-9]{4,12}$/.test(values.code)) throw Error('Supply both --challenge and a numeric --code');
    const fields = {device_id:values.device,identity_fingerprint:values.fingerprint,name:values.name||values.device, ...(values.challenge ? {challenge_id:values.challenge,code:values.code} : {})};
    let result = await control('models-register',fields);
    let consoleUrl;
    if (typeof result.console_url === 'string') {
      try { const url = new URL(result.console_url);
        if ((url.protocol === 'https:' || process.env.NODE_ENV === 'development' && url.protocol === 'http:' && url.hostname === '127.0.0.1') &&
            !url.username && !url.password && !url.hash && url.pathname === REMOTE_ROUTE_PATTERNS.deviceHome &&
            url.searchParams.size === 1 && url.searchParams.get('deviceId') === values.device) consoleUrl = url.href;
      } catch { /* Never present an unvalidated authentication destination. */ }
    }
    const instructions = `A security-code dialog appears on ${fields.name}. Check that device.` +
      (consoleUrl ? ` Open its console on that device if needed: ${consoleUrl}` : '');
    if (result.authentication_required && result.challenge_id && question) {
      const code = (await question(instructions + '\nRemote Access authentication code: ')).trim();
      if (!/^[0-9]{4,12}$/.test(code)) throw Error('A numeric Remote Access code is required');
      result = await control('models-register',{...fields,challenge_id:result.challenge_id,code});
    }
    if (result.authentication_required) throw Error(instructions + ' Complete registration with --challenge CHALLENGE_ID --code CODE' +
      (result.challenge_id ? ' (challenge '+result.challenge_id+')' : ''));
    return result;
  }
  if (command === 'prefer' || command === 'remove') {
    if (!id || !/^[A-Za-z0-9._:-]{1,200}$/.test(id)) throw Error('A model connection ID is required');
    return control(command==='prefer'?'models-prefer':'models-remove',{connection_id:command==='prefer'&&id==='auto'?'':id});
  }
  if (command === 'setup' || command === 'choose') { const selected=await chooseModelConnection(control,{question,selectChoice});
    if(selected.unavailable)throw Error('Model discovery is unavailable. Check aglit status and retry aglit models list.');
    return control('models-setup',{connection_id:selected.connectionId,...(selected.modelId ? {model_id:selected.modelId,provider:selected.provider} : {})}); }
  throw Error('Run aglit models --help for model commands.');
}
module.exports={chooseModelConnection,listModelConnections,modelCommand,validateModelCommand};
