# Spotify Integration Testing Guide

This guide provides examples for testing the `execute_applescript` tool with Spotify integration.

## Prerequisites

- macOS system
- Spotify app installed and signed in
- Apple Script automation permissions granted when prompted

## Basic Spotify Control Examples

### 1. Check if Spotify is Running

```json
{
  "script": "tell application \"System Events\"\n    if exists (processes where name is \"Spotify\") then\n        return \"Spotify is running\"\n    else\n        return \"Spotify is not running\"\n    end if\nend tell",
  "returnType": "string"
}
```

### 2. Launch Spotify

```json
{
  "script": "tell application \"Spotify\"\n    activate\n    return \"Spotify launched\"\nend tell",
  "returnType": "string"
}
```

### 3. Toggle Play/Pause

```json
{
  "script": "tell application \"Spotify\"\n    if player state is playing then\n        pause\n        return \"Playback paused\"\n    else\n        play\n        return \"Playback started\"\n    end if\nend tell",
  "returnType": "string"
}
```

### 4. Get Current Track Information (JSON)

```json
{
  "script": "tell application \"Spotify\"\n    if player state is not stopped then\n        set trackName to name of current track\n        set artistName to artist of current track\n        set albumName to album of current track\n        return \"{\\\"track\\\": \\\"\" & trackName & \"\\\", \\\"artist\\\": \\\"\" & artistName & \"\\\", \\\"album\\\": \\\"\" & albumName & \"\\\"}\"\n    else\n        return \"{\\\"error\\\": \\\"No track playing\\\"}\"\n    end if\nend tell",
  "returnType": "json"
}
```

### 5. Set Volume

```json
{
  "script": "tell application \"Spotify\"\n    set sound volume to 50\n    return \"Volume set to 50%\"\nend tell",
  "returnType": "string"
}
```

### 6. Skip to Next Track

```json
{
  "script": "tell application \"Spotify\"\n    next track\n    delay 1\n    set trackName to name of current track\n    return \"Skipped to: \" & trackName\nend tell",
  "returnType": "string"
}
```

### 7. Go to Previous Track

```json
{
  "script": "tell application \"Spotify\"\n    previous track\n    delay 1\n    set trackName to name of current track\n    return \"Back to: \" & trackName\nend tell",
  "returnType": "string"
}
```

### 8. Get Player State and Position (JSON)

```json
{
  "script": "tell application \"Spotify\"\n    set currentState to player state as string\n    set currentPos to player position\n    set trackDuration to duration of current track\n    return \"{\\\"state\\\": \\\"\" & currentState & \"\\\", \\\"position\\\": \" & currentPos & \", \\\"duration\\\": \" & trackDuration & \"}\"\nend tell",
  "returnType": "json"
}
```

## Advanced Examples

### Search and Play (Requires Spotify Premium)

```json
{
  "script": "tell application \"Spotify\"\n    play track \"spotify:search:bohemian rhapsody queen\"\n    delay 2\n    set trackName to name of current track\n    return \"Now playing: \" & trackName\nend tell",
  "returnType": "string"
}
```

### Create a Mini Player Status

```json
{
  "script": "tell application \"Spotify\"\n    if player state is not stopped then\n        set trackName to name of current track\n        set artistName to artist of current track\n        set currentState to player state as string\n        set currentPos to round(player position)\n        set trackDuration to round(duration of current track)\n        set posMinutes to round(currentPos / 60)\n        set posSecs to currentPos mod 60\n        set durMinutes to round(trackDuration / 60)\n        set durSecs to trackDuration mod 60\n        return trackName & \" by \" & artistName & \" [\" & currentState & \"] \" & posMinutes & \":\" & (posSecs as string) & \"/\" & durMinutes & \":\" & (durSecs as string)\n    else\n        return \"Spotify is not playing\"\n    end if\nend tell",
  "returnType": "string"
}
```

## Testing Workflow

1. **Start with status check**: Always check if Spotify is running first
2. **Launch if needed**: Use the launch command if Spotify isn't running
3. **Control playback**: Test play/pause, next/previous
4. **Get information**: Retrieve current track details
5. **Adjust settings**: Test volume control

## Common Issues and Solutions

### Permission Denied
- Grant automation permissions in System Preferences > Privacy & Security > Automation
- Allow the application to control Spotify

### Spotify Not Responding
- Make sure Spotify is fully loaded (not just the splash screen)
- Try clicking on Spotify to bring it to focus
- Restart Spotify if it becomes unresponsive

### Script Timeout
- Increase the timeout parameter for complex operations
- Some operations (like search) may take longer on slower systems

### Invalid Track Information
- Make sure a track is actually playing
- Check your Spotify account status (some features require Premium)

## Error Handling

The Apple Script tool includes built-in error handling for:
- Application not running
- Permission denied
- Invalid operations
- Timeout scenarios

Always check the `isError` flag in the response and handle errors appropriately in your application logic.

## Security Notes

The Apple Script execution includes security validation to prevent:
- Shell script execution
- File system manipulation
- System-level commands
- Network requests outside of Spotify control

This ensures safe operation while providing powerful Spotify integration capabilities.