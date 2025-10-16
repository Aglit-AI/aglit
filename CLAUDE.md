# Claude Code Notes

## Important Development Guidelines

### DO NOT RUN `npm run build` DURING DEVELOPMENT

**CRITICAL**: The app uses Hot Module Reloading (HMR) for development. Running `npm run build` during development will crash the running application.

- Code changes are automatically picked up by HMR
- Only build when explicitly requested by the user
- Building is only needed for production deployments or testing production builds

### Development Workflow

1. Make code changes
2. Changes are automatically reloaded via HMR
3. Test changes in the running app
4. User will explicitly ask for build if needed

---

## Desktop Streaming Implementation

The desktop streaming feature uses Electron's desktopCapturer API to stream native macOS application windows.

### Key Components

- **DesktopCapturerService**: Core service for window capture (uses `desktopCapturer.getSources()` with thumbnails)
- **Pattern-based app detection**: Tool names are mapped to app names via patterns
- **SSE streaming**: Desktop frames sent via Server-Sent Events

### Supported Apps

- Calendar
- Messages
- Mail
- Contacts
- Notes
- Reminders
- Photos

### Adding New Apps

Add patterns to `TOOL_APP_MAPPING` in `provider-invocation-router.ts`:

```typescript
{ patterns: ['_your_tool_pattern'], appName: 'YourApp' }
```
