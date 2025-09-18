"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.googleDriveReadTool = exports.GoogleDriveReadTool = void 0;
const googleapis_1 = require("googleapis");
const google_tool_base_1 = require("./google-tool-base");
/**
 * Google Drive Read Tool - Read content from Google Drive files
 */
class GoogleDriveReadTool extends google_tool_base_1.GoogleToolBase {
    constructor() {
        super(...arguments);
        this.toolId = 'google_drive_read_file';
        this.toolName = 'Google Drive Read File';
        this.toolDescription = 'Read content from a Google Drive file using Google\'s built-in text extraction';
        this.requiredScope = 'https://www.googleapis.com/auth/drive';
    }
    getInputSchema() {
        return {
            type: 'object',
            properties: {
                fileId: {
                    type: 'string',
                    description: 'Google Drive file ID to read'
                }
            },
            required: ['fileId']
        };
    }
    getOutputSchema() {
        return {
            type: 'object',
            properties: {
                fileName: { type: 'string', 'x-type': 'plaintext' },
                mimeType: { type: 'string' },
                size: { type: 'number' },
                driveUrl: { type: 'string', 'x-type': 'url' },
                url: { type: 'string', 'x-type': 'url' },
                signedUrl: { type: 'string', 'x-type': 'url' },
                signedPreviewUrl: { type: 'string', 'x-type': 'url' },
                parsedContent: { type: 'string', 'x-type': 'plaintext' },
                createdTime: { type: 'string' },
                modifiedTime: { type: 'string' },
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
            },
            required: ['fileId', 'fileName', 'mimeType']
        };
    }
    async execute(parameters, userConnection) {
        try {
            const auth = this.createAuthClient(userConnection);
            const drive = googleapis_1.google.drive({ version: 'v3', auth });
            const { fileId } = parameters;
            if (!fileId || typeof fileId !== 'string') {
                throw new Error('fileId is required and must be a string');
            }
            // Validate file ID format
            if (!this.isValidFileId(fileId)) {
                throw new Error(`Invalid file ID format: "${fileId}"`);
            }
            const fileResult = await this.readSingleFile(drive, auth, fileId);
            return this.createSuccessResult(fileResult);
        }
        catch (error) {
            if (error.message === 'SCOPE_REQUIRED') {
                throw error;
            }
            return this.handleGoogleApiError(error);
        }
    }
    async readSingleFile(drive, auth, fileId) {
        // Get file metadata
        const fileMetadata = await drive.files.get({
            fileId: fileId,
            fields: 'id,name,mimeType,size,createdTime,modifiedTime,owners,webViewLink',
        });
        const originalMimeType = fileMetadata.data.mimeType || '';
        const file = {
            id: fileMetadata.data.id || '',
            name: fileMetadata.data.name || '',
            mimeType: originalMimeType,
            size: fileMetadata.data.size ? parseInt(fileMetadata.data.size) : undefined,
            createdTime: fileMetadata.data.createdTime || undefined,
            modifiedTime: fileMetadata.data.modifiedTime || undefined,
            webViewLink: fileMetadata.data.webViewLink || undefined,
            owners: fileMetadata.data.owners?.map((owner) => ({
                displayName: owner.displayName || undefined,
                emailAddress: owner.emailAddress || undefined,
            })) || undefined
        };
        // Generate URLs
        const url = `https://drive.google.com/file/d/${file.id}/view`;
        const driveUrl = url; // Provide consistent field naming with list tool
        const signedUrl = this.generateSignedDownloadUrl(auth, file.id, file.name);
        const signedPreviewUrl = this.generateSignedPreviewUrl(auth, file.id, file.name);
        // Check cache first
        const cacheKey = `${file.id}:${file.modifiedTime || ''}`;
        const cached = GoogleDriveReadTool.cache.get(cacheKey);
        // Attempt text extraction comprehensively (always try to return parsed text)
        let parsedContent = cached?.parsedContent;
        if (!parsedContent) {
            try {
                if (file.mimeType?.startsWith('application/vnd.google-apps.')) {
                    // Google Workspace docs: fast export to text/csv
                    parsedContent = await this.extractGoogleWorkspaceContent(drive, fileId, file.mimeType || '');
                }
                else if (['text/plain', 'application/json', 'text/csv', 'text/html', 'text/css', 'text/javascript', 'application/javascript', 'text/markdown', 'application/xml', 'text/xml'].includes(file.mimeType || '')) {
                    // Direct text-like files: download as-is
                    const response = await drive.files.get({ fileId, alt: 'media' });
                    parsedContent = String(response.data || '').trim() || undefined;
                }
                else {
                    // Non-Google formats: perform conversion-based extraction to ensure text is returned
                    parsedContent = await this.extractOfficeDocumentContent(drive, fileId, file.mimeType || '', file.name || '');
                }
            }
            catch (error) {
                console.log('📖 Text extraction failed:', error);
                // Leave parsedContent undefined
            }
        }
        const result = {
            fileId: file.id,
            fileName: file.name || 'Unknown',
            mimeType: file.mimeType || 'application/octet-stream',
            size: file.size,
            driveUrl,
            url,
            signedUrl,
            signedPreviewUrl,
            parsedContent,
            createdTime: file.createdTime,
            modifiedTime: file.modifiedTime,
            owners: file.owners
        };
        GoogleDriveReadTool.cache.set(cacheKey, result);
        return result;
    }
    /**
     * Extract text content using Google's built-in capabilities
     */
    async extractTextContent(drive, fileId, mimeType, fileName) {
        const supportedTextFormats = [
            'text/plain', 'application/json', 'text/csv', 'text/html',
            'text/css', 'text/javascript', 'application/javascript',
            'text/markdown', 'application/xml', 'text/xml'
        ];
        const supportedOfficeFormats = [
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // .docx
            'application/msword', // .doc
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', // .xlsx
            'application/vnd.ms-excel', // .xls
            'application/vnd.openxmlformats-officedocument.presentationml.presentation', // .pptx
            'application/vnd.ms-powerpoint', // .ppt
            'application/pdf'
        ];
        // 1. Direct text files - download as-is
        if (supportedTextFormats.includes(mimeType)) {
            const response = await drive.files.get({
                fileId: fileId,
                alt: 'media',
            });
            return String(response.data || '');
        }
        // 2. Google Workspace documents - use export API
        if (mimeType.startsWith('application/vnd.google-apps.')) {
            return await this.extractGoogleWorkspaceContent(drive, fileId, mimeType);
        }
        // 3. Any other uploaded documents - try blob conversion approach
        return await this.extractOfficeDocumentContent(drive, fileId, mimeType, fileName);
    }
    /**
     * Extract content from Google Workspace documents using export API
     */
    async extractGoogleWorkspaceContent(drive, fileId, mimeType) {
        let exportMimeType = 'text/plain';
        // Use CSV for spreadsheets to preserve structure
        if (mimeType === 'application/vnd.google-apps.spreadsheet') {
            exportMimeType = 'text/csv';
        }
        try {
            const response = await drive.files.export({
                fileId: fileId,
                mimeType: exportMimeType,
            });
            return String(response.data || '');
        }
        catch (error) {
            console.log(`📖 Failed to export Google Workspace document: ${error.message}`);
            return undefined;
        }
    }
    /**
     * Extract content from any uploaded document using Google Drive's conversion capabilities
     */
    async extractOfficeDocumentContent(drive, fileId, mimeType, fileName) {
        try {
            console.log(`📖 Attempting text extraction for ${fileName} (${mimeType})`);
            // Try using files.copy to convert the document to Google Docs format
            try {
                const tempFileName = `temp_conversion_${Date.now()}_${fileName}`;
                // Use files.copy to convert to Google Docs format
                const copyResponse = await drive.files.copy({
                    fileId: fileId,
                    resource: {
                        name: tempFileName,
                        mimeType: 'application/vnd.google-apps.document' // Convert to Google Docs
                    }
                });
                const tempFileId = copyResponse.data.id;
                if (tempFileId) {
                    try {
                        // Now export the converted Google Doc as text
                        const textResponse = await drive.files.export({
                            fileId: tempFileId,
                            mimeType: 'text/plain',
                        });
                        if (textResponse.data) {
                            const textContent = String(textResponse.data).trim();
                            if (textContent) {
                                console.log(`📖 Successfully extracted text from ${fileName} via copy conversion`);
                                // Clean up temp file
                                await drive.files.delete({ fileId: tempFileId }).catch(() => { });
                                return textContent;
                            }
                        }
                    }
                    catch (exportError) {
                        console.log(`📖 Export after copy conversion failed: ${exportError}`);
                    }
                    // Clean up temp file
                    await drive.files.delete({ fileId: tempFileId }).catch(() => { });
                }
            }
            catch (copyError) {
                console.log(`📖 Copy conversion failed: ${copyError.message}`);
            }
            // Fallback: try direct export (works for some formats)
            try {
                const response = await drive.files.export({
                    fileId: fileId,
                    mimeType: 'text/plain',
                });
                if (response.data) {
                    const textContent = String(response.data).trim();
                    if (textContent) {
                        console.log(`📖 Successfully extracted text from ${fileName} via direct export`);
                        return textContent;
                    }
                }
            }
            catch (directExportError) {
                console.log(`📖 Direct export failed: ${directExportError.message}`);
            }
            // If all methods fail
            console.log(`📖 No text extraction method worked for ${mimeType}`);
            return `[Text extraction not supported for this ${mimeType} file by Google Drive]`;
        }
        catch (error) {
            console.log(`📖 Document text extraction failed: ${error.message}`);
            return `[Error extracting text from ${fileName}: ${error.message}]`;
        }
    }
    isValidFileId(fileId) {
        // Google Drive file IDs should be 10-50 characters containing only letters, numbers, hyphens, and underscores
        if (fileId.length < 10 || fileId.length > 50 || !/^[a-zA-Z0-9_-]+$/.test(fileId)) {
            return false;
        }
        // Check for repetitive patterns that indicate hallucination
        if (/(.{3,})\1{2,}/.test(fileId)) {
            return false;
        }
        return true;
    }
    createDataSummary(data) {
        if (data.fileName) {
            const hasContent = data.parsedContent ? ' (with extracted content)' : '';
            return `Read file: ${data.fileName}${hasContent}`;
        }
        return 'File read successfully';
    }
}
exports.GoogleDriveReadTool = GoogleDriveReadTool;
// Simple in-memory cache keyed by fileId:modifiedTime
GoogleDriveReadTool.cache = new Map();
// Export singleton instance
exports.googleDriveReadTool = new GoogleDriveReadTool();
