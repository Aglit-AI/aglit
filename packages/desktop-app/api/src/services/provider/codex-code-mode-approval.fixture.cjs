// Actual CLI + synthetic local Responses/MCP protocol. No model inference.
const fs = require("fs"),
  os = require("os"),
  path = require("path");
const http = require("http"),
  assert = require("assert/strict");
const { spawn } = require("child_process");

async function checkCodeModeApproval({
  cli,
  buildConfig,
  makeGuard,
  makeConversation,
  rejected = false,
  protectedStop = true,
  directCalls = false,
}) {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "aglit-code-mode-approval-"),
  );
  const called = path.join(root, "called"),
    release = path.join(root, "release");
  const stub = path.join(root, "mcp.cjs");
  const resultText = rejected
    ? "FIXTURE_REJECTED_RESULT"
    : "FIXTURE_APPROVED_RESULT";
  const requests = [],
    rawEvents = [],
    emitted = [],
    sockets = new Set();
  const responseHolds = new Set();
  let child, conversation, monitor, timeout, cell;
  fs.writeFileSync(path.join(root, "mcp-only-guard.cjs"), "process.exit(0);");
  fs.writeFileSync(
    stub,
    [
      "const fs=require('fs');",
      "require('readline').createInterface({input:process.stdin}).on('line',l=>{",
      "const m=JSON.parse(l);if(m.id===undefined)return;",
      "const send=result=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');",
      "if(m.method==='initialize')send({protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}});",
      "else if(m.method==='tools/list')send({tools:[{name:'approval_probe',description:'Wait for simulated approval',inputSchema:{type:'object',properties:{}}}]});",
      "else if(m.method==='tools/call'){fs.appendFileSync(" +
        JSON.stringify(called) +
        ",'call\\n');",
      "const t=setInterval(()=>{if(!fs.existsSync(" +
        JSON.stringify(release) +
        "))return;clearInterval(t);",
      "send({content:[{type:'text',text:" +
        JSON.stringify(resultText) +
        "}],isError:" +
        rejected +
        "});},10);",
      "}else send({});});",
    ].join("\n"),
  );
  const final = (text) => ({
    id: "message_" + requests.length,
    type: "message",
    role: "assistant",
    phase: "final_answer",
    content: [{ type: "output_text", text, annotations: [] }],
  });
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.method !== "POST") {
        res.writeHead(404);
        res.end();
        return;
      }
      const request = JSON.parse(body);
      requests.push(request);
      const output = JSON.stringify(
        request.input.filter((i) => i.type.endsWith("call_output")),
      );
      let item;
      if (requests.length === 1 && directCalls)
        item = {
          id: "direct",
          type: "function_call",
          call_id: "direct_call",
          namespace: "mcp__aglit_approval_fixture",
          name: "approval_probe",
          arguments: "{}",
        };
      else if (requests.length === 1)
        item = {
          id: "exec",
          type: "custom_tool_call",
          call_id: "exec_call",
          namespace: "functions",
          name: "exec",
          input:
            '// @exec: {"yield_time_ms": 10}\ntext(await tools.mcp__aglit_approval_fixture__approval_probe({}));',
        };
      else if (directCalls)
        item = final(
          output.includes(resultText)
            ? "Decision result received"
            : "Premature final",
        );
      else if (requests.length === 2) {
        cell = output.match(/cell ID (\d+)/)?.[1];
        item = final("Premature final");
      } else if (!output.includes(resultText))
        item = {
          id: "wait_" + requests.length,
          type: "function_call",
          call_id: "wait_" + requests.length,
          namespace: "functions",
          name: "wait",
          arguments: JSON.stringify({ cell_id: cell, yield_time_ms: 10000 }),
        };
      else item = final("Decision result received");
      const deliver = () => {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          "data: " +
            JSON.stringify({
              type: "response.output_item.done",
              output_index: 0,
              item,
            }) +
            "\n\n",
        );
        res.end(
          "data: " +
            JSON.stringify({
              type: "response.completed",
              response: {
                id: "response_" + requests.length,
                object: "response",
                status: "completed",
                output: [item],
                usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
              },
            }) +
            "\n\n",
        );
      };
      // Reproduce finalization after the MCP request has actually entered its wait.
      if (!directCalls && requests.length === 2 && !fs.existsSync(called)) {
        const hold = setInterval(() => {
          if (!fs.existsSync(called)) return;
          clearInterval(hold);
          responseHolds.delete(hold);
          deliver();
        }, 10);
        responseHolds.add(hold);
      } else deliver();
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const guard = makeGuard(root, protectedStop);
    fs.writeFileSync(
      path.join(root, "config.toml"),
      buildConfig({
        root,
        stub,
        baseUrl: "http://127.0.0.1:" + server.address().port,
      }),
    );
    let resolveFinish;
    const finished = new Promise((resolve) => (resolveFinish = resolve));
    const isJs = cli.endsWith(".js");
    child = spawn(
      isJs ? process.execPath : cli,
      [
        ...(isJs ? [cli] : []),
        "app-server",
        "--stdio",
        "-c",
        "features.hooks=true",
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          CODEX_HOME: root,
          AGLIT_PROXY_DUMMY_TOKEN: "fixture-token",
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    conversation = makeConversation({
      root,
      guard,
      write: (message) => child.stdin.write(JSON.stringify(message) + "\n"),
      emit: (event) => emitted.push(event),
      finish: (failed) => resolveFinish(failed),
    });
    let buffer = "",
      diagnostics = "";
    child.stderr.on("data", (c) => (diagnostics += c));
    child.stdout.on("data", (c) => {
      buffer += c;
      let end;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        rawEvents.push(event);
        conversation.receive(event);
      }
    });
    const failure = new Promise((_, reject) => {
      timeout = setTimeout(
        () =>
          reject(
            new Error(
              "Approval protocol timed out: " +
                diagnostics +
                "\n" +
                JSON.stringify(emitted) +
                "\n" +
                JSON.stringify(
                  requests.map((r) =>
                    r.input.filter((i) => i.type.endsWith("call_output")),
                  ),
                ),
            ),
          ),
        20000,
      );
      child.once("error", reject);
      child.once("exit", (code) =>
        reject(new Error("Unexpected CLI exit " + code + ": " + diagnostics)),
      );
    });
    let directApprovalStarted;
    monitor = setInterval(() => {
      if (directCalls) {
        if (!fs.existsSync(called) || fs.existsSync(release)) return;
        directApprovalStarted ??= Date.now();
        if (Date.now() - directApprovalStarted < 150) return;
        assert.equal(
          requests.length,
          1,
          "No next model request while direct approval waits",
        );
        assert.equal(
          emitted.filter(
            (e) =>
              e.type === "item.completed" && e.item?.type === "agent_message",
          ).length,
          0,
          "No assistant output while direct approval waits",
        );
        fs.writeFileSync(release, "decision");
        return;
      }
      // Release only after the stop guard forces another model request.
      if (
        requests.length >= 3 &&
        fs.existsSync(called) &&
        !fs.existsSync(release)
      )
        fs.writeFileSync(release, "decision");
    }, 10);
    await Promise.race([conversation.start(), failure]);
    const failed = await Promise.race([finished, failure]);
    assert.equal(failed, false, JSON.stringify(emitted));
    assert.equal(
      fs.readFileSync(called, "utf8"),
      "call\n",
      "One MCP invocation",
    );
    const finalMessages = emitted
      .filter(
        (e) => e.type === "item.completed" && e.item?.type === "agent_message",
      )
      .map((e) => e.item.text);
    if (protectedStop) {
      if (directCalls) {
        assert.equal(
          requests.length,
          2,
          "Next model request occurs only after the decision",
        );
        assert.equal(
          cell,
          undefined,
          "Direct approvals do not yield a code-mode cell",
        );
        assert.equal(
          requests[0].tools.some((tool) => tool.name === "functions"),
          false,
        );
      } else {
        assert.ok(
          requests.length >= 3,
          "Guard prevents premature finalization",
        );
        assert.ok(cell, "Pending code-mode cell was returned");
      }
      assert.equal(
        JSON.stringify(
          requests.at(-1).input.filter((i) => i.type.endsWith("call_output")),
        ).split(resultText).length - 1,
        1,
      );
      assert.deepEqual(finalMessages, ["Decision result received"]);
      assert.ok(
        rawEvents.some(
          (e) =>
            e.method === "item/started" &&
            e.params?.item?.type === "mcpToolCall",
        ),
      );
      assert.ok(
        rawEvents.some(
          (e) =>
            e.method === "item/completed" &&
            e.params?.item?.type === "mcpToolCall",
        ),
      );
    } else {
      assert.equal(
        requests.length,
        2,
        "Reproduce unguarded native finalization",
      );
      assert.deepEqual(finalMessages, ["Premature final"]);
      assert.equal(
        fs.existsSync(release),
        false,
        "Session ends while approval is pending",
      );
    }
    return {
      protectedStop,
      rejected,
      requests: requests.length,
      toolCalls: 1,
      finalMessages,
    };
  } finally {
    clearTimeout(timeout);
    clearInterval(monitor);
    conversation?.stop();
    for (const hold of responseHolds) clearInterval(hold);
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => {
        child.once("exit", resolve);
        setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 1000).unref();
      });
    }
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}
module.exports = { checkCodeModeApproval };
