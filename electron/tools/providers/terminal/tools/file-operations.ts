/**
 * File Operations Tools
 * Provides secure file system operations including read, write, and search
 */

import * as fs from 'fs/promises';
import * as fsSync from 'fs';
import * as path from 'path';
import { exec } from 'child_process';
import { CallToolResult } from '../../../../../shared/types/api.js';
import { ToolExecutionContext } from '../../../tool-registry.js';
import { TerminalSecurity } from '../utils/security.js';
import { TerminalUtils } from '../utils/common.js';

export class ReadFileTool {
  public getToolDefinition() {
    return {
      id: 'read_file',
      name: 'Read File',
      description: 'Read file contents with support for large files and negative offsets. Can read from specific positions in files.',
      category: 'filesystem',
      inputSchema: {
        type: 'object',
        properties: {
          filePath: {
            type: 'string',
            description: 'Absolute or relative path to the file'
          },
          encoding: {
            type: 'string',
            description: 'File encoding (utf8, ascii, base64, etc.)',
            default: 'utf8'
          },
          maxSize: {
            type: 'number',
            description: 'Maximum file size to read in bytes (default: 1MB)',
            default: 1048576
          },
          offset: {
            type: 'number',
            description: 'Byte offset to start reading from (supports negative values for reading from end)',
            default: 0
          },
          length: {
            type: 'number',
            description: 'Number of bytes to read (if not specified, reads entire file from offset)'
          }
        },
        required: ['filePath']
      }
    };
  }

  public async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const {
      filePath,
      encoding = 'utf8',
      maxSize = 1048576,
      offset = 0,
      length
    } = args;

    try {
      // Validate file path
      const pathValidation = TerminalSecurity.validateFilePath(filePath);
      if (!pathValidation.isValid) {
        return {
          content: [{
            type: 'text',
            text: `🚫 **File Access Denied**\n\n${pathValidation.error}\n\nPath: ${filePath}`
          }],
          isError: true
        };
      }

      const resolvedPath = TerminalUtils.resolvePath(filePath);

      // Check if file exists
      const stats = await fs.stat(resolvedPath);
      if (!stats.isFile()) {
        return {
          content: [{
            type: 'text',
            text: `❌ **Not a File**\n\nPath: ${resolvedPath}\n\nThe specified path is not a regular file.`
          }],
          isError: true
        };
      }

      // Check file size
      if (stats.size > maxSize) {
        return {
          content: [{
            type: 'text',
            text: `⚠️ **File Too Large**

**File Size:** ${TerminalUtils.formatBytes(stats.size)}
**Max Allowed:** ${TerminalUtils.formatBytes(maxSize)}
**Path:** ${resolvedPath}

**Suggestions:**
- Use a larger maxSize parameter
- Read the file in chunks with offset/length
- Use command line tools like \`head\` or \`tail\``
          }],
          isError: true
        };
      }

      let content: string;

      if (offset !== 0 || length !== undefined) {
        // Read with offset/length
        const fd = await fs.open(resolvedPath, 'r');
        try {
          const buffer = Buffer.alloc(length || stats.size);
          const actualOffset = offset < 0 ? Math.max(0, stats.size + offset) : offset;
          const { bytesRead } = await fd.read(buffer, 0, length || stats.size, actualOffset);
          content = buffer.subarray(0, bytesRead).toString(encoding as BufferEncoding);
        } finally {
          await fd.close();
        }
      } else {
        // Read entire file
        content = await fs.readFile(resolvedPath, { encoding: encoding as BufferEncoding });
      }

      console.log(`📖 [TERMINAL] Read file: ${resolvedPath} (${TerminalUtils.formatBytes(content.length)})`);

      return {
        content: [{
          type: 'text',
          text: `**File Contents**

**Path:** ${resolvedPath}
**Size:** ${TerminalUtils.formatBytes(content.length)}
**Encoding:** ${encoding}
**File Size:** ${TerminalUtils.formatBytes(stats.size)}
**Modified:** ${stats.mtime.toISOString()}

\`\`\`
${content}
\`\`\``
        }],
        isError: false,
        _meta: {
          toolName: 'read_file',
          filePath: resolvedPath,
          size: content.length,
          fileSize: stats.size,
          encoding,
          modified: stats.mtime.toISOString()
        }
      };

    } catch (error: any) {
      console.error(`📖 [TERMINAL] Read file error: ${filePath}`, error);

      return {
        content: [{
          type: 'text',
          text: TerminalUtils.formatError('File Read', error, {
            path: filePath,
            encoding,
            maxSize: TerminalUtils.formatBytes(maxSize)
          })
        }],
        isError: true
      };
    }
  }
}

