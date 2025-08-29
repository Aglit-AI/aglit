#!/usr/bin/env node

import { MCPIntegrationServer } from './server.js';
import dotenv from 'dotenv';

// Load environment variables
dotenv.config();

async function main() {
  const config = {
    google: process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET ? {
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
      redirectUri: process.env.GOOGLE_REDIRECT_URI || 'http://localhost:8080/auth/google/callback'
    } : undefined,
    
    microsoft: process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET ? {
      clientId: process.env.MICROSOFT_CLIENT_ID,
      clientSecret: process.env.MICROSOFT_CLIENT_SECRET,
      redirectUri: process.env.MICROSOFT_REDIRECT_URI || 'http://localhost:8080/auth/microsoft/callback',
      tenantId: process.env.MICROSOFT_TENANT_ID || 'common'
    } : undefined,
    
    serverPort: process.env.MCP_SERVER_PORT ? parseInt(process.env.MCP_SERVER_PORT) : 8080,
    serverHost: process.env.MCP_SERVER_HOST || 'localhost'
  };

  // Validate configuration - allow running without OAuth for testing
  if (!config.google && !config.microsoft) {
    console.warn('Warning: No OAuth providers configured. Running in demo mode.');
    console.warn('To enable OAuth providers, set environment variables:');
    console.warn('Google: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET');
    console.warn('Microsoft: MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET');
    // Don't exit - allow demo mode
  }

  try {
    const server = new MCPIntegrationServer(config);
    await server.start();
    
    console.log('🚀 MCP Integration Server started successfully!');
    console.log('Available integrations:', config.google ? 'Google' : '', config.microsoft ? 'Microsoft' : '');
    
    // Handle graceful shutdown
    process.on('SIGINT', async () => {
      console.log('\n⏹️  Shutting down MCP Integration Server...');
      await server.stop();
      process.exit(0);
    });
    
    process.on('SIGTERM', async () => {
      console.log('\n⏹️  Shutting down MCP Integration Server...');
      await server.stop();
      process.exit(0);
    });
    
  } catch (error) {
    console.error('Failed to start MCP Integration Server:', error);
    process.exit(1);
  }
}

main().catch(console.error);