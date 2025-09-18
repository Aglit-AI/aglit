"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.googleDriveListTool = exports.GoogleDriveListTool = void 0;
const googleapis_1 = require("googleapis");
const google_tool_base_1 = require("./google-tool-base");
/**
 * Google Drive Search Tool - Search for files in Google Drive by name, content, or properties
 */
class GoogleDriveListTool extends google_tool_base_1.GoogleToolBase {
    constructor() {
        super(...arguments);
        this.toolId = 'google_drive_list';
        this.toolName = 'Google Drive Search';
        this.toolDescription = 'Search for files in Google Drive by name, content, or properties';
        this.requiredScope = 'https://www.googleapis.com/auth/drive.readonly';
    }
    getInputSchema() {
        return {
            type: 'object',
            properties: {
                query: {
                    type: 'string',
                    description: 'Google Drive search query. Use "name contains \'term\'" to search filenames, "fullText contains \'term\'" to search document content, or combine with "and"/"or". Be BROAD in your searches to find all relevant files. Examples: "name contains \'resume\'", "fullText contains \'contact information\'", "name contains \'report\'", "fullText contains \'quarterly\'". Avoid mimeType filters - keep queries simple.'
                },
                limit: {
                    type: 'number',
                    description: 'Maximum number of files to return (default: 20, max: 100)'
                },
                offset: {
                    type: 'number',
                    description: 'Number of files to skip (for pagination)'
                }
            },
            required: ['query']
        };
    }
    getOutputSchema() {
        return {
            type: 'object',
            properties: {
                files: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            id: { type: 'string', description: 'File ID', 'x-type': 'id' },
                            name: { type: 'string', description: 'File name', 'x-type': 'plaintext' },
                            mimeType: { type: 'string', description: 'MIME type' },
                            size: { type: 'string', description: 'File size in bytes' },
                            createdTime: { type: 'string', description: 'Creation timestamp' },
                            modifiedTime: { type: 'string', description: 'Last modified timestamp' },
                            driveUrl: { type: 'string', description: 'Google Drive URL', 'x-type': 'url' },
                            owners: {
                                type: 'array',
                                items: {
                                    type: 'object',
                                    properties: {
                                        displayName: { type: 'string', 'x-type': 'plaintext' },
                                        emailAddress: { type: 'string', 'x-type': 'plaintext' }
                                    }
                                }
                            }
                        }
                    }
                }
            },
            required: ['files']
        };
    }
    async execute(parameters, userConnection) {
        try {
            const auth = this.createAuthClient(userConnection);
            const drive = googleapis_1.google.drive({ version: 'v3', auth });
            // Use query verbatim from AI - no transformation
            if (!parameters.query || typeof parameters.query !== 'string') {
                throw new Error('Search query is required');
            }
            let query = parameters.query.trim();
            console.log('📁 Using search query verbatim:', query);
            // Handle limit and offset parameters
            const limit = Math.min(parameters.limit || 20, 100);
            const offset = parameters.offset || 0;
            const pageSize = Math.min(limit + offset, 1000);
            const driveParams = {
                q: query,
                pageSize: pageSize,
                fields: 'files(id,name,mimeType,size,createdTime,modifiedTime,owners)',
                orderBy: 'modifiedTime desc',
            };
            const response = await drive.files.list(driveParams);
            let files = response.data.files?.map(file => ({
                id: file.id,
                name: file.name,
                mimeType: file.mimeType,
                size: file.size,
                createdTime: file.createdTime,
                modifiedTime: file.modifiedTime,
                driveUrl: `https://drive.google.com/file/d/${file.id}/view`,
                owners: file.owners?.map(owner => ({
                    displayName: owner.displayName,
                    emailAddress: owner.emailAddress,
                })),
            })) || [];
            // Apply offset and limit to results
            if (offset > 0 || limit < files.length) {
                const originalCount = files.length;
                files = files.slice(offset, offset + limit);
                console.log(`📁 Applied offset ${offset} and limit ${limit}: ${originalCount} -> ${files.length} files`);
            }
            return this.createSuccessResult({ files });
        }
        catch (error) {
            if (error.message === 'SCOPE_REQUIRED') {
                throw error;
            }
            return this.handleGoogleApiError(error);
        }
    }
}
exports.GoogleDriveListTool = GoogleDriveListTool;
// Export singleton instance
exports.googleDriveListTool = new GoogleDriveListTool();
