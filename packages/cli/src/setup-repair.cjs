'use strict';
const { inspectScreenControl, screenControlCommand } = require('./screen-control.cjs');
const scope = 'desktop-browser-repair';
const issue = (component, code, message) => ({component, code, message});
const modelUnknown = () => ({configuration:'unavailable',availability:'not-checked',inference:'not-checked'});
function unavailableRepair(code, message) {
  return {scope, preservation:{available:false,unchanged:'not-checked'}, controls:{complete:false,verification:'not-checked'},
    model:modelUnknown(), repair:{complete:false,blockers:[issue('runtime',code,message)]}};
}
function configuration(state) {
  const value = state.setupRepair?.configuration;
  if (state.setupRepairVersion !== 1 || typeof state.setupRepairRuntimeId !== 'string' || !state.setupRepairRuntimeId || state.setupRepair?.preservationAvailable !== true || !value ||
      typeof value.employeeId !== 'string' || !value.employeeId || typeof value.deviceId !== 'string' || !value.deviceId ||
      typeof value.accountUserId !== 'string' || !value.accountUserId || typeof value.accountEmail !== 'string' ||
      typeof value.name !== 'string' || !value.name || typeof value.anywhereAccessEnabled !== 'boolean' ||
      !Object.hasOwn(value,'teamId') || value.teamId !== null && typeof value.teamId !== 'string' ||
      typeof value.requireTwoFactor !== 'boolean' ||
      typeof value.accountServer?.effectiveOrigin !== 'string' || typeof value.accountServer.revision !== 'string' ||
      !Object.hasOwn(value.accountServer,'selectedOrigin') || value.accountServer.selectedOrigin !== null && typeof value.accountServer.selectedOrigin !== 'string' ||
      !value.systemModel || !value.employeeModel) return null;
  for (const model of [value.systemModel,value.employeeModel]) {
    if (['provider','model','connectionId','endpointId'].some(key =>
      !Object.hasOwn(model,key) || model[key] !== null && typeof model[key] !== 'string') ||
      !Object.hasOwn(model,'useModelProxy') || model.useModelProxy !== null && typeof model.useModelProxy !== 'boolean') return null;
  }
  return value;
}
function browserIssues(browser) {
  if (browser.permissionRequired === 'chrome-profile-access' || browser.errorCode === 'BROWSER_PROFILE_ACCESS_DENIED')
    return [issue('browser','browser-native-disconnected','Open the Aglit AI extension in its original Chrome profile. If it still cannot connect, update Aglit Desktop and retry repair.')];
  if (browser.detectionAvailable === false || typeof browser.installed !== 'boolean')
    return [issue('browser','browser-native-disconnected','Install or enable the Aglit AI extension if needed, then open it in its original Chrome profile to connect.')];
  if (!browser.installed) return [issue('browser','browser-extension-missing','Install the bundled extension in the original Chrome profile with interactive aglit init --repair.')];
  if (!browser.enabled) return [issue('browser','browser-extension-disabled','Enable the existing Aglit extension in its original Chrome profile.')];
  if (!browser.connected) return [issue('browser','browser-native-disconnected','Open the existing Aglit extension in its original Chrome profile to connect its native transport.')];
  return [];
}
async function repairSetup(control, ui, {interactive=false,confirm,environment,platform=process.platform}={}) {
  let initial;
  try { initial = await control('status'); }
  catch { return unavailableRepair('runtime-unavailable','The existing native runtime is unavailable. Repair will not start, restart or update it.'); }
  if (initial.running !== true || !Number.isSafeInteger(initial.pid) || initial.pid <= 1)
    return unavailableRepair('runtime-not-running','Start the original installed runtime normally, then retry repair.');
  if (initial.setupRepairVersion !== 1)
    return unavailableRepair('preservation-unavailable','This runtime does not support preservation inspection. Update it through its normal updater before repair.');
  if (initial.setupRepair?.preservationAvailable === false) {
    const unavailable = initial.setupRepair.reason === 'model-owner-unavailable'
      ? issue('account','model-owner-unavailable','The current signed-in model owner could not be verified. Inspect the original account session; repair will not sign in or switch accounts.')
      : issue('configuration','configuration-unavailable','The current runtime could not read its saved setup configuration. Inspect its existing profile and storage before retrying; no update or settings change was requested.');
    return {...unavailableRepair(unavailable.code,unavailable.message),repair:{complete:false,blockers:[unavailable]}};
  }
  const original = configuration(initial);
  if (!original) return unavailableRepair('preservation-metadata-incomplete','The current runtime returned incomplete preservation metadata. Inspect its original profile before retrying; repair will not guess or replace configuration.');
  const pin = JSON.stringify({pid:initial.pid,runtimeInstanceId:initial.setupRepairRuntimeId,applicationSource:initial.applicationSource,mode:initial.mode,configuration:original});
  const assertOriginal = async fields => {
    const state = await control('status',fields), current = configuration(state);
    if (state.running !== true || !current ||
        JSON.stringify({pid:state.pid,runtimeInstanceId:state.setupRepairRuntimeId,applicationSource:state.applicationSource,mode:state.mode,configuration:current}) !== pin)
      throw Error('configuration-changed');
    return state;
  };
  const blockers = [];
  const canGuide = async () => {
    try {
      const observed = await assertOriginal({repair_activity:'true'}), activity = observed.setupRepair?.activity;
      if (activity?.available !== true || activity.pipeline?.available !== true ||
          activity.inputOwnershipObservation !== 'existing-webrtc-session-owners' ||
          !['activeProviderInvocations','activeFolderSyncTransfers','activeWebRtcSessions'].every(key=>Number.isSafeInteger(activity[key]) && activity[key] >= 0) ||
          !['activeLocalReferences','activeExternalReceipts'].every(key=>Number.isSafeInteger(activity.pipeline[key]) && activity.pipeline[key] >= 0))
        throw Error('activity-unavailable');
      if (activity.activeProviderInvocations > 0 || activity.activeFolderSyncTransfers > 0 || activity.activeWebRtcSessions > 0 ||
          activity.pipeline.activeLocalReferences > 0 || activity.pipeline.activeExternalReceipts > 0) {
        blockers.push({...issue('activity','active-work','Existing provider, sync, viewer/input ownership or admitted Pipeline work is active. Retry after it settles; nothing was stopped.'),
          providers:activity.activeProviderInvocations,syncTransfers:activity.activeFolderSyncTransfers,viewers:activity.activeWebRtcSessions,
          localWorkReferences:activity.pipeline.activeLocalReferences,externalReceipts:activity.pipeline.activeExternalReceipts});
        return false;
      }
      return true;
    } catch {
      blockers.push(issue('activity','activity-unavailable','The original runtime or its activity could not be verified. No permission screen was opened.'));
      return false;
    }
  };
  let desktop, browser = {detectionAvailable:false}, state = initial;
  const readDesktop = current => platform === 'darwin'
    ? inspectScreenControl(current,environment,platform)
    : {supported:current.nativeComputerUseHelperAvailable === true,ready:current.nativeComputerUseHelperAvailable === true,
      reason:current.nativeComputerUseHelperAvailable === true?'native-helper-available':'native-helper-unavailable'};
  try {
    desktop = readDesktop(state);
    if (!desktop.ready && interactive && !desktop.requiresUpdate && desktop.supported && await canGuide()) {
      ui.info('Only missing Screen Recording and Accessibility permissions will be requested. Continue only if you own this desktop input and will preserve other prompts; no input reservation is acquired.');
      if (confirm && await confirm('Do you own this desktop input and want to open the required Computer Use permission setup in System Settings?') && await canGuide()) {
        await assertOriginal();
        desktop = await screenControlCommand(control,'setup',{environment,platform});
        state = await assertOriginal();
      } else if (!blockers.some(value=>value.component==='activity')) blockers.push(issue('desktop','permission-guidance-declined','Permission setup was left unchanged.'));
    }
    if (!desktop.ready) blockers.push(issue('desktop',desktop.requiresUpdate?'desktop-update-required':'desktop-control-unavailable',
      desktop.nextAction || 'The existing native Computer Use helper is not ready. Resolve its permissions or normal update before browser repair.'));
    try { browser = await control('browser-status'); } catch { /* Detection remains explicitly unavailable. */ }
    if (browserIssues(browser).length && interactive && desktop.ready && await canGuide()) {
      ui.info('Repair guides missing browser prerequisites. Computer Use permissions may open System Settings; Chrome profile access asks separately. No permission is granted automatically.');
      if (confirm && await confirm('Do you own this desktop input and want to continue browser setup and missing Computer Use permission guidance in the original Chrome profile?') && await canGuide()) {
        await assertOriginal();
        try { browser = await require('./browser-setup.cjs').setupBrowser(control,ui,true,{environment,platform}); }
        catch (error) {
          if (error.cancelled) throw error;
          blockers.push(issue('browser','browser-guidance-incomplete','Browser setup is unfinished. Its existing permissions and registration were preserved; retry when ready.'));
        }
        state = await assertOriginal();
        browser = await control('browser-status');
      } else if (!blockers.some(value=>value.component==='activity')) blockers.push(issue('browser','browser-guidance-declined','Browser setup was left unchanged.'));
    }
    blockers.push(...browserIssues(browser));
    state = await assertOriginal();
  } catch (error) {
    if (error.cancelled) throw error;
    return {...unavailableRepair('preservation-unconfirmed','The runtime or saved configuration changed or became unavailable. No further repair action was taken.'),
      identity:{deviceId:original.deviceId,employeeId:original.employeeId,name:original.name,teamId:original.teamId},
      preservation:{available:true,unchanged:'not-confirmed'}};
  }
  const complete = Boolean(desktop?.ready && browser.installed && browser.enabled && browser.connected && blockers.length === 0);
  return {scope,
    identity:{deviceId:original.deviceId,employeeId:original.employeeId,name:original.name,teamId:original.teamId},
    preservation:{available:true,unchanged:true},
    remoteAccess:{enabled:original.anywhereAccessEnabled,connected:state.connected === true,verification:'status-only'},
    controls:{complete,verification:'status-only',
      desktop:{...desktop,actionVerification:'not-checked'},browser:{...browser,actionVerification:'not-checked'}},
    model:{configuration:'captured',
      system:original.systemModel,employee:original.employeeModel,
      unset:[['system',original.systemModel],['employee',original.employeeModel]].flatMap(([name,value])=>
        ['provider','model','connectionId'].filter(key=>!value[key]).map(key=>name+'.'+key)),
      availability:'not-checked',inference:'not-checked'},
    repair:{complete,blockers}};
}
module.exports = {repairSetup,unavailableRepair};
