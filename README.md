# Enterprise Desktop — Electron + React + TypeScript (AI-wired)

End-to-end wiring to **OpenAI** and **Anthropic** through Electron IPC.
Renderer never holds API keys; they stay in the Electron main process.

## Prereqs
- Node 18+
- macOS/Windows/Linux

## Setup
1) Copy `.env.example` to `.env` and fill in your keys:
```env
OPENAI_API_KEY=sk-...
ANTHROPIC_API_KEY=sk-ant-...
# Optional overrides:
# OPENAI_MODEL=gpt-4o-mini
# ANTHROPIC_MODEL=claude-3-5-sonnet-latest
# OPENAI_BASE_URL=https://api.openai.com/v1
```

2) Install and run:
```bash
npm i
npm run dev
```

The app opens a window. Choose provider (OpenAI/Anthropic), type in the box,
and press ⌘Enter (or click send).

## Build
```bash
npm run build
npm run package
```

## Notes
- Keys are only read in **Electron main** via `dotenv`.
- Renderer calls `window.api.chat(...)` which invokes `ipcMain.handle('chat:send', ...)`.
- Swap models in `.env` or using the provider/model params.
