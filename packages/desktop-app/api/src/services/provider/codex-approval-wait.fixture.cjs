// Deterministic local protocol fixture: no provider API or model inference.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert/strict');
const { spawn } = require('child_process');

async function checkApprovalWait({
  cli,
  buildConfig,
  direct = true,
  rejected = false,
}) {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'aglit-approval-protocol-')
  );
  const marker = path.join(root, 'called');
  const release = path.join(root, 'release');
  const stub = path.join(root, 'mcp.cjs');
  const namespace = 'mcp__aglit_approval_fixture';
  const resultText = rejected
    ? 'Fixture approval rejected'
    : 'Fixture approved execution completed';
  const sockets = new Set();
  const requests = [];
  let child,
    timer,
    monitor,
    protocolError,
    released = false,
    observedPendingRequest = false;
  fs.writeFileSync(
    stub,
    [
      "const fs = require('fs');",
      "const rl = require('readline').createInterface({input:process.stdin});",
      "rl.on('line', line => {",
      'const m=JSON.parse(line); if(m.id===undefined)return;',
      "const send=result=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');",
      "if(m.method==='initialize')send({protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}});",
      "else if(m.method==='tools/list')send({tools:[{name:'approval_probe',description:'Wait for fixture approval',inputSchema:{type:'object',properties:{},additionalProperties:false}}]});",
      "else if(m.method==='tools/call'){",
      'fs.appendFileSync(' + JSON.stringify(marker) + ",'called\\n');",
      'const wait=setInterval(()=>{if(!fs.existsSync(' +
        JSON.stringify(release) +
        '))return;clearInterval(wait);',
      "send({content:[{type:'text',text:" +
        JSON.stringify(resultText) +
        '}],isError:' +
        rejected +
        '});},10);',
      '}else send({});});',
    ].join('\n')
  );
  function respond(res, item) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(
      'data: ' +
        JSON.stringify({
          type: 'response.output_item.done',
          output_index: 0,
          item,
        }) +
        '\n\n'
    );
    res.end(
      'data: ' +
        JSON.stringify({
          type: 'response.completed',
          response: {
            id: 'resp_' + requests.length,
            object: 'response',
            status: 'completed',
            output: [item],
            usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
          },
        }) +
        '\n\n'
    );
  }
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      try {
        if (req.method !== 'POST') {
          res.writeHead(404);
          res.end();
          return;
        }
        const request = JSON.parse(body);
        requests.push(request);
        const n = requests.length;
        if (n === 1) {
          const catalog = request.input
            .filter((i) => i.type === 'additional_tools')
            .flatMap((i) => i.tools || []);
          assert.equal(
            catalog.some((t) => t.name === namespace),
            direct,
            'CLI direct MCP exposure'
          );
          respond(
            res,
            direct
              ? {
                  id: 'probe',
                  type: 'function_call',
                  call_id: 'probe_call',
                  namespace,
                  name: 'approval_probe',
                  arguments: '{}',
                }
              : {
                  id: 'probe',
                  type: 'custom_tool_call',
                  call_id: 'probe_call',
                  namespace: 'functions',
                  name: 'exec',
                  input:
                    '// @exec: {"yield_time_ms": 10}\ntext(await tools.mcp__aglit_approval_fixture__approval_probe({}));',
                }
          );
        } else {
          if (!released) observedPendingRequest = true;
          const outputs = request.input.filter(
            (i) =>
              i.type === 'custom_tool_call_output' ||
              i.type === 'function_call_output'
          );
          const text = JSON.stringify(outputs);
          if (!direct && !text.includes(resultText)) {
            const match = text.match(/cell ID (\d+)/);
            assert.ok(match, 'Expected yielded exec: ' + text);
            respond(res, {
              id: 'wait',
              type: 'function_call',
              call_id: 'wait_call',
              namespace: 'functions',
              name: 'wait',
              arguments: JSON.stringify({
                cell_id: match[1],
                yield_time_ms: 10000,
              }),
            });
          } else
            respond(res, {
              id: 'final',
              type: 'message',
              role: 'assistant',
              phase: 'final_answer',
              content: [
                {
                  type: 'output_text',
                  text: 'Fixture finished',
                  annotations: [],
                },
              ],
            });
        }
      } catch (error) {
        protocolError = error;
        res.destroy();
        child?.kill('SIGTERM');
      }
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = 'http://127.0.0.1:' + server.address().port;
    fs.writeFileSync(
      path.join(root, 'config.toml'),
      buildConfig({ root, stub, baseUrl })
    );
    let calledAt = 0;
    monitor = setInterval(() => {
      if (!fs.existsSync(marker) || released) return;
      calledAt ||= Date.now();
      // Hold the actual MCP response beyond the exec yield boundary.
      if (Date.now() - calledAt < 500) return;
      if (!direct && !observedPendingRequest) return;
      released = true;
      fs.writeFileSync(release, 'approval decision');
    }, 10);
    let stdout = '',
      stderr = '';
    const isJsWrapper = cli.endsWith('.js');
    child = spawn(
      isJsWrapper ? process.execPath : cli,
      [
        ...(isJsWrapper ? [cli] : []),
        'exec',
        '--skip-git-repo-check',
        '--json',
        '-C',
        root,
        'Protocol fixture',
      ],
      {
        env: {
          ...process.env,
          CODEX_HOME: root,
          AGLIT_PROXY_DUMMY_TOKEN: 'fixture-token',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    const code = await new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        child.kill('SIGTERM');
        reject(
          new Error(
            'Protocol timed out: ' +
              stderr +
              '\n' +
              stdout +
              '\n' +
              JSON.stringify(
                requests.map((r) =>
                  r.input.filter((i) => i.type.endsWith('call_output'))
                )
              )
          )
        );
      }, 20000);
      child.once('error', reject);
      child.once('exit', resolve);
    });
    if (protocolError) throw protocolError;
    assert.equal(code, 0, stderr + '\n' + stdout);
    assert.equal(
      fs.readFileSync(marker, 'utf8'),
      'called\n',
      'Exactly one MCP execution'
    );
    assert.ok(released);
    assert.equal(
      observedPendingRequest,
      !direct,
      'Only nested exec lets model continue before approval'
    );
    const outputs = requests
      .at(-1)
      .input.filter(
        (i) =>
          i.type === 'custom_tool_call_output' ||
          i.type === 'function_call_output'
      );
    assert.equal(
      JSON.stringify(outputs).split(resultText).length - 1,
      1,
      'Actual decision returned once'
    );
    return {
      direct,
      rejected,
      requests: requests.length,
      observedPendingRequest,
      toolCalls: 1,
    };
  } finally {
    clearTimeout(timer);
    clearInterval(monitor);
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        child.once('exit', resolve);
        setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 1000).unref();
      });
    }
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
}
module.exports = { checkApprovalWait };

if (require.main === module) {
  const cli = process.argv[2];
  (async () => {
    for (const [direct, rejected] of [
      [false, false],
      [true, false],
      [true, true],
    ]) {
      const result = await checkApprovalWait({
        cli,
        direct,
        rejected,
        buildConfig: ({ stub, baseUrl }) =>
          'model="gpt-6.1-sol"\nmodel_provider="fixture"\n[features.code_mode]\nenabled=true\n' +
          (direct
            ? 'direct_only_tool_namespaces=["mcp__aglit_approval_fixture"]\n'
            : '') +
          '[model_providers.fixture]\nname="fixture"\nbase_url=' +
          JSON.stringify(baseUrl) +
          '\nwire_api="responses"\n' +
          '[mcp_servers.aglit_approval_fixture]\ndefault_tools_approval_mode="approve"\ncommand=' +
          JSON.stringify(process.execPath) +
          '\nargs=[' +
          JSON.stringify(stub) +
          ']\ntool_timeout_sec=2147483\n',
      });
      console.log(JSON.stringify(result));
    }
    console.log('APPROVAL_WAIT_PROTOCOL_PASS');
  })().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
