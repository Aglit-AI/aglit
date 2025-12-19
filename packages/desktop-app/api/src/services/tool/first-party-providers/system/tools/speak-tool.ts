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
    return `Text-to-speech via Piper TTS. Supports en/es/fr/de, male/female voices, US/GB/ES/FR/DE accents.`;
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
        return this.createErrorResult('Text is too long (max 5000 characters)', {
          windowId: 'system',
        });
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
      return this.createErrorResult(error.message || 'Failed to generate speech', {
        windowId: 'system',
      });
    }
  }
}
