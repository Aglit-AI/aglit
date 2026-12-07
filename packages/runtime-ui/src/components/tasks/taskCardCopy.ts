type TaskCardCopy = { outcome: string; next: string };

export function taskCardCopy(raw: string): TaskCardCopy | null {
  if (/has no verified route for the requested model/i.test(raw)) return {
    outcome: 'This task could not start because the team’s shared AI accounts do not offer the chosen model. Nothing was changed.',
    next: 'You need to: choose another model on the task card, or add an account that offers it at Settings → Models.',
  };
  if (/Claude Code\s+[\d.]+\s+does not support this model/i.test(raw)) return {
    outcome: 'This task could not start because the Claude app on the task’s computer is too old for the chosen model. Nothing was changed.',
    next: 'You need to: update Claude on that computer, then press Resume on the task card.',
  };
  if (/native history exceeds[^\n]*reassignment limit/i.test(raw)) return {
    outcome: 'This task could not move because its chat history is too large to send. It is still on its original computer and nothing was lost.',
    next: 'You need to: press Resume on the task card on the original computer, or start a fresh task for the remaining work.',
  };
  if (/^task reassignment$|^reassigning task:/i.test(raw.trim())) return {
    outcome: 'Moving to another computer. The task has not started there yet.',
    next: 'Nothing needed from you',
  };
  if (/replied without completing the task/i.test(raw)) return {
    outcome: 'The employee stopped before finishing and did not say why.',
    next: 'You need to: open the chat to read its last message, or press Resume on the task card.',
  };
  if (/queued its chat and is awaiting assistant execution/i.test(raw)) return {
    outcome: 'In line, not started yet.',
    next: 'Nothing needed from you',
  };
  if (/waiting on a durable wake-up|durable wait scheduled/i.test(raw)) return {
    outcome: 'Paused until the next automatic check.',
    next: 'Nothing needed from you',
  };
  const commitUpdate = /^(?:commit +)?[a-f0-9]{7,40}(?=[:\s]|$)[\s:–—-]*([^\n]*)/i.exec(raw.trim());
  if (commitUpdate) {
    const reportedOutcome = commitUpdate[1].trim();
    const outcome = /^tests passed[.]?$/i.test(reportedOutcome)
      ? 'The checks passed for the reported code change.'
      : /^build passed[.]?$/i.test(reportedOutcome)
        ? 'The reported code change built successfully.'
        : /^ready for review[.]?$/i.test(reportedOutcome)
          ? 'The reported code change is ready for review.'
          : 'The employee reported a code change. This update does not confirm whether the task is finished.';
    return {
      outcome,
      next: 'You need to: open the task chat to check what changed.',
    };
  }
  return null;
}
