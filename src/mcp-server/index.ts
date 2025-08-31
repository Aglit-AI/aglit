#!/usr/bin/env node

import { config } from 'dotenv';
import { CompletionServer } from './completion-server.js';

// Load environment variables
config();

async function main() {
  try {
    const server = new CompletionServer({
      port: parseInt(process.env.SERVER_PORT || '8080'),
      ollamaUrl: process.env.OLLAMA_URL || 'http://localhost:11434',
      google: {
        clientId: process.env.GOOGLE_CLIENT_ID || '',
        clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
        redirectUri: process.env.GOOGLE_REDIRECT_URI || 'http://localhost:8080/auth/google/callback'
      },
      microsoft: {
        clientId: process.env.MICROSOFT_CLIENT_ID || '',
        clientSecret: process.env.MICROSOFT_CLIENT_SECRET || '',
        redirectUri: process.env.MICROSOFT_REDIRECT_URI || 'http://localhost:8080/auth/microsoft/callback',
        tenantId: process.env.MICROSOFT_TENANT_ID || 'common'
      }
    });

    await server.start();
    console.log('🚀 Completion Server started successfully!');
    console.log('Available integrations:');
    
    // Log available providers
    if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
      console.log('  ✅ Google Workspace');
    } else {
      console.log('  ⚠️  Google Workspace (not configured)');
    }
    
    if (process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET) {
      console.log('  ✅ Microsoft 365');
    } else {
      console.log('  ⚠️  Microsoft 365 (not configured)');
    }

    // Handle graceful shutdown
    process.on('SIGINT', async () => {
      console.log('\n🛑 Shutting down Completion Server...');
      process.exit(0);
    });

    process.on('SIGTERM', async () => {
      console.log('\n🛑 Shutting down Completion Server...');
      process.exit(0);
    });

  } catch (error) {
    console.error('❌ Failed to start Completion Server:', error);
    process.exit(1);
  }
}

main().catch(console.error);