"use strict";
/**
 * Security utilities for terminal operations
 * Provides command validation and dangerous operation detection
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.TerminalSecurity = void 0;
class TerminalSecurity {
    /**
     * Check if a command is dangerous and should be blocked
     */
    static isDangerousCommand(command) {
        const lowerCommand = command.toLowerCase().trim();
        // Check against dangerous commands list
        const isDangerous = this.DANGEROUS_COMMANDS.some(dangerous => lowerCommand.includes(dangerous.toLowerCase()));
        if (isDangerous) {
            return true;
        }
        // Additional pattern-based checks
        if (this.containsDangerousPatterns(lowerCommand)) {
            return true;
        }
        return false;
    }
    /**
     * Get security warning message for a blocked command
     */
    static getSecurityWarning(command) {
        return `🚫 **Security Warning**: Command "${command}" is blocked for safety reasons.

**Blocked Operations:**
- System shutdown/reboot commands
- Destructive file operations (rm -rf, format, etc.)
- Permission changes that could compromise security
- Administrative commands (sudo, su)
- Network security modifications
- Package removals that could break the system

**Recommendation:** Please execute such commands manually in your terminal after careful consideration.`;
    }
    /**
     * Check if command is generally safe to execute
     */
    static isSafeCommand(command) {
        if (this.isDangerousCommand(command)) {
            return false;
        }
        const trimmedCommand = command.trim().toLowerCase();
        // Empty command is safe (no-op)
        if (!trimmedCommand) {
            return true;
        }
        // Check if command starts with allowed prefixes
        const startsWithSafe = this.ALLOWED_PREFIXES.some(prefix => trimmedCommand.startsWith(prefix.toLowerCase()));
        return startsWithSafe;
    }
    /**
     * Validate file path for security
     */
    static validateFilePath(filePath) {
        // Check for path traversal attempts
        if (filePath.includes('../') || filePath.includes('..\\')) {
            return { isValid: false, error: 'Path traversal not allowed' };
        }
        // Check for system file access
        const systemPaths = ['/etc/', '/sys/', '/proc/', '/dev/', 'C:\\Windows\\', 'C:\\System32\\'];
        const isSystemPath = systemPaths.some(sysPath => filePath.toLowerCase().startsWith(sysPath.toLowerCase()));
        if (isSystemPath) {
            return { isValid: false, error: 'Access to system directories is restricted' };
        }
        return { isValid: true };
    }
    /**
     * Validate working directory against security constraints
     */
    static validateWorkingDirectory(workingDir, allowedDirectories = [], restrictedPaths = [], restrictRootAccess = true) {
        const normalizedPath = workingDir.replace(/\\/g, '/').replace(/\/+$/, '');
        // Check path traversal
        if (normalizedPath.includes('../') || normalizedPath.includes('..\\')) {
            return { isValid: false, error: 'Path traversal not allowed' };
        }
        // Check root access restriction
        if (restrictRootAccess) {
            const rootPaths = ['/', '/etc', '/sys', '/proc', '/dev', '/var', '/usr', '/bin', '/sbin'];
            const isRootPath = rootPaths.some(rootPath => normalizedPath === rootPath || normalizedPath.startsWith(rootPath + '/'));
            if (isRootPath) {
                return { isValid: false, error: 'Access to system/root directories is restricted' };
            }
        }
        // Check allowed directories whitelist
        if (allowedDirectories.length > 0) {
            const expandedAllowedDirs = allowedDirectories.map(dir => {
                return dir.replace(/\$\{([^}]+)\}/g, (match, varName) => process.env[varName] || match)
                    .replace(/\$([A-Z_][A-Z0-9_]*)/g, (match, varName) => process.env[varName] || match)
                    .replace(/^~/, process.env.HOME || '~')
                    .replace(/\\/g, '/')
                    .replace(/\/+$/, '');
            });
            const isAllowed = expandedAllowedDirs.some(allowedDir => normalizedPath === allowedDir || normalizedPath.startsWith(allowedDir + '/'));
            if (!isAllowed) {
                return {
                    isValid: false,
                    error: `Directory not in allowed list. Allowed: ${expandedAllowedDirs.join(', ')}`
                };
            }
        }
        // Check restricted paths blacklist
        if (restrictedPaths.length > 0) {
            const isRestricted = restrictedPaths.some(restrictedPath => normalizedPath.includes(restrictedPath));
            if (isRestricted) {
                return { isValid: false, error: 'Directory is in restricted paths list' };
            }
        }
        return { isValid: true };
    }
    /**
     * Sanitize command for logging purposes
     */
    static sanitizeForLogging(command) {
        // Remove potential passwords, tokens, etc.
        return command
            .replace(/(-p|--password|--token|--key)\s+\S+/gi, '$1 [REDACTED]')
            .replace(/(password|token|key|secret)=\S+/gi, '$1=[REDACTED]');
    }
    static containsDangerousPatterns(command) {
        const dangerousPatterns = [
            // Pipes to dangerous operations
            /\|\s*(rm|del|format)/,
            // Redirection to system files
            />\s*(\/etc\/|C:\\Windows\\)/,
            // Recursive operations on root
            /-r.*\/$/,
            /-rf.*\/$/,
            // Mass file operations
            /\*\s*\|\s*(rm|del)/,
            // Privilege escalation attempts
            /sudo\s+su/,
            /su\s+-/,
        ];
        return dangerousPatterns.some(pattern => pattern.test(command));
    }
}
exports.TerminalSecurity = TerminalSecurity;
TerminalSecurity.DANGEROUS_COMMANDS = [
    // Destructive file operations
    'rm -rf',
    'sudo rm',
    'del /f',
    'format',
    'fdisk',
    'mkfs',
    'dd if=',
    // System control
    'shutdown',
    'reboot',
    'halt',
    'init 0',
    'init 6',
    'systemctl poweroff',
    'systemctl reboot',
    // Permission changes
    'chmod 777',
    'chown -R',
    'passwd',
    'su -',
    'sudo su',
    'sudo -i',
    // Network dangerous
    'iptables -F',
    'ufw disable',
    // Fork bomb and malicious
    ':(){ :|:& };:',
    'while true; do',
    'for((;;)); do',
    // Package manager dangerous
    'apt remove',
    'apt purge',
    'yum remove',
    'brew uninstall --force',
    'npm uninstall -g',
    // Docker dangerous
    'docker system prune -a',
    'docker rm $(docker ps -aq)',
    'docker rmi $(docker images -q)',
];
TerminalSecurity.ALLOWED_PREFIXES = [
    // Safe read operations
    'ls', 'cat', 'head', 'tail', 'grep', 'find', 'which', 'whereis',
    'pwd', 'whoami', 'id', 'date', 'uptime', 'df', 'du', 'free',
    // Development tools
    'git', 'npm', 'node', 'python', 'pip', 'cargo', 'go',
    'docker run', 'docker build', 'docker ps', 'docker logs',
    // Build tools
    'make', 'cmake', 'mvn', 'gradle', './gradlew',
    'yarn', 'pnpm', 'bun',
    // Safe utilities
    'echo', 'printf', 'wc', 'sort', 'uniq', 'cut', 'awk', 'sed',
    'curl', 'wget', 'ping', 'nslookup', 'dig',
];
