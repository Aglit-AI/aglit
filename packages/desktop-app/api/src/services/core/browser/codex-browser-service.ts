import { CodexComputerService } from '../codex-computer-service';

/** Uses the preinstalled Codex extension. Native app elicitation is denied. */
export class CodexBrowserService extends CodexComputerService {
  constructor() { super(true); }
}
