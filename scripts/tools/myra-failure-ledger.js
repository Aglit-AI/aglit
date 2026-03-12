#!/usr/bin/env node
/* eslint-disable no-console */

const fs = require('fs');
const path = require('path');
const os = require('os');

function parseArgs(argv) {
  const args = {
    agentId: 'myra-personalization',
    sessionId: null,
    limit: 1,
    dev: true,
    root: null,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--agent' && argv[i + 1]) {
      args.agentId = argv[++i];
      continue;
    }
    if (arg === '--session' && argv[i + 1]) {
      args.sessionId = argv[++i];
      continue;
    }
    if (arg === '--limit' && argv[i + 1]) {
      args.limit = Number.parseInt(argv[++i], 10) || 1;
      continue;
    }
    if (arg === '--prod') {
      args.dev = false;
      continue;
    }
    if (arg === '--root' && argv[i + 1]) {
      args.root = argv[++i];
      continue;
    }
  }
  return args;
}

function getUserDataRoot(args) {
  if (args.root) {
    return args.root;
  }
  const appName = args.dev ? 'Aglit AI (Dev)' : 'Aglit AI';
  return path.join(os.homedir(), 'Library', 'Application Support', appName);
}

function collectJsonFiles(dir) {
  if (!fs.existsSync(dir)) {
    return [];
  }
  const files = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) {
      continue;
    }
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const nextPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(nextPath);
      } else if (entry.isFile() && entry.name.endsWith('.json')) {
        files.push(nextPath);
      }
    }
  }
  return files.sort();
}

function short(text, maxLen = 180) {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 3)}...`;
}

function maybeParseJsonText(text) {
  if (typeof text !== 'string') {
    return null;
  }
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return null;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function classify(message, isWarning = false) {
  const m = String(message || '').toLowerCase();
  if (m.includes('windowid is required')) return 'missing_window_id';
  if (m.includes('attachment_upload_failed')) return 'attachment_upload_failed';
  if (m.includes('no element found for selector: input[type="file"]')) return 'file_input_selector_missing';
  if (m.includes('no matching element found for selector')) return 'click_selector_missing';
  if (m.includes('no editable element found for selector')) return 'input_selector_missing';
  if (m.includes('ipc timeout')) return 'ipc_timeout';
  if (m.includes('execute_javascript') && m.includes('not allowed')) return 'policy_blocked_execute_javascript';
  if (m.includes('tool execution cancelled due to session stop')) return 'session_stopped';
  if (m.includes('todos must be completed or marked as not possible')) return 'todo_gate_not_root_error';
  if (m.includes('taskid is required')) return 'missing_task_id';
  if (m.includes('stable local downloaded file path')) return 'missing_download_path';
  if (m.includes('frame did not update') || m.includes('stale_browser_frame')) return 'stale_frame';
  if (m.includes('request/response tabid mismatch')) return 'mismatched_tab_id';
  if (m.includes('request/response windowid mismatch')) return 'mismatched_window_id';
  if (m.includes('browser tool display mismatch')) return 'mismatched_tool_pill_label';
  if (m.includes('linear')) return 'wrong_tab_or_stream';
  return isWarning ? 'warning_other' : 'error_other';
}

function normalizeId(value) {
  if (value === null || value === undefined) {
    return null;
  }
  return String(value).trim();
}

function extractIssuesFromRecord(record, sessionId) {
  const issues = [];
  const timestamp = record.timestamp || record.metadata?.completedAt || null;
  const toolName = record.request?.toolName || record.metadata?.resolvedToolId || 'unknown_tool';
  const action = record.request?.arguments?.action || record.request?.arguments?.tool_action || '';
  const tabId = record.request?.arguments?.tabId ?? record.response?._meta?.tabId ?? null;
  const windowId = record.request?.arguments?.windowId ?? record.response?._meta?.windowId ?? null;
  const requestTabId = normalizeId(record.request?.arguments?.tabId);
  const responseTabId = normalizeId(record.response?._meta?.tabId ?? record.response?.metadata?.tabId);
  const requestWindowId = normalizeId(record.request?.arguments?.windowId);
  const responseWindowId = normalizeId(
    record.response?._meta?.windowId ?? record.response?.metadata?.windowId ?? record.response?.metadata?.streamWindowId
  );
  const displayName = String(record.metadata?.displayName || '').trim();
  const texts = Array.isArray(record.response?.content)
    ? record.response.content
        .map(entry => (entry && typeof entry.text === 'string' ? entry.text : ''))
        .filter(Boolean)
    : [];

  const fallbackErrorText =
    texts.find(text => /error|failed|not allowed|required/i.test(text)) || texts[0] || '';

  const directError =
    record.error?.message ||
    record.error ||
    record.response?.error?.message ||
    record.response?.error ||
    fallbackErrorText;
  if (record.isError === true || record.response?.isError === true) {
    issues.push({
      sessionId,
      timestamp,
      level: 'error',
      category: classify(directError),
      toolName,
      action,
      tabId,
      windowId,
      message: short(directError || 'Unknown tool error'),
    });
  }

  if (requestTabId && responseTabId && requestTabId !== responseTabId) {
    const message = `Request/response tabId mismatch: request=${requestTabId}, response=${responseTabId}`;
    issues.push({
      sessionId,
      timestamp,
      level: 'warning',
      category: classify(message, true),
      toolName,
      action,
      tabId: responseTabId,
      windowId: responseWindowId,
      message,
    });
  }

  if (requestWindowId && responseWindowId && requestWindowId !== responseWindowId) {
    const message = `Request/response windowId mismatch: request=${requestWindowId}, response=${responseWindowId}`;
    issues.push({
      sessionId,
      timestamp,
      level: 'warning',
      category: classify(message, true),
      toolName,
      action,
      tabId: responseTabId,
      windowId: responseWindowId,
      message,
    });
  }

  if (toolName === 'p1_browser' && displayName && displayName !== 'Browser') {
    const message = `Browser tool display mismatch: displayName=${displayName}`;
    issues.push({
      sessionId,
      timestamp,
      level: 'warning',
      category: classify(message, true),
      toolName,
      action,
      tabId: responseTabId ?? requestTabId,
      windowId: responseWindowId ?? requestWindowId,
      message,
    });
  }

  for (const text of texts) {
    if (text.includes('Browser frame did not update') || text.includes('stale_browser_frame')) {
      issues.push({
        sessionId,
        timestamp,
        level: 'warning',
        category: classify(text, true),
        toolName,
        action,
        tabId,
        windowId,
        message: short(text),
      });
    }

    const parsed = maybeParseJsonText(text);
    if (!parsed || typeof parsed !== 'object') {
      continue;
    }

    if (parsed.error) {
      issues.push({
        sessionId,
        timestamp,
        level: 'error',
        category: classify(parsed.error),
        toolName,
        action,
        tabId: parsed.tabId ?? tabId,
        windowId,
        message: short(parsed.error),
      });
    }

    if (Array.isArray(parsed.childToolErrors)) {
      for (const child of parsed.childToolErrors) {
        const childMessage = child?.message || '';
        if (!childMessage) {
          continue;
        }
        issues.push({
          sessionId,
          timestamp,
          level: 'error',
          category: classify(childMessage),
          toolName: child?.toolName || toolName,
          action: child?.action || action,
          tabId: child?.tabId ?? parsed.tabId ?? tabId,
          windowId,
          message: short(childMessage),
        });
      }
    }
  }

  return issues;
}

function dedupeIssues(issues) {
  const seen = new Set();
  const unique = [];
  for (const issue of issues) {
    const key = [
      issue.sessionId,
      issue.timestamp,
      issue.level,
      issue.category,
      issue.toolName,
      issue.action,
      issue.tabId,
      issue.windowId,
      issue.message,
    ].join('|');
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(issue);
  }
  return unique;
}

function readSessionIssues(sessionPath, sessionId) {
  const toolUseDir = path.join(sessionPath, 'tool-use');
  const files = collectJsonFiles(toolUseDir);
  const allIssues = [];
  for (const filePath of files) {
    try {
      const record = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      allIssues.push(...extractIssuesFromRecord(record, sessionId));
    } catch (error) {
      allIssues.push({
        sessionId,
        timestamp: null,
        level: 'warning',
        category: 'parse_error',
        toolName: 'ledger',
        action: 'read',
        tabId: null,
        windowId: null,
        message: `Could not parse ${path.basename(filePath)}: ${error.message}`,
      });
    }
  }
  return dedupeIssues(allIssues);
}

function topCategories(issues) {
  const counts = new Map();
  for (const issue of issues) {
    const key = `${issue.level}:${issue.category}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([key, count]) => ({ key, count }));
}

