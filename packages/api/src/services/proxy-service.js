"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ProxyService = void 0;
const tsyringe_1 = require("tsyringe");
const axios_1 = __importDefault(require("axios"));
let ProxyService = class ProxyService {
    constructor() { }
    async generatePreviewProxy(provider, resourceId, options) {
        try {
            switch (provider.toLowerCase()) {
                case 'google':
                case 'drive':
                    return this.generateGoogleDrivePreview(resourceId, options);
                case 'onedrive':
                case 'microsoft':
                    return this.generateOneDrivePreview(resourceId, options);
                default:
                    return {
                        success: false,
                        error: `Unsupported provider: ${provider}`,
                        statusCode: 400
                    };
            }
        }
        catch (error) {
            console.error(`Proxy preview error for ${provider}:${resourceId}:`, error);
            return {
                success: false,
                error: error.message || 'Proxy preview failed',
                statusCode: 500
            };
        }
    }
    async fetchContent(provider, resourceId, options) {
        try {
            switch (provider.toLowerCase()) {
                case 'google':
                case 'drive':
                    return this.fetchGoogleDriveContent(resourceId, options);
                case 'onedrive':
                case 'microsoft':
                    return this.fetchOneDriveContent(resourceId, options);
                default:
                    return {
                        success: false,
                        error: `Unsupported provider: ${provider}`,
                        statusCode: 400
                    };
            }
        }
        catch (error) {
            console.error(`Content fetch error for ${provider}:${resourceId}:`, error);
            return {
                success: false,
                error: error.message || 'Content fetch failed',
                statusCode: 500
            };
        }
    }
    async generateGoogleDrivePreview(fileId, options) {
        try {
            // For Google Drive, we'll create an iframe wrapper that attempts to load
            // the authenticated content, with fallbacks for different access patterns
            const driveUrl = `https://drive.google.com/file/d/${fileId}/preview`;
            const driveEmbedUrl = `https://drive.google.com/file/d/${fileId}/preview?usp=embed`;
            const iframeHtml = `
<!DOCTYPE html>
<html>
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Google Drive Preview</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { 
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: #f8f9fa;
            overflow: hidden;
        }
        .preview-container {
            width: 100vw;
            height: 100vh;
            position: relative;
        }
        iframe {
            width: 100%;
            height: 100%;
            border: none;
            background: white;
        }
        .fallback {
            display: none;
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            text-align: center;
            padding: 2rem;
            background: white;
            border-radius: 8px;
            box-shadow: 0 2px 10px rgba(0,0,0,0.1);
            max-width: 400px;
        }
        .fallback.show {
            display: block;
        }
        .fallback h3 {
            color: #1a73e8;
            margin-bottom: 1rem;
        }
        .fallback p {
            color: #5f6368;
            margin-bottom: 1.5rem;
            line-height: 1.5;
        }
        .fallback a {
            display: inline-block;
            background: #1a73e8;
            color: white;
            padding: 0.75rem 1.5rem;
            text-decoration: none;
            border-radius: 4px;
            font-weight: 500;
        }
        .fallback a:hover {
            background: #1557b0;
        }
    </style>
</head>
<body>
    <div class="preview-container">
        <iframe id="preview-frame" src="${driveEmbedUrl}" sandbox="allow-scripts allow-same-origin allow-popups allow-forms">
        </iframe>
        
        <div id="fallback" class="fallback">
            <h3>Preview Unavailable</h3>
            <p>This file may be private or require different permissions to preview.</p>
            <a href="${driveUrl}" target="_blank" rel="noopener">Open in Google Drive</a>
        </div>
    </div>

    <script>
        const iframe = document.getElementById('preview-frame');
        const fallback = document.getElementById('fallback');
        let fallbackTimeout;

        // Show fallback if iframe fails to load within 10 seconds
        fallbackTimeout = setTimeout(() => {
            console.log('Preview timeout, showing fallback');
            fallback.classList.add('show');
        }, 10000);

        iframe.onload = function() {
            clearTimeout(fallbackTimeout);
            console.log('Preview iframe loaded successfully');
        };

        iframe.onerror = function() {
            clearTimeout(fallbackTimeout);
            console.log('Preview iframe failed to load');
            fallback.classList.add('show');
        };

        // Try alternative URLs if the first one fails
        setTimeout(() => {
            try {
                // Check if iframe content is accessible (will throw if blocked by CORS)
                iframe.contentDocument;
            } catch (e) {
                console.log('Trying alternative preview URL');
                iframe.src = '${driveUrl}';
            }
        }, 2000);
    </script>
</body>
</html>`;
            return {
                success: true,
                content: iframeHtml,
                contentType: 'text/html',
                headers: {
                    // Remove X-Frame-Options to allow embedding in iframes
                    'Content-Security-Policy': "default-src 'self' 'unsafe-inline' https://drive.google.com https://*.googleapis.com; frame-src https://drive.google.com https://*.googleapis.com;",
                    'Cache-Control': 'no-cache, no-store, must-revalidate'
                }
            };
        }
        catch (error) {
            return {
                success: false,
                error: error.message || 'Google Drive preview generation failed',
                statusCode: 500
            };
        }
    }
    async fetchGoogleDriveContent(fileId, options) {
        try {
            // Use Google Drive API to fetch file content with authentication
            const response = await axios_1.default.get(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
                headers: {
                    'Authorization': `Bearer ${options.accessToken}`,
                },
                responseType: 'arraybuffer'
            });
            // Determine content type from response headers
            const contentType = response.headers['content-type'] || 'application/octet-stream';
            return {
                success: true,
                content: response.data,
                contentType,
                headers: {
                    'Content-Type': contentType,
                    'Cache-Control': 'private, max-age=3600'
                },
                isBuffer: true
            };
        }
        catch (error) {
            if (error.response?.status === 401) {
                return {
                    success: false,
                    error: 'Authentication failed - please re-authenticate',
                    statusCode: 401
                };
            }
            return {
                success: false,
                error: error.message || 'Google Drive content fetch failed',
                statusCode: error.response?.status || 500
            };
        }
    }
    async generateOneDrivePreview(resourceId, options) {
        // Placeholder for OneDrive preview generation
        return {
            success: false,
            error: 'OneDrive preview not yet implemented',
            statusCode: 501
        };
    }
    async fetchOneDriveContent(resourceId, options) {
        // Placeholder for OneDrive content fetching
        return {
            success: false,
            error: 'OneDrive content fetch not yet implemented',
            statusCode: 501
        };
    }
};
exports.ProxyService = ProxyService;
exports.ProxyService = ProxyService = __decorate([
    (0, tsyringe_1.injectable)(),
    __metadata("design:paramtypes", [])
], ProxyService);
