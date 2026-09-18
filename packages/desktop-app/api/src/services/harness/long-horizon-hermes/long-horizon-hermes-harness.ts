import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import * as os from 'os';
import type { Harness, HarnessCommand, HarnessEvent, HarnessTurnInput } from '../harness';
import { HermesHarness } from '../hermes/hermes-harness';
import { LONG_HORIZON_BOOTSTRAP } from './loop-bootstrap';

const CONTRACT = [
  'Preserve the user goal and every subsequent user instruction in the task contract.',
  'When the user task or the Aglit agent responsibilities require managing employees, inspect available employees and active runs, delegate bounded tasks through p1_employee, and balance load using actual run state. Record receipts and independently verify employee results. Avoid duplicate dispatch after a crash. The internal LongHorizon manager role alone does not require employee delegation; execute small self-contained tasks directly.',
  'Preserve the agent communication contract: when initial spoken acknowledgement is required, the manager must call p1_system action=speak before other tools. Use speak for concise factual progress updates, never to claim unaudited completion.',
  'Proof acceptance requires inspecting what the evidence actually shows, not merely its existence, size, MIME type, or a success flag. Every proof must demonstrate its specific todo outcome. Open and visually inspect image proofs. File metadata and a MEDIA path do not establish that image pixels reached your context. If no image content is attached and no native image viewer is available, use p1_file action=image_analyze for independent inspection despite provider-specific viewer guidance; if inspection fails, keep the proof unverified. read persisted artifact contents and verify paths and assertions. Reject irrelevant or stale reused evidence and duplicate todos. A terminal screenshot is appropriate for arithmetic only when it clearly shows the computation and output; artifact proof must also show the persisted file path and contents.',
  'Use Aglit todos as the execution checklist. A completed todo requires concrete tool/result evidence and user-visible proof where applicable; cancellation is not proof of completion. Independently inspect the evidence before accepting progress.',
  'Completion requires all requested outcomes, delegation and load balancing obligations, and todo proofs. The harness delivers the user reply in a separate audited handoff; do not respond_to_user or request_clarification during planning, execution, audit, or reply drafting.',
].join('\n');

export class LongHorizonHermesHarness implements Harness {
  readonly id = 'long-horizon-hermes' as const;
  private readonly hermes = new HermesHarness();

  private root(input: HarnessTurnInput): string {
    const key = createHash('sha256')
      .update(input.turnId || input.prompt || 'resume')
      .digest('hex')
      .slice(0, 24);
    return path.join(input.sessionPath, '.long-horizon-hermes', key);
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
          role === 'handoff'
            ? 'Deliver the accepted result using the Aglit system tool.'
            : 'Your prose is internal harness state. Do not deliver a user handoff.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        env: { ...input.env, AGLIT_LONG_HORIZON_ROLE: role },
      };
      this.hermes.prepare(roleInput);
      const command = this.hermes.buildCommand(roleInput);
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
    return this.hermes.parseLine(line);
  }
  readPersistedNativeSessionId(_sessionPath: string): null {
    return null;
  }
  persistNativeSessionId(_sessionPath: string, _nativeSessionId: string): void {}
}
