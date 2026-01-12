import { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../../base-tool';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  ensureSlidesEnvironment,
  createPresentation,
  addSlide,
  addText,
  addImage,
  addShape,
  setBackground,
  addTransition,
  addAnimation,
  savePresentation,
  openPresentation,
  SlidesResult,
} from './slides-bridge';

/**
 * Tool for creating and editing PowerPoint presentations.
 * Uses python-pptx for basic slide operations and LibreOffice UNO for advanced animations.
 */
export class SlidesTool extends BaseTool {
  get id(): string {
    return 'p1_slides';
  }

  get name(): string {
    return 'p1_slides';
  }

  get displayName(): string {
    return 'Create Slides';
  }

  get description(): string {
    return `Create and edit PowerPoint presentations. Supports creating slides, adding text, images, shapes, backgrounds, transitions, and animations.

Actions:
- create: Create a new presentation
- add_slide: Add a slide to an existing presentation
- add_text: Add a text box to a slide
- add_image: Add an image to a slide
- add_shape: Add a shape to a slide
- set_background: Set slide or presentation background
- add_transition: Add slide transition (requires LibreOffice)
- add_animation: Add element animation (requires LibreOffice)
- save: Save the presentation to a file
- open: Open the presentation in the default app`;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        action: {
          type: 'string',
          enum: [
            'create',
            'add_slide',
            'add_text',
            'add_image',
            'add_shape',
            'set_background',
            'add_transition',
            'add_animation',
            'save',
            'open',
          ],
          description: 'The action to perform',
        },
        // For create action
        title: {
          type: 'string',
          description: 'Title for the presentation (create action)',
        },
        width: {
          type: 'number',
          description: 'Slide width in inches (default: 13.333 for 16:9)',
        },
        height: {
          type: 'number',
          description: 'Slide height in inches (default: 7.5 for 16:9)',
        },
        // For add_slide action
        presentation_id: {
          type: 'string',
          description: 'ID of the presentation to modify',
        },
        layout: {
          type: 'string',
          enum: ['blank', 'title', 'title_content', 'section_header', 'two_content', 'comparison'],
          description: 'Slide layout type (default: blank)',
        },
        // For add_text action
        slide_index: {
          type: 'number',
          description: 'Index of the slide to add content to (0-based)',
        },
        text: {
          type: 'string',
          description: 'Text content to add',
        },
        x: {
          type: 'number',
          description: 'X position in inches from left edge',
        },
        y: {
          type: 'number',
          description: 'Y position in inches from top edge',
        },
        text_width: {
          type: 'number',
          description: 'Width of text box in inches',
        },
        text_height: {
          type: 'number',
          description: 'Height of text box in inches',
        },
        font_size: {
          type: 'number',
          description: 'Font size in points',
        },
        font_color: {
          type: 'string',
          description: 'Font color as hex (e.g., "#FFFFFF")',
        },
        font_bold: {
          type: 'boolean',
          description: 'Whether text is bold',
        },
        alignment: {
          type: 'string',
          enum: ['left', 'center', 'right'],
          description: 'Text alignment',
        },
        // For add_image action
        image_path: {
          type: 'string',
          description: 'Path to the image file',
        },
        image_width: {
          type: 'number',
          description: 'Image width in inches',
        },
        image_height: {
          type: 'number',
          description: 'Image height in inches',
        },
        maintain_aspect_ratio: {
          type: 'boolean',
          description: 'Whether to maintain aspect ratio when resizing',
        },
        // For add_shape action
        shape_type: {
          type: 'string',
          enum: ['rectangle', 'oval', 'rounded_rectangle', 'diamond', 'triangle', 'arrow_right', 'arrow_left', 'arrow_up', 'arrow_down', 'star', 'pentagon', 'hexagon'],
          description: 'Type of shape to add',
        },
        shape_width: {
          type: 'number',
          description: 'Shape width in inches',
        },
        shape_height: {
          type: 'number',
          description: 'Shape height in inches',
        },
        fill_color: {
          type: 'string',
          description: 'Shape fill color as hex (e.g., "#3498db")',
        },
        line_color: {
          type: 'string',
          description: 'Shape outline color as hex',
        },
        line_width: {
          type: 'number',
          description: 'Shape outline width in points',
        },
        // For set_background action
        background_color: {
          type: 'string',
          description: 'Background color as hex (e.g., "#1a1a2e")',
        },
        background_image: {
          type: 'string',
          description: 'Path to background image',
        },
        apply_to_all: {
          type: 'boolean',
          description: 'Apply background to all slides',
        },
        // For add_transition action (requires LibreOffice)
        transition_type: {
          type: 'string',
          enum: ['fade', 'push', 'wipe', 'split', 'reveal', 'random_bars', 'shape', 'uncover', 'cover', 'dissolve', 'checkerboard', 'blinds', 'clock', 'zoom'],
          description: 'Type of slide transition',
        },
        transition_duration: {
          type: 'number',
          description: 'Transition duration in seconds',
        },
        // For add_animation action (requires LibreOffice)
        element_index: {
          type: 'number',
          description: 'Index of the element to animate on the slide',
        },
        animation_type: {
          type: 'string',
          enum: ['appear', 'fade_in', 'fly_in', 'float_in', 'split', 'wipe', 'shape', 'wheel', 'random_bars', 'grow', 'zoom', 'bounce', 'pulse', 'fade_out', 'fly_out', 'float_out'],
          description: 'Type of animation effect',
        },
        animation_duration: {
          type: 'number',
          description: 'Animation duration in seconds',
        },
        animation_trigger: {
          type: 'string',
          enum: ['on_click', 'with_previous', 'after_previous'],
          description: 'When the animation triggers',
        },
        animation_direction: {
          type: 'string',
          enum: ['from_left', 'from_right', 'from_top', 'from_bottom', 'from_top_left', 'from_top_right', 'from_bottom_left', 'from_bottom_right'],
          description: 'Direction of the animation (for directional animations)',
        },
        // For save action
        output_path: {
          type: 'string',
          description: 'Path to save the presentation file',
        },
        // For open action
        file_path: {
          type: 'string',
          description: 'Path to the presentation file to open',
        },
      },
      required: ['action'],
    };
  }

  get autoExecute(): boolean | string[] {
    // Auto-execute for read-only/safe actions
    return ['create', 'add_slide', 'add_text', 'add_image', 'add_shape', 'set_background', 'add_transition', 'add_animation'];
  }

  async execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    const { action } = args;

    try {
      // Ensure Python environment is set up
      await ensureSlidesEnvironment();

      let result: SlidesResult;

      switch (action) {
        case 'create':
          result = await createPresentation({
            title: args.title,
            width: args.width,
            height: args.height,
          });
          break;

        case 'add_slide':
          if (!args.presentation_id) {
            return this.createErrorResult('presentation_id is required for add_slide action');
          }
          result = await addSlide({
            presentationId: args.presentation_id,
            layout: args.layout,
          });
          break;

        case 'add_text':
          if (!args.presentation_id) {
            return this.createErrorResult('presentation_id is required for add_text action');
          }
          result = await addText({
            presentationId: args.presentation_id,
            slideIndex: args.slide_index ?? 0,
            text: args.text ?? '',
            x: args.x,
            y: args.y,
            width: args.text_width,
            height: args.text_height,
            fontSize: args.font_size,
            fontColor: args.font_color,
            fontBold: args.font_bold,
            alignment: args.alignment,
          });
          break;

        case 'add_image':
          if (!args.presentation_id) {
            return this.createErrorResult('presentation_id is required for add_image action');
          }
          if (!args.image_path) {
            return this.createErrorResult('image_path is required for add_image action');
          }
          result = await addImage({
            presentationId: args.presentation_id,
            slideIndex: args.slide_index ?? 0,
            imagePath: args.image_path,
            x: args.x,
            y: args.y,
            width: args.image_width,
            height: args.image_height,
            maintainAspectRatio: args.maintain_aspect_ratio,
          });
          break;

        case 'add_shape':
          if (!args.presentation_id) {
            return this.createErrorResult('presentation_id is required for add_shape action');
          }
          result = await addShape({
            presentationId: args.presentation_id,
            slideIndex: args.slide_index ?? 0,
            shapeType: args.shape_type ?? 'rectangle',
            x: args.x,
            y: args.y,
            width: args.shape_width,
            height: args.shape_height,
            fillColor: args.fill_color,
            lineColor: args.line_color,
            lineWidth: args.line_width,
          });
          break;

        case 'set_background':
          if (!args.presentation_id) {
            return this.createErrorResult('presentation_id is required for set_background action');
          }
          result = await setBackground({
            presentationId: args.presentation_id,
            slideIndex: args.apply_to_all ? undefined : (args.slide_index ?? 0),
            color: args.background_color,
            imagePath: args.background_image,
            applyToAll: args.apply_to_all,
          });
          break;

        case 'add_transition':
          if (!args.presentation_id) {
            return this.createErrorResult('presentation_id is required for add_transition action');
          }
          result = await addTransition({
            presentationId: args.presentation_id,
            slideIndex: args.slide_index ?? 0,
            transitionType: args.transition_type ?? 'fade',
            duration: args.transition_duration,
          });
          break;

        case 'add_animation':
          if (!args.presentation_id) {
            return this.createErrorResult('presentation_id is required for add_animation action');
          }
          result = await addAnimation({
            presentationId: args.presentation_id,
            slideIndex: args.slide_index ?? 0,
            elementIndex: args.element_index ?? 0,
            animationType: args.animation_type ?? 'fade_in',
            duration: args.animation_duration,
            trigger: args.animation_trigger,
            direction: args.animation_direction,
          });
          break;

        case 'save':
          if (!args.presentation_id) {
            return this.createErrorResult('presentation_id is required for save action');
          }
          if (!args.output_path) {
            return this.createErrorResult('output_path is required for save action');
          }
          result = await savePresentation({
            presentationId: args.presentation_id,
            outputPath: args.output_path,
          });
          break;

        case 'open':
          if (!args.file_path) {
            return this.createErrorResult('file_path is required for open action');
          }
          result = await openPresentation(args.file_path);
          break;

        default:
          return this.createErrorResult(`Unknown action: ${action}`);
      }

      if (result.error) {
        return this.createErrorResult(result.error);
      }

      return this.createSuccessResult(result.data, result.message);
    } catch (error: any) {
      console.error(`❌ [SlidesTool] Error:`, error);
      return this.createErrorResult(error.message || 'Failed to execute slides operation');
    }
  }
}
