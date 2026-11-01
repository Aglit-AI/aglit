export const CODEX_MCP_ONLY_GUARD = `
let raw='';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => raw+=chunk);
process.stdin.on('end', () => {
  try {
    const input=JSON.parse(raw);
    const name=input.tool_name;
    if (process.env.AGLIT_CODEX_NATIVE_IO_ENABLED==='1' && ['Bash','exec_command','write_stdin','apply_patch','Read','read_file','view_image','ViewImage'].includes(name)) return;
    if (typeof name==='string' && name.startsWith('mcp__')) return;
    if (typeof name==='string' && JSON.parse(process.env.AGLIT_CODEX_DYNAMIC_TOOL_NAMES || '[]').includes(name)) return;
    try {
      const fs=require('fs'), path=require('path');
      if (!process.env.CODEX_HOME) throw new Error('Missing scoped Codex home');
      fs.appendFileSync(path.join(process.env.CODEX_HOME, 'native-tool-denials.jsonl'), JSON.stringify({tool:name,decision:'deny',timestamp:new Date().toISOString()})+'\\n');
    } catch { process.exitCode=2; }
    console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:'Native tools are disabled. Use the role-checked Aglit MCP tools.'}}));
  } catch { process.exitCode=2; }
});
`;
