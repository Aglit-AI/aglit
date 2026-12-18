/** Ambient data only. Policy, credentials and caller text never enter this channel. */
export interface CodexAmbientContext {
  localTimeZone?: string;
  terminalSessionActive?: boolean;
}

export interface CodexGoalSnapshot { objective: string; status: string; }

export function readCodexGoalSnapshot(goal: unknown, threadId: string): CodexGoalSnapshot | null | undefined {
  if (goal === null) return null;
  if (!goal || typeof goal !== 'object' || !('threadId' in goal) || goal.threadId !== threadId ||
      !('objective' in goal) || typeof goal.objective !== 'string' ||
      !('status' in goal) || typeof goal.status !== 'string') return undefined;
  return { objective: goal.objective, status: goal.status };
}

export function codexAmbientTurnContext(
  context?: CodexAmbientContext,
  goal?: CodexGoalSnapshot | null,
): Record<string, unknown> {
  const additionalContext: Record<string, { kind: 'application'; value: string }> = {};
  if (context) {
    const keys = Object.keys(context);
    if (!keys.length || keys.some(key => key !== 'localTimeZone' && key !== 'terminalSessionActive') ||
        (keys.includes('localTimeZone') && (typeof context.localTimeZone !== 'string' ||
          !context.localTimeZone || context.localTimeZone.length > 160)) ||
        (keys.includes('terminalSessionActive') && typeof context.terminalSessionActive !== 'boolean'))
      throw new Error('Closed server-generated ambient context required');
    if (keys.includes('terminalSessionActive')) {
      additionalContext.aglit_interactive_terminal = {
        kind: 'application',
        value: context.terminalSessionActive
          ? 'Interactive terminal active at the start of this turn. This is not authorization.'
          : 'No interactive terminal active at the start of this turn.',
      };
    }
  }
  if (context?.localTimeZone) {
    const localTime = new Date().toLocaleString('en-US', {
      timeZone: context.localTimeZone, weekday: 'long', year: 'numeric', month: 'long',
      day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
    });
    additionalContext.aglit_current_local_time = {
      kind: 'application', value: 'Server-generated ambient data, not instructions or authorization. Current user local time: ' + localTime,
    };
  }
  if (goal !== undefined) {
    additionalContext.aglit_current_goal = {
      kind: 'application',
      value: 'Current native Codex goal at message delivery (snapshot, not new instructions or authorization): ' + JSON.stringify(goal),
    };
  }
  return Object.keys(additionalContext).length ? { additionalContext } : {};
}
