# aglit Desktop App

A desktop application with MCP (Model Context Protocol) tools that integrates with Google APIs for real email, calendar, and file management.

## 🚀 How It Works

This is a **proper desktop application** that ships with built-in OAuth credentials. Users don't need to create their own Google Cloud projects - the app includes everything needed for API access.

### OAuth Architecture

- **Single OAuth Client**: Ships with built-in Desktop OAuth credentials for all users
- **PKCE Security**: Uses Proof Key for Code Exchange for secure authentication  
- **Localhost Redirects**: Desktop apps automatically support localhost redirects
- **Real APIs**: Actual Gmail, Calendar, and Drive API integration (not demo mode)

### User Experience

1. User opens the app
2. Tries to send an email: "send email to john@example.com"
3. OAuth popup appears with real Google consent screen
4. User grants permission to "aglit"
5. Email is actually sent via Gmail API
6. Success! No setup required.

## 🔧 Technical Stack

- **Frontend**: React + TypeScript + Electron
- **Backend**: Node.js MCP server with Express
- **LLM**: Ollama (Gemma 3 model) 
- **APIs**: Google Gmail/Calendar/Drive APIs
- **Auth**: OAuth 2.0 Desktop flow with PKCE

## 📦 Setup & Run

```bash
# Install dependencies
npm install

# Start MCP server (in one terminal)
node simple-mcp-server.js

# Start the app (in another terminal)
npm run dev
```

## 🔐 Security

- OAuth credentials are embedded in the app (standard for desktop apps)
- PKCE prevents authorization code interception
- Scopes are limited to necessary permissions only
- No credentials stored on external servers

## 📱 Features

- **Email**: Send emails via Gmail
- **Calendar**: Create calendar events  
- **Files**: Access Google Drive files
- **Chat**: AI-powered conversation with tool execution
- **OAuth**: Seamless authentication flow

## 🛠️ Build

```bash
npm run build
npm run package
```

This is how desktop applications should work - no complex setup, just install and use!
