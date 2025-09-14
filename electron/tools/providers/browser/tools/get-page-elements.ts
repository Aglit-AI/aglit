import { CallToolResult } from '../../../../../shared/types/api.js';
import { BrowserSession } from '../types.js';
import { BaseBrowserTool } from '../base-browser-tool.js';
import sharp from 'sharp';

interface PageElement {
  index: number;
  tag: string;
  type?: string;
  text: string;
  attributes: Record<string, string>;
  boundingBox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  isVisible: boolean;
  isClickable: boolean;
  selector: string;
  confidence: number;
  category: 'Button' | 'Link' | 'Form Control' | 'Navigation' | 'Container' | 'Other';
  isTrulyClickable?: boolean;
}

export class GetPageElementsTool extends BaseBrowserTool {
  async execute(
    session: BrowserSession, 
    options: {
      includeHidden?: boolean;
      elementTypes?: string[];
      maxResults?: number;
      includeScreenshot?: boolean;
    } = {}
  ): Promise<CallToolResult> {
    try {
      const {
        includeHidden = false,
        elementTypes = ['button', 'a', 'input', 'select', 'textarea', 'form', '[onclick]', '[role="button"]'],
        maxResults = 50,
        includeScreenshot = true
      } = options;

      console.log(`🔍 [GetPageElements] Finding interactable elements on page`);

      // Use base class method for consistent element filtering
      const rawElements = await this.getInteractableElements(session, {
        includeHidden,
        maxResults
      });

      // Convert to PageElement format for compatibility
      const elements: PageElement[] = rawElements.map(el => ({
        index: el.index,
        tag: el.tag,
        type: el.type,
        text: el.text,
        attributes: el.attributes,
        boundingBox: {
          x: el.rect.x,
          y: el.rect.y,
          width: el.rect.width,
          height: el.rect.height
        },
        isVisible: el.isVisible,
        isClickable: el.isClickable,
        selector: el.selector,
        confidence: el.confidence,
        category: el.category,
        isTrulyClickable: el.isTrulyClickable
      }));

      // Take screenshot if requested
      let screenshot = null;
      if (includeScreenshot) {
        const screenshotBuffer = await session.page.screenshot({ 
          type: 'png', 
          fullPage: false,
          clip: undefined // Show current viewport
        });
        const compressedBuffer = await sharp(screenshotBuffer).jpeg({ quality: 70 }).toBuffer();
        screenshot = compressedBuffer.toString('base64');
      }

      // Format results
      const summary = {
        totalElements: elements.length,
        clickableElements: elements.filter(el => el.isClickable).length,
        visibleElements: elements.filter(el => el.isVisible).length,
        highConfidenceElements: elements.filter(el => el.confidence >= 80).length,
        mediumConfidenceElements: elements.filter(el => el.confidence >= 60 && el.confidence < 80).length,
        lowConfidenceElements: elements.filter(el => el.confidence < 60).length,
        elementTypes: [...new Set(elements.map(el => el.tag))],
        categories: [...new Set(elements.map(el => el.category))],
        pageTitle: await session.page.title(),
        pageUrl: session.page.url()
      };

      // Create formatted text output
      let resultText = `🔍 **Found ${elements.length} interactable elements on page**\n\n`;
      resultText += `📊 **Summary:**\n`;
      resultText += `- Total elements: ${summary.totalElements}\n`;
      resultText += `- High confidence (≥80%): ${summary.highConfidenceElements} 🟢\n`;
      resultText += `- Medium confidence (60-79%): ${summary.mediumConfidenceElements} 🟡\n`;
      resultText += `- Low confidence (<60%): ${summary.lowConfidenceElements} 🟠\n`;
      resultText += `- Categories: ${summary.categories.join(', ')}\n`;
      resultText += `- Page: ${summary.pageTitle} (${summary.pageUrl})\n\n`;

      if (elements.length > 0) {
        resultText += `📋 **Interactive Elements:**\n`;
        resultText += `*Use the ID number (e.g., "0", "1", "2") when clicking elements with click_element tool*\n\n`;
        elements.forEach((element, idx) => {
          const visibility = element.isVisible ? '👁️' : '🙈';
          const clickable = element.isClickable ? '🖱️' : '📄';
          const type = element.type ? `[${element.type}]` : '';

          // Confidence indicator
          let confidenceEmoji = '🟠'; // Low confidence
          if (element.confidence >= 80) confidenceEmoji = '🟢'; // High confidence
          else if (element.confidence >= 60) confidenceEmoji = '🟡'; // Medium confidence

          // Truly clickable indicator
          const trulyClickable = element.isTrulyClickable === true ? '✅' :
                                element.isTrulyClickable === false ? '⚠️' : '';

          resultText += `**ID: ${element.index}** ${visibility}${clickable} ${confidenceEmoji} \`<${element.tag}${type}>\` ${trulyClickable}\n`;
          resultText += `   ${element.category} (${element.confidence}% confidence)\n`;
          if (element.text) {
            resultText += `   Text: "${element.text}"\n`;
          }
          if (element.attributes.id) {
            resultText += `   HTML ID: #${element.attributes.id}\n`;
          }
          if (element.attributes.class) {
            resultText += `   Classes: .${element.attributes.class.split(' ').join('.')}\n`;
          }
          resultText += `   Position: (${element.boundingBox.x}, ${element.boundingBox.y})\n`;
          resultText += `   Size: ${element.boundingBox.width}×${element.boundingBox.height}\n`;
          resultText += `   Selector: ${element.selector}\n\n`;
        });
      } else {
        resultText += `No interactable elements found on this page.\n`;
      }

      return {
        content: [{
          type: 'text',
          text: resultText
        }],
        isError: false,
        _meta: {
          screenshot,
          elements,
          summary,
          sessionId: session.sessionId
        }
      };

    } catch (error) {
      console.error(`❌ [GetPageElements] Error:`, error);
      return {
        content: [{
          type: 'text',
          text: `Error finding page elements: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }
}