function listSessions(sessionsRoot) {
  if (!fs.existsSync(sessionsRoot)) {
    return [];
  }
  const dirs = fs
    .readdirSync(sessionsRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name !== 'hidden')
    .map(entry => {
      const sessionPath = path.join(sessionsRoot, entry.name);
      const stat = fs.statSync(sessionPath);
      return { sessionId: entry.name, sessionPath, mtimeMs: stat.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  return dirs;
}

function main() {
  const args = parseArgs(process.argv);
  const userDataRoot = getUserDataRoot(args);
  const sessionsRoot = path.join(userDataRoot, 'agents', args.agentId, 'sessions');
  const sessions = listSessions(sessionsRoot);
  if (sessions.length === 0) {
    console.error(`No sessions found at ${sessionsRoot}`);
    process.exit(1);
  }

  const selected = args.sessionId
    ? sessions.filter(item => item.sessionId === args.sessionId).slice(0, 1)
    : sessions.slice(0, Math.max(1, args.limit));
  if (selected.length === 0) {
    console.error(`Session not found: ${args.sessionId}`);
    process.exit(1);
  }

  console.log(`Failure ledger for agent=${args.agentId} root=${userDataRoot}`);
  for (const session of selected) {
    const issues = readSessionIssues(session.sessionPath, session.sessionId);
    const categoryRows = topCategories(issues);
    console.log('\n------------------------------------------------------------');
    console.log(`Session: ${session.sessionId}`);
    console.log(`Issues: ${issues.length}`);
    if (issues.length === 0) {
      console.log('No issues detected.');
      continue;
    }
    console.log('Category counts:');
    for (const row of categoryRows.slice(0, 10)) {
      console.log(`  - ${row.key}: ${row.count}`);
    }
    console.log('Most recent issues:');
    const sorted = [...issues].sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
    for (const issue of sorted.slice(0, 12)) {
      console.log(
        `  - ${issue.timestamp || 'unknown'} | ${issue.level}:${issue.category} | ${issue.toolName}:${issue.action} | tab=${issue.tabId ?? '-'} win=${issue.windowId ?? '-'} | ${issue.message}`
      );
    }
  }
}

main();
