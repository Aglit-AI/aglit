'use strict';
function commandGroups(positionals) {
  const [group, action, argument] = positionals;
  const management = {access:['status','enable','disable'], employees:['list'], soul:['get','set'], messages:['send'], tasks:['list','get','create','send'], chats:['list','get','view','wait','send']};
  if (group === 'access' && action === 'codes' && positionals.length === 2) return ['access-codes'];
  if (group === 'account') {
    if (action === 'reset' && positionals.length === 2) return ['account-reset'];
    throw Error('Use aglit account reset. Run aglit --help.');
  }
  if (Object.hasOwn(management, group)) {
    const needsId = group === 'tasks' && ['get','send'].includes(action) || group === 'chats' && ['get','wait'].includes(action);
    if (management[group].includes(action) && (positionals.length === (needsId ? 3 : 2) || group === 'chats' && action === 'wait' && positionals.length === 2))
      return [group+'-'+action, ...(argument ? [argument] : [])];
    throw Error('Use aglit '+group+' '+(group === 'access' ? [...management[group], 'codes'] : management[group]).join('|')+(group === 'tasks' ? ' [TASK_ID]' : '')+'. Run aglit --help.');
  }
  if (group === 'passwords') {
    if (['list','fill'].includes(action) && positionals.length === 2) return ['passwords-'+action];
    throw Error('Use aglit passwords list [--query TEXT], or aglit passwords fill with one target: --tab TAB_ID --selector CSS [--origin ORIGIN] [--website SITE] [--account NAME], --app APP_ID --window WINDOW_ID --website SITE [--account NAME], or --prompt.');
  }
  if (group === 'approvals') {
    if (action === 'list' && positionals.length === 2) return ['approvals-list'];
    if (['approve','reject'].includes(action) && argument && positionals.length === 3) return ['approvals-'+action, argument];
    throw Error('Use aglit approvals list --chat CHAT_ID, approvals approve APPROVAL_ID --chat CHAT_ID [--choice CHOICE_ID] [--reason TEXT], or approvals reject APPROVAL_ID --chat CHAT_ID --reason TEXT.');
  }
  if (group === 'desktop') {
    if (['status','setup','capture'].includes(action) && positionals.length === 2) return ['desktop-'+action];
    throw Error('Use aglit desktop status|setup|capture.');
  }
  if (group === 'devices') {
    if (['list','health','discover','attached','interfaces'].includes(action) && positionals.length === 2) return ['devices-'+action];
    if (['attach','register','detach','verify'].includes(action) && argument && positionals.length === 3) return [action === 'register' ? 'devices-attach' : 'devices-'+action, argument];
    if (action === 'register' && positionals.length === 2) return ['devices-register'];
    throw Error('Use aglit devices list [--employee EMPLOYEE_ID], devices health [--json], devices discover|attached|interfaces, devices register DEVICE_ID, devices register --file JSON_FILE, devices register --app APP_ID --window WINDOW_ID --key DEVICE_KEY --name NAME, devices detach DEVICE_ID, or devices verify DEVICE_ID [--challenge ID --code CODE].');
  }
  if (group === 'web') throw Error('Use aglit console.');
  if (['start','providers','team','invite'].includes(group)) throw Error('Use aglit ui, aglit models, or aglit teams. Run aglit --help.');
  if (group === 'teams') {
    if (action === 'transfer') {
      const [,, step, request] = positionals;
      if (positionals.length === 3 && ['request', 'finish'].includes(step)) return ['team-transfer-' + step];
      if (positionals.length === 4 && step === 'approve' && request) return ['team-transfer-approve', request];
      throw Error('Use aglit teams transfer request, approve REQUEST_ID, or finish.');
    }
    if (action === 'list' && positionals.length === 2) return ['teams'];
    if (action === 'enroll' && positionals.length === 2) return ['team-enroll'];
    if (action === 'init' && positionals.length === 2) return ['team'];
    if (action === 'invite' && argument && positionals.length === 3) return ['invite',argument];
    if (action === 'assign' && argument && positionals.length === 3) return ['team-assign',argument];
    throw Error('Use aglit teams list, teams init, teams assign TEAM_ID, teams enroll, or teams invite EMAIL.');
  }
  if (group === 'repos') {
    if (action === 'list' && positionals.length === 2) return ['projects-list'];
    if (action === 'mount' && argument && positionals.length === 3) return ['projects-mount',argument];
    if (['init','register'].includes(action) && positionals.length <= 3) return ['projects-register', argument || '.'];
    if (action === 'rename' && argument && positionals.length === 3) return ['projects-rename',argument];
    if (action === 'remove' && argument && positionals.length === 3) return ['projects-remove',argument];
    throw Error('Use aglit repos list, repos init [DIRECTORY], repos register [DIRECTORY], repos rename DIRECTORY --name NAME, or repos remove DIRECTORY.');
  }
  if (group === 'pipelines') {
    if(action==='promote'&&argument&&positionals.length===3)return ['pipelines-promote',argument];
    if(action==='candidates'&&argument&&positionals.length===3)return ['pipelines-candidates',argument];
    if(['deploy','cancel','retry'].includes(action)&&argument&&positionals.length===3)return ['pipelines-'+action,argument];
    if (positionals.length === 2 && ['list','init','devices'].includes(action)) return [action === 'devices' ? 'pipelines' : 'pipelines-'+action];
    throw Error('Use aglit pipelines list, pipelines init, pipelines devices, pipelines candidates PIPELINE_ID [--to STAGE], pipelines deploy PIPELINE_ID --to STAGE [--source COMMIT], pipelines cancel PIPELINE_ID [--to STAGE] [--source COMMIT | --run RUN_ID], pipelines retry PIPELINE_ID --to STAGE [--source COMMIT | --run RUN_ID], or pipelines promote PIPELINE_ID --to STAGE [--source COMMIT] [--bypass --reason TEXT] [--rebuild].');
  }
  if (group === 'models' && action === 'accounts' && positionals.length === 2) return ['models-accounts'];
  return positionals;
}
module.exports = { commandGroups };