export class WriteFileTool {
  public getToolDefinition() {
    return {
      id: 'write_file',
      name: 'write_file',
      description: 'Write or create files with various options. Supports creating directories and backup operations.',
      category: 'filesystem',
      inputSchema: {
        type: 'object',
        properties: {
          filePath: {
            type: 'string',
            description: 'Path where to write the file'
          },
          content: {
            type: 'string',
            description: 'Content to write to the file'
          },
          encoding: {
            type: 'string',
            description: 'File encoding (utf8, ascii, base64, etc.)',
            default: 'utf8'
          },
          createDirectories: {
            type: 'boolean',
            description: 'Create parent directories if they don\'t exist',
            default: true
          },
          backup: {
            type: 'boolean',
            description: 'Create backup of existing file before overwriting',
            default: false
          },
          append: {
            type: 'boolean',
            description: 'Append to existing file instead of overwriting',
            default: false
          }
        },
        required: ['filePath', 'content']
      }
    };
  }

  public async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const {
      filePath,
      content,
      encoding = 'utf8',
      createDirectories = true,
      backup = false,
      append = false
    } = args;

    try {
      // Validate file path
      const pathValidation = TerminalSecurity.validateFilePath(filePath);
      if (!pathValidation.isValid) {
        return {
          content: [{
            type: 'text',
            text: `🚫 **File Access Denied**\n\n${pathValidation.error}\n\nPath: ${filePath}`
          }],
          isError: true
        };
      }

      const resolvedPath = TerminalUtils.resolvePath(filePath);
      const fileExists = fsSync.existsSync(resolvedPath);

      // Create directories if needed
      if (createDirectories) {
        const dir = path.dirname(resolvedPath);
        await fs.mkdir(dir, { recursive: true });
      }

      let backupPath: string | undefined;

      // Create backup if requested and file exists
      if (backup && fileExists) {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        backupPath = `${resolvedPath}.backup.${timestamp}`;
        await fs.copyFile(resolvedPath, backupPath);
        console.log(`💾 [TERMINAL] Created backup: ${backupPath}`);
      }

      // Write file
      if (append && fileExists) {
        await fs.appendFile(resolvedPath, content, { encoding: encoding as BufferEncoding });
      } else {
        await fs.writeFile(resolvedPath, content, { encoding: encoding as BufferEncoding });
      }

      const operation = append ? 'appended to' : (fileExists ? 'overwritten' : 'created');
      console.log(`📝 [TERMINAL] File ${operation}: ${resolvedPath} (${TerminalUtils.formatBytes(content.length)})`);

      return {
        content: [{
          type: 'text',
          text: TerminalUtils.formatSuccess('File Write', {
            'Path': resolvedPath,
            'Operation': operation,
            'Size': TerminalUtils.formatBytes(content.length),
            'Encoding': encoding,
            'Backup Created': backup && backupPath ? `Yes (${path.basename(backupPath)})` : 'No'
          })
        }],
        isError: false,
        _meta: {
          toolName: 'write_file',
          filePath: resolvedPath,
          size: content.length,
          encoding,
          operation,
          backup: !!backupPath,
          backupPath
        }
      };

    } catch (error: any) {
      console.error(`📝 [TERMINAL] Write file error: ${filePath}`, error);

      return {
        content: [{
          type: 'text',
          text: TerminalUtils.formatError('File Write', error, {
            path: filePath,
            encoding,
            contentSize: TerminalUtils.formatBytes(content?.length || 0)
          })
        }],
        isError: true
      };
    }
  }
}

