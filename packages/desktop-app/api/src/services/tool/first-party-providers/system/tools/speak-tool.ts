import {
  CallToolResult,
  buildIntroPhraseFilename,
  INTRO_PHRASE_SESSION_ID,
  INTRO_PHRASE_ASSET_SUBDIR,
} from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  speak,
  playAudioFile,
  getVoiceKey,
  getVoiceForLanguage,
  isLanguageSupported,
  AVAILABLE_VOICES,
  SUPPORTED_LANGUAGES,
  warmupKokoroEnvironment,
} from './kokoro-bridge';
import { resolveSessionDirectories } from '../../../utils/session-desktop-artifacts';
import { PathManager } from '../../../../../utils/path-manager';

/** Get the sessions directory path for an agent */
function getAgentSessionsPath(agentId: string): string {
  const userDataDir = PathManager.getUserDataPath();
  return path.join(userDataDir, 'agents', agentId, 'sessions');
}

/**
 * Text-to-speech tool using Kokoro TTS
 */
export class SpeakTool extends BaseTool {
  constructor() {
    super();
    warmupKokoroEnvironment(); // Kick off background Kokoro setup to hide first-run latency
  }

  get id(): string {
    return 'p1_system_speak';
  }

  get name(): string {
    return 'p1_system_speak';
  }

  get description(): string {
    return `Text-to-speech via Kokoro TTS. High-quality neural voices with natural intonation.

Parameters:
- text (required): The text to speak
- language (optional): Language code for the text. Defaults to "en" (English). Supported: ${SUPPORTED_LANGUAGES.join(', ')}
- speed (optional): Speech speed multiplier. Defaults to 1.2
- save_to_file (optional): If true, saves audio to file instead of playing
- output_path (optional): Custom output path when save_to_file is true
- play_locally (optional): Play audio locally on the desktop app (ignored for remote chat)
- generate_audio_only (optional): Generate and save audio without playing
- use_cached (optional): Check for pre-generated cached audio first (for intro phrases)

IMPORTANT: For mixed-language content, call this tool separately for each language segment. Each language uses an optimized native voice.`;
  }

  get shortDescription(): string {
    return 'Text-to-speech with natural neural voices';
  }

  get categories(): string[] {
    return ['System', 'Audio'];
  }

  get providerId(): string {
    return 'system';
  }

