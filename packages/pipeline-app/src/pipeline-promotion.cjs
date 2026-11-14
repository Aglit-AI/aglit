'use strict';
const conflict = message => Object.assign(Error(message), {code:'PIPELINE_CONFLICT'});
function promotionNodes(run, environment) {
  if (typeof environment !== 'string' || !/^[a-zA-Z0-9._:-]+(?:\/[a-zA-Z0-9._:-]+)*$/.test(environment) || environment.length > 200 || environment.split('/').some(part=>part==='.'||part==='..'))
    throw Error('Invalid pipeline promotion environment');
  const target = environment === 'prod' ? 'production' : environment;
  const stages = run.nodes.filter(node => !node.workflow);
  const exact = stages.filter(node => node.key === target);
  const nodes = exact.length ? exact : stages.filter(node => node.stageId === target || node.name?.toLowerCase() === target.toLowerCase());
  if (!nodes.length) throw conflict('Promotion stage not found; use its exact stage ID or branch/stage path');
  return nodes;
}
function isRunPromoted(run, key) {
  const grant = run.promotions?.[key];
  return Boolean(grant && grant.runId === run.id && grant.sourceCommit === run.sourceCommit && grant.configRevision === run.configRevision);
}
function assertPromotionReady(run, nodes) {
  const commands = new Map(run.commands.map(command => [command.id,command]));
  const plan = new Map(run.nodes.map(node => [node.key,node]));
  const checked = new Set();
  function dependency(key) {
    if (checked.has(key)) return;
    checked.add(key);
    const command = commands.get(key), node = plan.get(key);
    if (!node || command?.status !== 'succeeded' || command.cancelRequestedAt ||
        command.attempts.some(attempt => attempt.closureConfirmed !== true))
      throw conflict('Promotion prerequisites have not completed successfully: '+key);
    for (const parent of node.needs) dependency(parent);
  }
  for (const node of nodes) {
    const command = commands.get(node.key);
    if (command?.status !== 'pending' || command.cancelRequestedAt || command.retryAt || command.capacityRetryAt ||
        command.resourceRepair || command.repair || command.attempts.length)
      throw conflict('Promotion requires an unstarted pending stage: '+node.key);
    for (const parent of node.needs) dependency(parent);
  }
}
module.exports = {promotionNodes,isRunPromoted,assertPromotionReady};
