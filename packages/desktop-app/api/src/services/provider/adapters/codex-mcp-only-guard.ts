export const CODEX_MCP_ONLY_GUARD = `
let raw='';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => raw+=chunk);
process.stdin.on('end', () => {
  try {
    const input=JSON.parse(raw);
    const policy=process.argv[2] ? JSON.parse(Buffer.from(process.argv[2], 'base64url').toString('utf8')) : null;
    const name=input.tool_name;
    // These built-ins manage only the current Codex thread or its input waiter.
    if (['request_user_input','get_goal','create_goal','update_goal'].includes(name)) return;
    if ((policy ? policy.nativeIoEnabled===true : process.env.AGLIT_CODEX_NATIVE_IO_ENABLED==='1') && ['Bash','exec_command','write_stdin','apply_patch','Read','read_file','view_image','ViewImage'].includes(name)) return;
    // Read-only mode: the read guard hook validates every shell command separately.
    if ((policy ? policy.nativeReadEnabled===true : process.env.AGLIT_CODEX_NATIVE_READ_ENABLED==='1') && ['Bash','exec_command','view_image','ViewImage'].includes(name)) return;
    if (typeof name==='string' && name.startsWith('mcp__')) return;
    if (typeof name==='string' && (policy ? policy.tools : JSON.parse(process.env.AGLIT_CODEX_DYNAMIC_TOOL_NAMES || '[]')).includes(name)) return;
    try {
      const fs=require('fs'), path=require('path');
      const home=policy ? policy.home : process.env.CODEX_HOME;
      if (!home || !path.isAbsolute(home)) throw new Error('Missing scoped Codex home');
      fs.appendFileSync(path.join(home, 'native-tool-denials.jsonl'), JSON.stringify({tool:name,decision:'deny',timestamp:new Date().toISOString()})+'\\n');
    } catch { process.exitCode=2; }
    console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:'Native tools are disabled. Use the role-checked Aglit MCP tools.'}}));
  } catch { process.exitCode=2; }
});
`;