  async execute(args: any, _context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const {
        text,
        language = 'en',
        voice: explicitVoice,
        speed,
        save_to_file = false,
        output_path,
        play_locally,
        generate_audio_only,
        use_cached,
        __remoteAccess,
      } = args;

      if (!text || typeof text !== 'string') {
        return this.createErrorResult('Text parameter is required', { windowId: 'system' });
      }

      if (text.length > 5000) {
        return this.createErrorResult('Text is too long (max 5000 characters)', {
          windowId: 'system',
        });
      }

      // Check for cached intro phrase audio if requested
      if (use_cached && _context?.agentId) {
        const cachedFilename = buildIntroPhraseFilename(text);
        const agentSessionsPath = getAgentSessionsPath(_context.agentId);
        const cachedFilePath = path.join(
          agentSessionsPath,
          INTRO_PHRASE_SESSION_ID,
          INTRO_PHRASE_ASSET_SUBDIR,
          cachedFilename
        );

        if (fs.existsSync(cachedFilePath)) {
          console.log('🎤 [SpeakTool] Found cached intro audio:', cachedFilePath);
          const audioPath = `/session-assets/${encodeURIComponent(
            _context.agentId
          )}/${INTRO_PHRASE_SESSION_ID}/${INTRO_PHRASE_ASSET_SUBDIR}/${encodeURIComponent(
            cachedFilename
          )}`;

          const shouldPlayLocally =
            save_to_file !== true &&
            play_locally !== false &&
            __remoteAccess !== true &&
            generate_audio_only !== true;

          // Play locally if requested
          if (shouldPlayLocally) {
            const playback = await playAudioFile(cachedFilePath);
            if (playback.error) {
              console.warn('⚠️ [SpeakTool] Failed to play cached audio:', playback.error);
              // Fall through to generate new audio
            } else {
              const preview = text.length > 100 ? text.slice(0, 100) + '...' : text;
              return this.createSuccessResult(
                { success: true, audioPath, playedLocally: true, cached: true },
                'system',
                `🔊 **Speech Played (Cached)** (${language})\n\n"${preview}"`
              );
            }
          } else {
            // Return cached audio path for remote playback
            const preview = text.length > 100 ? text.slice(0, 100) + '...' : text;
            return this.createSuccessResult(
              { success: true, audioPath, playedLocally: false, cached: true },
              'system',
              `🔊 **Speech Ready (Cached)** (${language})\n\n"${preview}"`
            );
          }
        } else {
          console.log('🎤 [SpeakTool] No cached audio found at:', cachedFilePath);
        }
      }

      // Check if language is supported
      if (!isLanguageSupported(language)) {
        return this.createErrorResult(
          `Language "${language}" requires espeak-ng to be installed. On macOS: brew install espeak-ng`,
          { windowId: 'system' }
        );
      }

      // Get voice and language settings based on language parameter
      const langConfig = getVoiceForLanguage(language);
      const voice = explicitVoice || langConfig.voice;
      const lang = langConfig.lang;

      const shouldPlayLocally =
        save_to_file !== true &&
        play_locally !== false &&
        __remoteAccess !== true &&
        generate_audio_only !== true;

      let outputPath = output_path;
      let audioPath = output_path;

      if (!outputPath) {
        const sessionDirs = resolveSessionDirectories(_context);
        if (sessionDirs && _context?.agentId && _context?.sessionId) {
          const sessionDir = path.join(sessionDirs.sessionPath, 'artifacts', 'speech');
          fs.mkdirSync(sessionDir, { recursive: true });
          const fileName = `speak-${Date.now()}.wav`;
          outputPath = path.join(sessionDir, fileName);
          audioPath = `/session-assets/${encodeURIComponent(
            _context.agentId
          )}/${encodeURIComponent(_context.sessionId)}/artifacts/speech/${encodeURIComponent(
            fileName
          )}`;
        } else {
          const fileName = `speak-${Date.now()}.wav`;
          outputPath = path.join(os.tmpdir(), fileName);
          audioPath = outputPath;
        }
      } else if (_context?.agentId && _context?.sessionId) {
        const sessionDirs = resolveSessionDirectories(_context);
        if (sessionDirs && outputPath.startsWith(sessionDirs.sessionPath)) {
          const relativePath = path
            .relative(sessionDirs.sessionPath, outputPath)
            .split(path.sep)
            .join('/');
          audioPath = `/session-assets/${encodeURIComponent(
            _context.agentId
          )}/${encodeURIComponent(_context.sessionId)}/${relativePath}`;
        }
      }

      const result = await speak({
        text,
        voice,
        speed,
        lang,
        outputPath,
      });

      if (result.error) {
        return this.createErrorResult(result.error, { windowId: 'system' });
      }

      if (shouldPlayLocally) {
        const playback = await playAudioFile(outputPath);
        if (playback.error) {
          return this.createErrorResult(playback.error, { windowId: 'system' });
        }
        if (!save_to_file && !output_path) {
          try {
            fs.unlinkSync(outputPath);
          } catch (err) {
            console.warn('Failed to clean up temp audio file:', err);
          }
        }
      }

      const preview = text.length > 100 ? text.slice(0, 100) + '...' : text;
      return this.createSuccessResult(
        { success: true, audioPath, playedLocally: shouldPlayLocally },
        'system',
        `🔊 **Speech ${shouldPlayLocally ? 'Played' : 'Generated'}** (${language})\n\n"${preview}"`
      );
    } catch (error: any) {
      console.error('❌ [SpeakTool] Error:', error);
      return this.createErrorResult(error.message || 'Failed to generate speech', {
        windowId: 'system',
      });
    }
  }
}
