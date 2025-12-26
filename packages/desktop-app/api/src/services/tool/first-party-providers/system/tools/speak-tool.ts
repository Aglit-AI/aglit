import { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  speak,
  speakAndPlay,
  getVoiceKey,
  getVoiceForLanguage,
  isLanguageSupported,
  AVAILABLE_VOICES,
  SUPPORTED_LANGUAGES,
  warmupKokoroEnvironment,
} from './kokoro-bridge';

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
      } = args;

      if (!text || typeof text !== 'string') {
        return this.createErrorResult('Text parameter is required', { windowId: 'system' });
      }

      if (text.length > 5000) {
        return this.createErrorResult('Text is too long (max 5000 characters)', {
          windowId: 'system',
        });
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

      if (save_to_file) {
        const result = await speak({
          text,
          voice,
          speed,
          lang,
          outputPath: output_path,
        });

        if (result.error) {
          return this.createErrorResult(result.error, { windowId: 'system' });
        }

        return this.createSuccessResult(
          { outputPath: result.outputPath },
          'system',
          `🔊 **Speech Generated** (${language})\n\nAudio saved to: ${result.outputPath}\n\nYou can play it with:\n\`\`\`bash\nafplay "${result.outputPath}"\n\`\`\``
        );
      } else {
        const result = await speakAndPlay({ text, voice, speed, lang });

        if (result.error) {
          return this.createErrorResult(result.error, { windowId: 'system' });
        }

        const preview = text.length > 100 ? text.slice(0, 100) + '...' : text;
        return this.createSuccessResult(
          { success: true },
          'system',
          `🔊 **Speech Played** (${language})\n\nSuccessfully converted and played:\n"${preview}"`
        );
      }
    } catch (error: any) {
      console.error('❌ [SpeakTool] Error:', error);
      return this.createErrorResult(error.message || 'Failed to generate speech', {
        windowId: 'system',
      });
    }
  }
}
