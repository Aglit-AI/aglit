import type { GoogleCalendarToolOutput } from '../shared/action-tool-types';

type RunCreateEventAutomation = () => Promise<unknown>;

export const runCreateEventAction = async (
  hasAutomationInput: boolean,
  runCreateEventAutomation: RunCreateEventAutomation
): Promise<GoogleCalendarToolOutput['data'] | undefined> => {
  if (!hasAutomationInput) return undefined;
  const result = await runCreateEventAutomation();
  return { createEvent: result } as GoogleCalendarToolOutput['data'];
};
