import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import * as os from 'os';
import type {
  Harness,
  HarnessCommand,
  HarnessEvent,
  HarnessId,
  HarnessTurnInput,
} from '../harness';
import { HermesHarness } from '../hermes/hermes-harness';
import { LONG_HORIZON_BOOTSTRAP } from './loop-bootstrap';

const CONTRACT = [
  'Preserve the user goal and every subsequent user instruction in the task contract.',
  'When the user task or the Aglit agent responsibilities require managing employees, inspect available employees and active runs, delegate bounded tasks through p1_employee, and balance load using actual run state. Record receipts and independently verify employee results. Avoid duplicate dispatch after a crash. The internal LongHorizon manager role alone does not require employee delegation; execute small self-contained tasks directly.',
  'Preserve the agent communication contract: when initial spoken acknowledgement is required, the manager must call p1_system action=speak before other tools. Use speak for concise factual progress updates, never to claim unaudited completion.',
  'Proof acceptance requires inspecting what the evidence actually shows, not merely its existence, size, MIME type, or a success flag. Every proof must demonstrate its specific todo outcome. Open and visually inspect image proofs. File metadata and a MEDIA path do not establish that image pixels reached your context. If no image content is attached and no native image viewer is available, retrieve the current p1_file action schema. For text-only image evidence, action=image_to_text can independently inspect the depicted text; OCR does not establish visual layout correctness. If pixel inspection is unavailable for a visual requirement, keep that proof unverified. read persisted artifact contents and verify paths and assertions. Reject irrelevant or stale reused evidence and duplicate todos. A terminal screenshot is appropriate for arithmetic only when it clearly shows the computation and output; artifact proof must also show the persisted file path and contents.',
  'Todo ownership is enforced: checklist administration is a permitted manager planning action, not executor implementation. Perform it directly in the manager episode; never route it to an executor or claim delegation changes the executor role. The manager alone creates the Aglit checklist using p1_todo/add after inspecting existing todos to avoid duplicates. The executor implements work and records evidence but cannot add or complete todos. The auditor alone calls p1_todo/mark_done after independently inspecting the persisted outcome and proof against each acceptance criterion. Do not bypass backend proof checks. Leave failed or unverified outcomes pending. A completed todo requires concrete tool/result evidence and user-visible proof where applicable; cancellation is not completion.',
  'Completion requires all requested outcomes, delegation and load balancing obligations, and todo proofs. The harness delivers the user reply in a separate audited handoff; do not respond_to_user or request_clarification during planning, execution, audit, or reply drafting.',
].join('\n');

export class LongHorizonHarness implements Harness {
  constructor(
    readonly id: HarnessId,
    private readonly native: Harness,
    private readonly nativeFormat: 'hermes' | 'codex'
  ) {}

  private root(input: HarnessTurnInput): string {
    const key = createHash('sha256')
      .update(input.turnId || input.prompt || 'resume')
      .digest('hex')
      .slice(0, 24);
    return path.join(input.sessionPath, `.${this.id}`, key);
  }

  prepare(input: HarnessTurnInput): void {
    const root = this.root(input);
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const taskPath = path.join(root, 'task.txt');
    // Keep the original goal on closeout retries, even if the caller now supplies
    // only a recovery instruction. New user turns receive their own ledger.
    if (!fs.existsSync(taskPath)) fs.writeFileSync(taskPath, input.prompt, { mode: 0o600 });
    const roles: Record<string, HarnessCommand> = {};
    for (const role of ['manager', 'executor', 'auditor', 'final_response', 'handoff']) {
      const roleInput: HarnessTurnInput = {
        ...input,
        sessionPath: path.join(root, 'roles', role),
        prompt: '',
        resumeNativeSessionId: null,
        imagePath: role === 'executor' ? input.imagePath : null,
        instructions: [
          input.instructions,
          CONTRACT,
          'Every Aglit MCP call requires x_aglit_ai_tool_reason explaining how the action helps the user. Preserve the field in every call.',
          `You are the LongHorizon ${role} role. Follow the role output format in the episode prompt.`,
          ['auditor', 'final_response', 'handoff'].includes(role)
            ? 'The initial spoken acknowledgement belongs to the manager and must not be repeated here. Do not call speak. Drafting is read-only; the auditor may additionally mark independently verified todos done, and the handoff may additionally use respond_to_user or request_clarification.'
            : 'The initial spoken acknowledgement belongs to the first manager episode, not every fresh role context. Executor progress speech is optional and must not repeat the initial acknowledgement.',
          role === 'handoff'
            ? 'Deliver the accepted result using the Aglit system tool.'
            : 'Your prose is internal harness state. Do not deliver a user handoff.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        env: { ...input.env, AGLIT_LONG_HORIZON_ROLE: role },
      };
      fs.mkdirSync(roleInput.sessionPath, { recursive: true, mode: 0o700 });
      this.native.prepare(roleInput);
      const command = this.native.buildCommand(roleInput);
      // HermesHarness normally continues a native session. LongHorizon supplies
      // verified state to fresh contexts instead. Remove native continue flags.
      const args: string[] = [];
      for (let i = 0; i < command.args.length; i++) {
        if (command.args[i] === '--continue') {
          i++;
          continue;
        }
        if (command.args[i] === '--create-if-missing') continue;
        args.push(command.args[i]);
      }
      // Preserve Hermes MCP discovery guidance and its role-specific finish instruction.
      roles[role] = { ...command, args };
    }
    const maxRounds = Number(input.env.AGLIT_LONG_HORIZON_MAX_ROUNDS || 25);
    if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 1000) {
      throw new Error('AGLIT_LONG_HORIZON_MAX_ROUNDS must be an integer from 1 to 1000');
    }
    const spec = {
      root,
      workspace: input.workingDirectory,
      task: fs.readFileSync(taskPath, 'utf8') + '\n\nAcceptance obligations:\n' + CONTRACT,
      roles,
      native_format: this.nativeFormat,
      max_rounds: maxRounds,
    };
    const specPath = path.join(root, 'invocation.json');
    fs.writeFileSync(specPath, JSON.stringify(spec), { mode: 0o600 });
  }

  buildCommand(input: HarnessTurnInput): HarnessCommand {
    const python =
      input.env.AGLIT_LONG_HORIZON_PYTHON ||
      path.join(
        os.homedir(),
        '.aglit-ai',
        'runtimes',
        'long-horizon-hermes',
        process.platform === 'win32' ? 'Scripts' : 'bin',
        process.platform === 'win32' ? 'python.exe' : 'python'
      );
    if (!fs.existsSync(python)) {
      throw new Error(
        'LongHorizon runtime missing. Run python3 scripts/dev/setup-long-horizon-hermes.py or set AGLIT_LONG_HORIZON_PYTHON to a pinned lh-harness runtime.'
      );
    }
    return {
      command: python,
      args: ['-c', LONG_HORIZON_BOOTSTRAP, path.join(this.root(input), 'invocation.json')],
      cwd: input.workingDirectory,
      env: input.env,
    };
  }

  parseLine(line: string): HarnessEvent | null {
    return this.native.parseLine(line);
  }
  readPersistedNativeSessionId(_sessionPath: string): null {
    return null;
  }
  persistNativeSessionId(_sessionPath: string, _nativeSessionId: string): void {}
}

export class LongHorizonHermesHarness extends LongHorizonHarness {
  constructor() {
    super('long-horizon-hermes', new HermesHarness(), 'hermes');
  }
}