export class SearchFilesTool {
  public getToolDefinition() {
    return {
      id: 'search_files',
      name: 'search_files',
      description: 'Search for text patterns in files using ripgrep-style searching. Supports regex and recursive directory search.',
      category: 'filesystem',
      inputSchema: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            description: 'Search pattern (supports regex)'
          },
          directory: {
            type: 'string',
            description: 'Directory to search in (defaults to current directory)',
            default: process.cwd()
          },
          filePattern: {
            type: 'string',
            description: 'File pattern to include (e.g., "*.js", "*.{ts,tsx}")'
          },
          recursive: {
            type: 'boolean',
            description: 'Search recursively in subdirectories',
            default: true
          },
          maxResults: {
            type: 'number',
            description: 'Maximum number of results to return',
            default: 100
          },
          ignoreCase: {
            type: 'boolean',
            description: 'Case insensitive search',
            default: false
          },
          contextLines: {
            type: 'number',
            description: 'Number of context lines to show around matches',
            default: 0
          }
        },
        required: ['pattern']
      }
    };
  }

  public async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const {
      pattern,
      directory = process.cwd(),
      filePattern,
      recursive = true,
      maxResults = 100,
      ignoreCase = false,
      contextLines = 0
    } = args;

    try {
      const safeDirectory = TerminalUtils.resolvePath(directory);

      // Validate directory path
      const pathValidation = TerminalSecurity.validateFilePath(safeDirectory);
      if (!pathValidation.isValid) {
        return {
          content: [{
            type: 'text',
            text: `🚫 **Directory Access Denied**\n\n${pathValidation.error}\n\nPath: ${directory}`
          }],
          isError: true
        };
      }

      // Build grep command
      const flags = [
        '-n', // line numbers
        recursive ? '-r' : '',
        ignoreCase ? '-i' : '',
        contextLines > 0 ? `-C ${contextLines}` : '',
        filePattern ? `--include="${filePattern}"` : '',
        `--max-count=${Math.min(maxResults, 1000)}` // Cap at 1000 for safety
      ].filter(Boolean).join(' ');

      const command = `grep ${flags} "${pattern}" "${safeDirectory}" 2>/dev/null || true`;

      console.log(`🔍 [TERMINAL] Searching for pattern: "${pattern}" in ${safeDirectory}`);

      return new Promise((resolve) => {
        exec(command, { cwd: safeDirectory }, (error, stdout, stderr) => {
          const results = stdout.trim();
          const matches = results ? results.split('\n') : [];

          console.log(`🔍 [TERMINAL] Search found ${matches.length} matches for "${pattern}"`);

          const truncatedMatches = matches.slice(0, maxResults);
          const wasTruncated = matches.length > maxResults;

          resolve({
            content: [{
              type: 'text',
              text: `**File Search Results**

**Pattern:** \`${pattern}\`
**Directory:** ${safeDirectory}
**File Pattern:** ${filePattern || 'All files'}
**Recursive:** ${recursive ? 'Yes' : 'No'}
**Case Sensitive:** ${ignoreCase ? 'No' : 'Yes'}
**Context Lines:** ${contextLines}
**Found:** ${matches.length} matches${wasTruncated ? ` (showing first ${maxResults})` : ''}

${truncatedMatches.length > 0 ?
                  `\`\`\`\n${truncatedMatches.join('\n')}\n\`\`\`` :
                  '**No matches found.**\n\nTry:\n- Different search pattern\n- Case insensitive search (-i)\n- Broader file pattern\n- Check if files exist in directory'
                }${wasTruncated ? `\n\n*Results truncated. Use maxResults parameter to see more.*` : ''}`
            }],
            isError: false,
            _meta: {
              toolName: 'search_files',
              pattern,
              directory: safeDirectory,
              matchCount: matches.length,
              truncated: wasTruncated,
              filePattern,
              recursive,
              ignoreCase
            }
          });
        });
      });

    } catch (error: any) {
      console.error(`🔍 [TERMINAL] Search error: ${pattern}`, error);

      return {
        content: [{
          type: 'text',
          text: TerminalUtils.formatError('File Search', error, {
            pattern,
            directory,
            filePattern,
            recursive
          })
        }],
        isError: true
      };
    }
  }
}

export class ListDirectoryTool {
  public getToolDefinition() {
    return {
      id: 'list_directory',
      name: 'list_directory',
      description: 'List directory contents with detailed information including file sizes, permissions, and modification dates.',
      category: 'filesystem',
      inputSchema: {
        type: 'object',
        properties: {
          directory: {
            type: 'string',
            description: 'Directory path to list (defaults to current directory)',
            default: process.cwd()
          },
          showHidden: {
            type: 'boolean',
            description: 'Include hidden files and directories',
            default: false
          },
          recursive: {
            type: 'boolean',
            description: 'List contents recursively',
            default: false
          },
          sortBy: {
            type: 'string',
            enum: ['name', 'size', 'modified', 'type'],
            description: 'Sort results by specified field',
            default: 'name'
          },
          details: {
            type: 'boolean',
            description: 'Show detailed file information (permissions, size, dates)',
            default: true
          }
        }
      }
    };
  }

  public async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const {
      directory = process.cwd(),
      showHidden = false,
      recursive = false,
      sortBy = 'name',
      details = true
    } = args;

    try {
      const safeDirectory = TerminalUtils.resolvePath(directory);

      // Validate directory path
      const pathValidation = TerminalSecurity.validateFilePath(safeDirectory);
      if (!pathValidation.isValid) {
        return {
          content: [{
            type: 'text',
            text: `🚫 **Directory Access Denied**\n\n${pathValidation.error}\n\nPath: ${directory}`
          }],
          isError: true
        };
      }

      // Build ls command
      const baseFlags = details ? '-la' : '-1';
      const flags = [
        baseFlags,
        showHidden ? '-A' : '',
        recursive ? '-R' : '',
        sortBy === 'size' ? '-S' :
          sortBy === 'modified' ? '-t' :
            sortBy === 'type' ? '--group-directories-first' : ''
      ].filter(Boolean).join(' ');

      const command = TerminalUtils.isWindows() ? `dir "${safeDirectory}"` : `ls ${flags} "${safeDirectory}"`;

      console.log(`📂 [TERMINAL] Listing directory: ${safeDirectory}`);

      return new Promise((resolve) => {
        exec(command, (error, stdout, stderr) => {
          if (error) {
            resolve({
              content: [{
                type: 'text',
                text: TerminalUtils.formatError('Directory List', error, {
                  directory: safeDirectory,
                  showHidden,
                  recursive,
                  sortBy
                })
              }],
              isError: true
            });
            return;
          }

          console.log(`📂 [TERMINAL] Listed directory: ${safeDirectory}`);

          const output = TerminalUtils.sanitizeOutput(stdout);

          resolve({
            content: [{
              type: 'text',
              text: `**Directory Contents**

**Path:** ${safeDirectory}
**Sort:** ${sortBy}
**Hidden Files:** ${showHidden ? 'Shown' : 'Hidden'}
**Recursive:** ${recursive ? 'Yes' : 'No'}
**Details:** ${details ? 'Yes' : 'No'}

\`\`\`
${output}
\`\`\``
            }],
            isError: false,
            _meta: {
              toolName: 'list_directory',
              directory: safeDirectory,
              sortBy,
              recursive,
              showHidden,
              details
            }
          });
        });
      });

    } catch (error: any) {
      console.error(`📂 [TERMINAL] Directory list error: ${directory}`, error);

      return {
        content: [{
          type: 'text',
          text: TerminalUtils.formatError('Directory List', error, {
            directory,
            showHidden,
            recursive,
            sortBy
          })
        }],
        isError: true
      };
    }
  }
}