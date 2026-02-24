import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildDefaultBrowserWindowIdForTest, composeToolReasonForTest, finalizeWebToolOutput, resetWebToolRuntimeState, resolveBrowserSelectFilePathForTest, runTool, } from './runtime.js';
describe('web tool runtime wrapper', () => {
    const testUserDataPath = path.join(os.tmpdir(), `aglit-web-tools-runtime-test-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    beforeEach(() => {
        resetWebToolRuntimeState();
        process.env.AGLIT_USER_DATA_PATH = testUserDataPath;
        process.env.AGLIT_AGENT_ID = 'root-agent';
        process.env.AGLIT_SESSION_ID = 'runtime-test-session';
    });
    afterEach(() => {
        delete process.env.AGLIT_SDK_IPC_CONFIG_PATH;
        delete process.env.AGLIT_USER_DATA_PATH;
        delete process.env.AGLIT_AGENT_ID;
        delete process.env.AGLIT_SESSION_ID;
        delete process.env.CUSTOM_TOOL_ID;
        resetWebToolRuntimeState();
    });
    it('adds tabId from windowId for normalized outputs', () => {
        const result = finalizeWebToolOutput({
            success: true,
            action: 'open',
            windowId: 'window-123',
        });
        expect(result.windowId).toBe('window-123');
        expect(result.tabId).toBe('window-123');
        expect(result.recoveryContextFile?.sessionPath).toContain('agents/root-agent/sessions/runtime-test-session/artifacts/web-tool-recovery/');
        expect(typeof result.recoveryContextFile?.absolutePath).toBe('string');
        expect(fs.existsSync(result.recoveryContextFile?.absolutePath || '')).toBe(true);
    });
    it('includes child-tool errors and continuation hint on failure', async () => {
        process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(os.tmpdir(), `missing-ipc-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
        await expect(runTool({
            toolName: 'p1_browser',
            args: { action: 'navigate', windowId: 'window-abc', reuseWindowId: true },
            reason: 'Test run',
        })).rejects.toThrow();
        const result = finalizeWebToolOutput({
            success: false,
            action: 'open',
            error: 'Navigation failed.',
        });
        expect(result.windowId).toBe(buildDefaultBrowserWindowIdForTest());
        expect(result.tabId).toBe(buildDefaultBrowserWindowIdForTest());
        expect(Array.isArray(result.childToolErrors)).toBe(true);
        expect(result.childToolErrors?.[0]?.toolName).toBe('p1_browser');
        expect(String(result.error)).toContain('Child tool failure:');
        expect(result.continuationHint).toContain(`windowId="${buildDefaultBrowserWindowIdForTest()}"`);
        expect(result.recoveryContextFile?.absolutePath).toBeTruthy();
        const raw = fs.readFileSync(result.recoveryContextFile.absolutePath, 'utf8');
        const persisted = JSON.parse(raw);
        expect(persisted.windowId).toBe(buildDefaultBrowserWindowIdForTest());
        expect(persisted.tabId).toBe(buildDefaultBrowserWindowIdForTest());
        expect(persisted.lastFailedCall?.toolName).toBe('p1_browser');
        expect((persisted.recentToolCalls || []).length).toBeGreaterThan(0);
        expect(persisted.observedToolNames).toContain('p1_browser');
        expect(persisted.customToolId).toBe('unknown-web-tool');
    });
    it('prefers child reason when parent reason is set', () => {
        expect(composeToolReasonForTest('Child action detail', 'Parent reason')).toBe('Child action detail');
    });
    it('uses child reason when no parent reason is set', () => {
        expect(composeToolReasonForTest('Child action detail')).toBe('Child action detail');
    });
    it('falls back to parent reason when child reason is blank', () => {
        expect(composeToolReasonForTest('   ', 'Parent reason')).toBe('Parent reason');
    });
    it('resolves relative select_file paths from the active session root when available', () => {
        const relativePath = path.join('browsers', '123', 'screenshots', 'input.png');
        const sessionFilePath = path.join(testUserDataPath, 'agents', 'root-agent', 'sessions', 'runtime-test-session', relativePath);
        fs.mkdirSync(path.dirname(sessionFilePath), { recursive: true });
        fs.writeFileSync(sessionFilePath, Buffer.from('test'));
        const resolved = resolveBrowserSelectFilePathForTest(relativePath);
        expect(resolved).toBe(sessionFilePath);
    });
    it('keeps absolute select_file paths unchanged', () => {
        const absolutePath = path.join(os.tmpdir(), 'aglit-runtime-absolute-input.png');
        const resolved = resolveBrowserSelectFilePathForTest(absolutePath);
        expect(resolved).toBe(absolutePath);
    });
    it('keeps Windows-style absolute select_file paths unchanged', () => {
        const windowsPath = 'C:\\Users\\allen\\Pictures\\input.png';
        const resolved = resolveBrowserSelectFilePathForTest(windowsPath);
        expect(resolved).toBe(windowsPath);
    });
    it('keeps URL-based select_file paths unchanged', () => {
        const urlPath = 'https://example.com/image.webp?token=abc123';
        const resolved = resolveBrowserSelectFilePathForTest(urlPath);
        expect(resolved).toBe(urlPath);
    });
    it('resolves file:// select_file paths into local paths', () => {
        const absolutePath = path.join(os.tmpdir(), `aglit-runtime-file-url-${Date.now()}.png`);
        const fileUrl = `file://${absolutePath}`;
        const resolved = resolveBrowserSelectFilePathForTest(fileUrl);
        expect(resolved).toBe(absolutePath);
    });
    it('auto-assigns a dedicated browser windowId for first navigate calls', async () => {
        process.env.CUSTOM_TOOL_ID = 'custom_web_meshy_ai';
        process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(os.tmpdir(), `missing-ipc-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
        await expect(runTool({
            toolName: 'p1_browser',
            args: { action: 'navigate', url: 'https://app.meshy.ai' },
            reason: 'Test dedicated browser context',
        })).rejects.toThrow();
        const result = finalizeWebToolOutput({
            success: false,
            action: 'open',
            error: 'Navigation failed.',
        });
        expect(result.windowId).toBe(buildDefaultBrowserWindowIdForTest());
        expect(result.tabId).toBe(buildDefaultBrowserWindowIdForTest());
        expect(result.windowId).toContain('web-auto-custom-web-meshy-ai');
    });
    it('overrides caller windowId on first navigate unless explicit reuse is requested', async () => {
        process.env.CUSTOM_TOOL_ID = 'custom_web_meshy_ai';
        process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(os.tmpdir(), `missing-ipc-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
        await expect(runTool({
            toolName: 'p1_browser',
            args: { action: 'navigate', windowId: 'caller-window-1', url: 'https://app.meshy.ai' },
            reason: 'Test no tab hijack',
        })).rejects.toThrow();
        const result = finalizeWebToolOutput({
            success: false,
            action: 'open',
            error: 'Navigation failed.',
        });
        expect(result.windowId).toBe(buildDefaultBrowserWindowIdForTest());
        expect(result.windowId).not.toBe('caller-window-1');
    });
    it('still isolates first navigate even when reuseWindowId=true', async () => {
        process.env.CUSTOM_TOOL_ID = 'custom_web_meshy_ai';
        process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(os.tmpdir(), `missing-ipc-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
        await expect(runTool({
            toolName: 'p1_browser',
            args: {
                action: 'navigate',
                windowId: 'caller-window-2',
                url: 'https://app.meshy.ai',
                reuseWindowId: true,
            },
            reason: 'Test explicit window reuse isolation',
        })).rejects.toThrow();
        const result = finalizeWebToolOutput({
            success: false,
            action: 'open',
            error: 'Navigation failed.',
        });
        expect(result.windowId).toBe(buildDefaultBrowserWindowIdForTest());
        expect(result.windowId).not.toBe('caller-window-2');
    });
});
