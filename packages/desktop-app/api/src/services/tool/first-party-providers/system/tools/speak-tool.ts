import { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  speak,
  speakAndPlay,
  getVoiceKey,
  AVAILABLE_VOICES,
  warmupPiperEnvironment,
} from './piper-bridge';

/**
 * Text-to-speech tool using Piper TTS
 */
export class SpeakTool extends BaseTool {
  constructor() {
    super();
    warmupPiperEnvironment(); // Kick off background Piper setup to hide first-run latency
  }

  get id(): string {
    return 'p1_system_speak';
  }

  get name(): string {
    return 'p1_system_speak';
  }

  get description(): string {
    const voices = Object.keys(AVAILABLE_VOICES).join(', ');
    return `Convert text to speech and play it aloud using high-quality neural TTS (Piper). Supports multiple languages (English, Spanish, French, German), genders (male/female), and accents (US, GB, ES, FR, DE). Available voices: ${voices}. Useful for reading notifications, announcements, or providing audio feedback.`;
  }

  get shortDescription(): string {
    return 'Text-to-speech with multiple voices and languages';
  }

  get categories(): string[] {
    return ['System', 'Audio'];
  }

  get providerId(): string {
    return 'system';
  }

  get inputSchema() {
    const voiceOptions = Object.keys(AVAILABLE_VOICES);

    return {
      type: 'object' as const,
      properties: {
        text: {
          type: 'string',
          description: 'The text to convert to speech',
        },
        language: {
          type: 'string',
          enum: ['en', 'es', 'fr', 'de'],
          description: 'Language code: en=English, es=Spanish, fr=French, de=German (default: en)',
          default: 'en',
        },
        gender: {
          type: 'string',
          enum: ['male', 'female'],
          description:
            'Voice gender: male or female (default: male). Works with language/accent to select voice.',
          default: 'male',
        },
        accent: {
          type: 'string',
          enum: ['US', 'GB', 'ES', 'FR', 'DE'],
          description:
            'Regional accent: US/GB for English, ES for Spanish, FR for French, DE for German (default: auto-selected based on language). Example: language=en + accent=GB = British English.',
        },
        voice: {
          type: 'string',
          enum: voiceOptions,
          description: `Direct voice selection (overrides language/gender/accent). Options: ${voiceOptions.join(', ')}. Format: language-accent-gender (e.g., en-US-male, fr-FR-female).`,
        },
        speed: {
          type: 'number',
          description: 'Speech speed multiplier (0.5 = slower, 2.0 = faster, default: 1.0)',
          minimum: 0.25,
          maximum: 4.0,
          default: 1.0,
        },
        save_to_file: {
          type: 'boolean',
          description: 'If true, save audio to file instead of playing it immediately',
          default: false,
        },
        output_path: {
          type: 'string',
          description: 'Path to save the audio file (only used if save_to_file is true)',
        },
      },
      required: ['text'],
    };
  }

  async execute(args: any, _context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const {
        text,
        language,
        gender,
        accent,
        voice: explicitVoice,
        speed = 1.0,
        save_to_file = false,
        output_path,
      } = args;

      if (!text || typeof text !== 'string') {
        return this.createErrorResult('Text parameter is required', { windowId: 'system' });
      }

      if (text.length > 5000) {
        return this.createErrorResult('Text is too long (max 5000 characters)', { windowId: 'system' });
      }

      // Determine voice to use
      const voice = explicitVoice || getVoiceKey(language, gender, accent);

      if (save_to_file) {
        const result = await speak({
          text,
          voice,
          speed,
          outputPath: output_path,
        });

        if (result.error) {
          return this.createErrorResult(result.error, { windowId: 'system' });
        }

        return this.createSuccessResult(
          { outputPath: result.outputPath },
          'system',
          `🔊 **Speech Generated** (${voice})\n\nAudio saved to: ${result.outputPath}\n\nYou can play it with:\n\`\`\`bash\nafplay "${result.outputPath}"\n\`\`\``
        );
      } else {
        const result = await speakAndPlay({ text, voice, speed });

        if (result.error) {
          return this.createErrorResult(result.error, { windowId: 'system' });
        }

        const preview = text.length > 100 ? text.slice(0, 100) + '...' : text;
        return this.createSuccessResult(
          { success: true },
          'system',
          `🔊 **Speech Played** (${voice})\n\nSuccessfully converted and played:\n"${preview}"`
        );
      }
    } catch (error: any) {
      console.error('❌ [SpeakTool] Error:', error);
      return this.createErrorResult(error.message || 'Failed to generate speech', { windowId: 'system' });
    }
  }
}
