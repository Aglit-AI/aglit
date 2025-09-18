"use strict";
/**
 * Terminal Types
 * TypeScript interfaces for terminal profiles and access controls
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.TERMINAL_SECURITY_PRESETS = void 0;
exports.TERMINAL_SECURITY_PRESETS = [
    {
        name: 'Strict',
        description: 'Maximum security with restricted access to system directories and limited commands',
        accessControls: {
            allowAllCommands: false,
            allowedCommands: ['ls', 'cat', 'echo', 'pwd', 'cd', 'mkdir', 'rmdir', 'cp', 'mv', 'grep', 'find', 'head', 'tail', 'wc'],
            blockedDirectories: ['/etc', '/sys', '/proc', '/dev', '/var', '/usr', '/bin', '/sbin', '/root'],
            restrictRootAccess: true,
            maxExecutionTime: 30000, // 30 seconds
            useRestrictedShell: true,
            allowedShellFeatures: ['file_redirection'],
            workingDirectoryRestriction: 'profile-only',
            blockedEnvironmentVariables: ['PATH', 'LD_LIBRARY_PATH', 'LD_PRELOAD']
        }
    },
    {
        name: 'Moderate',
        description: 'Balanced security with reasonable restrictions for development work',
        accessControls: {
            allowAllCommands: false,
            blockedCommands: ['rm -rf', 'sudo', 'su', 'chmod 777', 'chown', 'mount', 'umount', 'fdisk', 'mkfs'],
            allowedDirectories: ['~', '~/Documents', '~/Desktop', '~/Downloads', '/tmp'],
            restrictRootAccess: true,
            maxExecutionTime: 120000, // 2 minutes
            useRestrictedShell: false,
            allowedShellFeatures: ['file_redirection', 'pipe_operations', 'shell_expansion'],
            workingDirectoryRestriction: 'subdirectories-only'
        }
    },
    {
        name: 'Permissive',
        description: 'Minimal restrictions for advanced users and system administration',
        accessControls: {
            allowAllCommands: true,
            blockedCommands: ['rm -rf /', 'mkfs', 'dd if=/dev/zero'],
            restrictRootAccess: false,
            maxExecutionTime: 300000, // 5 minutes
            useRestrictedShell: false,
            allowedShellFeatures: [
                'file_redirection',
                'pipe_operations',
                'background_processes',
                'shell_expansion',
                'command_substitution',
                'history_access',
                'job_control',
                'alias_creation',
                'function_definition'
            ],
            workingDirectoryRestriction: 'none'
        }
    }
];
