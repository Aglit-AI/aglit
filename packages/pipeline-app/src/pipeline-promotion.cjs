'use strict';
const conflict = message => Object.assign(Error(message), {code:'PIPELINE_CONFLICT'});
function promotionNodes(run, environment) {
  if (typeof environment !== 'string' || !/^[a-zA-Z0-9._:-]+(?:\/[a-zA-Z0-9._:-]+)*$/.test(environment) || environment.length > 200 || environment.split('/').some(part=>part==='.'||part==='..'))
    throw Error('Invalid pipeline promotion environment');
  const target = environment === 'prod' ? 'production' : environment;
  const stages = run.nodes.filter(node => !node.workflow);
  const exact = stages.filter(node => node.key === target);
  const matched = exact.length ? exact : stages.filter(node => node.stageId === target || node.name?.toLowerCase() === target.toLowerCase());
  const nodes = matched.length || target !== 'production' ? matched : stages.filter(node => node.manualApproval === true);
  if (!nodes.length) throw conflict('Promotion stage not found; use its exact stage ID or branch/stage path');
  return nodes;
}
function isRunPromoted(run, key) {
  const grant = run.promotions?.[key];
  return Boolean(grant && grant.runId === run.id && grant.sourceCommit === run.sourceCommit && grant.configRevision === run.configRevision);
}
function assertPromotionEligible(run, nodes) {
  const commands = new Map(run.commands.map(command => [command.id,command]));
  // Approval records intent for this exact candidate. The scheduler retains
  // dependency, pause, native-closure and execution admission checks at launch.
  for (const node of nodes) {
    const command = commands.get(node.key);
    if (command?.status !== 'pending' || command.cancelRequestedAt || command.retryAt || command.capacityRetryAt ||
        command.resourceRepair || command.repair || command.attempts.length)
      throw conflict('Promotion requires an unstarted pending stage: '+node.key);
  }
}
function promotionPrerequisitesComplete(run, node) {
  const commands = new Map(run.commands.map(command => [command.id,command]));
  const plan = new Map(run.nodes.map(item => [item.key,item]));
  const checked = new Set();
  function complete(key) {
    if (checked.has(key)) return true;
    const command = commands.get(key), parent = plan.get(key);
    if (!parent || command?.status !== 'succeeded' || command.cancelRequestedAt ||
        command.attempts.some(attempt => attempt.closureConfirmed !== true)) return false;
    checked.add(key);
    return parent.needs.every(complete);
  }
  return node.needs.every(complete);
}
module.exports = {promotionNodes,isRunPromoted,assertPromotionEligible,promotionPrerequisitesComplete};
