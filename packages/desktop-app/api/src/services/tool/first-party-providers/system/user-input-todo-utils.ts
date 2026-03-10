import type { TodoListSummary } from '../../../chat/session-todo-service';

const DIRECT_USER_INPUT_TODO_PATTERN =
  /(clarify|confirm|provide|share|upload|describe|specify|choose|select|tell me|need .*info|reference|details?|format|scale|constraints?|requirements?|preferences?|pose|style|size)/i;

const LOCATION_WAIT_TODO_PATTERN =
  /((?:get|need|ask(?:ing)? for|wait(?:ing)? for|collect|confirm|use)\s+.*?(?:user'?s|their)?\s*(?:city|state|zip(?:\s*code)?|postal code|neighborhood|address|location|search area))|((?:city|state|zip(?:\s*code)?|postal code|neighborhood|address|location|search area).*(?:from|for).*(?:user|them|Allen))/i;

const RECORDING_WAIT_TODO_PATTERN =
  /(wait(?:ing)? for .*?(?:user|reply|response|message|signal|go[- ]ahead|confirmation|approval|stop)|say .*stop recording|stop recording|end recording|record .*?(?:user|their|the user's).*(?:sing|voice|microphone|audio|humming)|capture .*?(?:singing|humming|performance)|when (?:the user|you|they)(?: are|'re) done|when finished|finish(?:ed|ing)? (?:singing|recording|playing))/i;

export const isUserInputTodoContent = (content: string): boolean => {
  const trimmed = content.trim();
  if (!trimmed) {
    return false;
  }

  return (
    DIRECT_USER_INPUT_TODO_PATTERN.test(trimmed) ||
    LOCATION_WAIT_TODO_PATTERN.test(trimmed) ||
    RECORDING_WAIT_TODO_PATTERN.test(trimmed)
  );
};

export const extractUserInputTodoContents = (summary?: TodoListSummary | null): string[] => {
  if (!summary?.unresolvedItems?.length) {
    return [];
  }

  return summary.unresolvedItems
    .map(item => (typeof item.content === 'string' ? item.content.trim() : ''))
    .filter(content => content.length > 0 && isUserInputTodoContent(content));
};
