import { spawn } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';

/**
 * REAL E2E Test for Software Engineer Agent
 * Uses the pre-built CLI to actually execute example phrases
 */

const CLI_PATH = path.resolve(__dirname, '../../packages/desktop-app/cli/dist/index.js');
const SESSION_DIR = path.resolve(__dirname, '../../.test-sessions');
const TEST_TIMEOUT = 180000; // 3 minutes

interface TestResult {
  output: string;
  toolsUsed: string[];
  success: boolean;
  sessionId?: string;
}

// Ensure session directory exists
if (!fs.existsSync(SESSION_DIR)) {
  fs.mkdirSync(SESSION_DIR, { recursive: true });
}

const runCliCommand = async (
  agent: string,
  command: string,
  timeoutMs: number = 60000
): Promise<TestResult> => {
  return new Promise((resolve, reject) => {
    // Use 'hidden' to prevent tests from appearing in recent conversations
    const sessionId = 'hidden';
    const logFile = path.join(SESSION_DIR, `${sessionId}.log`);
    const logStream = fs.createWriteStream(logFile);

    console.log(`\n🚀 Running: "${command}"`);
    console.log(`   Session: ${sessionId}`);
    console.log(`   Log: ${logFile}`);

    const cliProcess = spawn('node', [
      CLI_PATH,
      '-p', 'gemini',
      '-a', agent,
      '--one-shot', command,
      '--verbose'
    ], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        AGLIT_SESSION_ID: sessionId,
      }
    });

    let output = '';
    let errorOutput = '';
    const toolsUsed = new Set<string>();

    cliProcess.stdout?.on('data', (data: Buffer) => {
      const text = data.toString();
      output += text;
      logStream.write(text);

      // Extract tool names from output
      const toolMatches = text.match(/p1_[a-z_]+/g);
      if (toolMatches) {
        toolMatches.forEach(tool => toolsUsed.add(tool));
      }

      // Show partial output
      if (text.includes('✓') || text.includes('Tool:')) {
        process.stdout.write(text);
      }
    });

    cliProcess.stderr?.on('data', (data: Buffer) => {
      const text = data.toString();
      errorOutput += text;
      logStream.write(`[STDERR] ${text}`);
    });

    const timer = setTimeout(() => {
      cliProcess.kill();
      logStream.end();
      reject(new Error(`Test timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    cliProcess.on('close', (code: number | null) => {
      clearTimeout(timer);
      logStream.end();

      console.log(`\n   Exit code: ${code}`);
      console.log(`   Tools used: ${Array.from(toolsUsed).join(', ')}`);
      console.log(`   Output saved to: ${logFile}\n`);

      resolve({
        output: output + errorOutput,
        toolsUsed: Array.from(toolsUsed),
        success: code === 0,
        sessionId,
      });
    });

    cliProcess.on('error', (error: Error) => {
      clearTimeout(timer);
      logStream.end();
      reject(error);
    });
  });
};

describe('Software Engineer Agent - Real E2E Tests', () => {
  jest.setTimeout(TEST_TIMEOUT);

  test('Example 1: Simple terminal command', async () => {
    console.log('\n📁 Test: List files using terminal\n');

    const result = await runCliCommand(
      'software-engineer-agent',
      'Use the terminal to list files in the current directory with ls -la',
      90000
    );

    // Verify command completed
    expect(result.success || result.toolsUsed.length > 0).toBe(true);

    // Verify terminal tools were used
    const hasTerminalTools = result.toolsUsed.some(tool =>
      tool.startsWith('p1_terminal_')
    );

    console.log(`✓ Terminal tools used: ${hasTerminalTools}`);
    console.log(`✓ Total tools: ${result.toolsUsed.length}`);

    expect(hasTerminalTools).toBe(true);
  });

  test('Example 2: Create simple HTML file', async () => {
    console.log('\n🌐 Test: Create simple HTML file\n');

    const result = await runCliCommand(
      'software-engineer-agent',
      'Create a simple HTML file called test.html with "Hello World" and show me the contents',
      90000
    );

    // Verify tools were used
    expect(result.toolsUsed.length).toBeGreaterThan(0);

    const hasTerminalTools = result.toolsUsed.some(tool =>
      tool.startsWith('p1_terminal_')
    );

    console.log(`✓ Terminal tools used: ${hasTerminalTools}`);
    console.log(`✓ Total tools: ${result.toolsUsed.length}`);

    // Should use terminal to create file
    expect(hasTerminalTools).toBe(true);
  });

  test('Example 3: Browser navigation (dry run)', async () => {
    console.log('\n🌐 Test: Browser navigation concept\n');

    const result = await runCliCommand(
      'software-engineer-agent',
      'Tell me what tools you would use to open a browser and navigate to google.com',
      60000
    );

    // Should at least respond
    expect(result.output.length).toBeGreaterThan(0);

    // Check if it mentions browser tools in the response
    const mentionsBrowser = result.output.toLowerCase().includes('browser') ||
                           result.output.includes('p1_browser');

    console.log(`✓ Mentions browser: ${mentionsBrowser}`);
    console.log(`✓ Output length: ${result.output.length} chars`);

    expect(mentionsBrowser).toBe(true);
  });

  afterAll(() => {
    console.log(`\n📂 Test session logs saved to: ${SESSION_DIR}\n`);
  });
});
