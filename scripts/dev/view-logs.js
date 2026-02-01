#!/usr/bin/env node

/**
 * Log Viewer for Development
 *
 * Simple tool to view, search, and tail logs from any package
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const LOGS_DIR = path.join(__dirname, '..', '..', 'logs');

function findLogFiles() {
  if (!fs.existsSync(LOGS_DIR)) {
    console.log('❌ No logs directory found. Run pnpm run dev first to generate logs.');
    return [];
  }

  const packages = fs.readdirSync(LOGS_DIR, { withFileTypes: true })
    .filter(dirent => dirent.isDirectory())
    .map(dirent => dirent.name);

  const logFiles = [];

  packages.forEach(pkg => {
    const pkgDir = path.join(LOGS_DIR, pkg);
    const files = fs.readdirSync(pkgDir)
      .filter(file => file.endsWith('.log') || file.match(/\.log\.\d+$/))
      .map(file => ({
        package: pkg,
        file: path.join(pkgDir, file),
        name: file,
        stats: fs.statSync(path.join(pkgDir, file))
      }));

    logFiles.push(...files);
  });

  return logFiles.sort((a, b) => b.stats.mtime - a.stats.mtime); // Newest first
}

function filterBySession(line, sessionId) {
  if (!sessionId) return true;
  // Check for [Session: XYZ] tag or direct sessionId property in JSON
  const sessionTag = `[Session: ${sessionId}]`;
  if (line.includes(sessionTag)) return true;
  try {
    const entry = JSON.parse(line);
    return entry.sessionId === sessionId || (entry.msg && entry.msg.includes(sessionTag));
  } catch {
    return false;
  }
}

function searchLogs(packageName, searchTerm, options = {}) {
  const { lines = 50, sessionId } = options;
  const logFiles = findLogFiles().filter(f => !packageName || f.package === packageName);

  if (logFiles.length === 0) {
    console.log(`❌ No log files found${packageName ? ` for package: ${packageName}` : ''}`);
    return;
  }

  console.log(`🔍 Searching logs${packageName ? ` for ${packageName}` : ''} ${searchTerm ? `for: "${searchTerm}"` : ''}${sessionId ? ` (Session: ${sessionId})` : ''}\n`);

  logFiles.slice(0, 3).forEach(logFile => { // Check last 3 files
    try {
      const content = fs.readFileSync(logFile.file, 'utf8');
      const logLines = content.trim().split('\n').filter(line => line.trim());

      let matchingLines = logLines;
      
      if (sessionId) {
        matchingLines = matchingLines.filter(line => filterBySession(line, sessionId));
      }

      if (searchTerm) {
        matchingLines = matchingLines.filter(line => line.toLowerCase().includes(searchTerm.toLowerCase()));
      }
      
      matchingLines = matchingLines.slice(-lines);

      if (matchingLines.length > 0) {
        console.log(`📄 ${logFile.package}/${logFile.name}:`);
        matchingLines.forEach(line => {
          try {
            const entry = JSON.parse(line);
            const time = new Date(entry.time).toLocaleTimeString();
            const levelMap = { 10: 'TRACE', 20: 'DEBUG', 30: 'INFO', 40: 'WARN', 50: 'ERROR', 60: 'FATAL' };
            const level = levelMap[entry.level] || entry.level.toString();
            console.log(`  ${time} ${level.padEnd(5)} ${entry.msg}`);
          } catch {
            console.log(`  ${line}`);
          }
        });
        console.log('');
      }
    } catch (error) {
      console.log(`❌ Error reading ${logFile.file}: ${error.message}`);
    }
  });
}

function tailLogs(packageName, options = {}) {
  const { sessionId } = options;
  const logFiles = findLogFiles().filter(f => !packageName || f.package === packageName);

  if (logFiles.length === 0) {
    console.log(`❌ No log files found${packageName ? ` for package: ${packageName}` : ''}`);
    return;
  }

  const latestFile = logFiles[0];
  console.log(`📋 Tailing logs: ${latestFile.package}/${latestFile.name}${sessionId ? ` (Session: ${sessionId})` : ''}`);
  console.log(`📂 File: ${latestFile.file}`);
  console.log('Press Ctrl+C to stop\n');

  const tail = spawn('tail', ['-f', latestFile.file]);

  tail.stdout.on('data', (data) => {
    const lines = data.toString().split('\n').filter(line => line.trim());
    lines.forEach(line => {
      if (sessionId && !filterBySession(line, sessionId)) return;
      
      try {
        const entry = JSON.parse(line);
        const time = new Date(entry.time).toLocaleTimeString();
        const levelMap = { 10: 'TRACE', 20: 'DEBUG', 30: 'INFO', 40: 'WARN', 50: 'ERROR', 60: 'FATAL' };
        const level = levelMap[entry.level] || entry.level.toString();
        console.log(`${time} [${entry.name.toUpperCase()}] ${level.padEnd(5)} ${entry.msg}`);
      } catch {
        console.log(line);
      }
    });
  });

  tail.on('close', () => {
    console.log('\n👋 Stopped tailing logs');
  });
}

function listLogs() {
  const logFiles = findLogFiles();

  if (logFiles.length === 0) {
    console.log('❌ No log files found. Run pnpm run dev first to generate logs.');
    return;
  }

  console.log('📋 Available log files:\n');

  const packageGroups = {};
  logFiles.forEach(file => {
    if (!packageGroups[file.package]) {
      packageGroups[file.package] = [];
    }
    packageGroups[file.package].push(file);
  });

  Object.entries(packageGroups).forEach(([pkg, files]) => {
    console.log(`📦 ${pkg}:`);
    files.forEach(file => {
      const size = (file.stats.size / 1024).toFixed(1);
      const mtime = file.stats.mtime.toLocaleString();
      console.log(`   ${file.name} (${size}KB, ${mtime})`);
    });
    console.log('');
  });
}

// CLI usage
const command = process.argv[2];
const args = process.argv.slice(3);

let packageName = null;
let searchTerm = null;
let sessionId = null;

// Parse args
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--session' || arg === '-s') {
    sessionId = args[i + 1];
    i++;
  } else if (!packageName) {
    packageName = arg;
  } else if (!searchTerm) {
    searchTerm = arg;
  }
}

switch (command) {
  case 'search':
    searchLogs(packageName, searchTerm, { sessionId });
    break;

  case 'tail':
    tailLogs(packageName, { sessionId });
    break;

  case 'list':
    listLogs();
    break;

  default:
    console.log(`
📋 Log Viewer for Enterprise Desktop

Usage: node scripts/dev/view-logs.js <command> [options]

Commands:
  list                      List all available log files
  search [package] [term]   Search logs (optional package and search term)
  tail [package]           Tail logs in real-time (optional package filter)

Options:
  --session, -s <id>       Filter logs by session ID

Examples:
  node scripts/dev/view-logs.js list
  node scripts/dev/view-logs.js search web-app error
  node scripts/dev/view-logs.js search dev-watch --session session-123
  node scripts/dev/view-logs.js tail desktop-app -s session-123
  node scripts/dev/view-logs.js tail

Package names: dev-watch, web-app, desktop-app, api, types, cli
    `);
}
