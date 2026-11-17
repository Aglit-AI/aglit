import type { managementComponents } from '../../../../shared-ui/src/management/index';

/** Shared by the Pipeline page and saved tool previews; contains no controls. */
export function pipelineStageComponents({ element, append }: Pick<ReturnType<typeof managementComponents>, 'element' | 'append'>) {
  function statusBadge(status: string, running = false) {
    const state = ['Ready', 'Success', 'Passed', 'Retry completed'].includes(status) ? 'good' : ['Blocked', 'Failed', 'Needs attention', 'Retry rejected', 'Retry uncertain'].includes(status) ? 'failed' : status === 'Paused' ? 'blocked' : running ? 'running' : '';
    return element('span', status, 'status ' + state + (running ? ' stage-activity' : ''));
  }
  function stageCard(name: string, status: string, text: string, running = false) {
    const card = element('section', undefined, 'workflow-row release-stage' + (running ? ' is-running' : ''));
    card.dataset.stepStatus = status;
    card.setAttribute('aria-label', name + ': ' + status);
    append(card, element('h3', name), statusBadge(status, running));
    if (text) append(card, element('small', text, 'workflow-detail'));
    return card;
  }
  return { statusBadge, stageCard };
}
