import { container } from 'tsyringe';
import { SystemToolsProvider } from './system-tools';

export interface NativeCodexResponseCompletion {
  employeeId: string;
  sessionId: string;
  threadId: string;
  turnId: string;
  itemId: string;
  text: string;
}

/** Internal lifecycle callback, not an executable tool or a second message publisher. */
export function completeNativeCodexResponse(input: NativeCodexResponseCompletion) {
  return container.resolve(SystemToolsProvider).completeNativeCodexResponse(input);
}
