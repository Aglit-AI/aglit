import { CallToolResult } from '@aglit-ai/types';
import type { Locator, Page } from 'playwright';
import { inject, singleton } from 'tsyringe';

import { BrowserCredentialService } from '../../../../profile/browser-credential-service';
import { BrowserService } from '../../../../core/browser-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

type LocatorStrategy = 'css' | 'label' | 'placeholder' | 'testId';

interface FieldLocatorConfig {
  strategy?: LocatorStrategy;
  value: string;
  exact?: boolean;
}

interface SubmitActionConfig {
  strategy?: 'none' | 'press_enter' | 'click';
  target?: FieldLocatorConfig;
}

@singleton()
export class InputLoginTool extends BaseBrowserTool {
  constructor(
    @inject('BrowserService') browserService: BrowserService,
    @inject('BrowserCredentialService')
    private readonly browserCredentialService: BrowserCredentialService
  ) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_input_login';
  }

  get name(): string {
    return '1p_browser_input_login';
  }

  get description(): string {
    return 'Securely fill username and password fields using stored credentials without revealing the secret values to the assistant.';
  }

  get shortDescription(): string {
    return 'Fill login forms with stored credentials';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web', 'Security'];
  }

  get providerId(): string {
    return 'system';
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        siteUrl: {
          type: 'string',
          description:
            'Website whose stored credentials should be used (e.g., https://app.example.com). The hostname must match a credential saved on this browser profile.',
        },
        browserId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. Provide a unique value to control multiple browsers concurrently.',
          default: 'default',
        },
        usernameField: {
          type: 'object',
          description: 'Locator definition for the username/email input on the page.',
          properties: {
            strategy: {
              type: 'string',
              enum: ['css', 'label', 'placeholder', 'testId'],
              default: 'css',
            },
            value: {
              type: 'string',
              description:
                'Selector or descriptor for the username field (CSS selector, label text, etc.).',
            },
            exact: {
              type: 'boolean',
              description:
                'When using label or placeholder strategies, whether the match must be exact.',
              default: true,
            },
          },
          required: ['value'],
        },
        passwordField: {
          type: 'object',
          description: 'Locator definition for the password input on the page.',
          properties: {
            strategy: {
              type: 'string',
              enum: ['css', 'label', 'placeholder', 'testId'],
              default: 'css',
            },
            value: {
              type: 'string',
              description:
                'Selector or descriptor for the password field (CSS selector, label text, etc.).',
            },
            exact: {
              type: 'boolean',
              description:
                'When using label or placeholder strategies, whether the match must be exact.',
              default: true,
            },
          },
          required: ['value'],
        },
        submit: {
          type: 'object',
          description: 'Optional submit action to trigger after filling the login fields.',
          properties: {
            strategy: {
              type: 'string',
              enum: ['none', 'press_enter', 'click'],
              default: 'none',
            },
            target: {
              type: 'object',
              description: 'Locator definition used when strategy is click.',
              properties: {
                strategy: {
                  type: 'string',
                  enum: ['css', 'label', 'placeholder', 'testId'],
                  default: 'css',
                },
                value: {
                  type: 'string',
                },
                exact: {
                  type: 'boolean',
                  default: true,
                },
              },
              required: ['value'],
            },
          },
        },
        waitAfter: {
          type: 'number',
          description: 'Milliseconds to wait after completing the fill/submit actions.',
          default: 500,
        },
      },
      required: ['siteUrl', 'usernameField', 'passwordField'],
    };
  }

  validateArgs(args: any): void {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be provided for input_login.');
    }

    this.assertNonEmptyString(args.siteUrl, 'siteUrl');
    this.validateLocatorConfig(args.usernameField, 'usernameField');
    this.validateLocatorConfig(args.passwordField, 'passwordField');

    if (args.submit) {
      const submit = args.submit as SubmitActionConfig;
      if (submit.strategy === 'click') {
        this.validateLocatorConfig(submit.target, 'submit.target');
      }
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    let sessionId: string | undefined;
    const browserId = this.getBrowserId(args, context);
    try {
      const agentId = this.resolveAgentId(args, context);
      const profileId: string | undefined = args.browserProfileId;
      if (!profileId) {
        throw new Error(
          'Browser profile ID is required to access stored credentials. Ensure the agent has a browser profile configured.'
        );
      }

      const session = this.getSessionForAgent(agentId, browserId, context);
      if (!session) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `❌ No active browser session found for browserId \"${browserId}\". Open the browser and navigate to the login page before calling input_login.`,
            },
          ],
          isError: true,
          _meta: {
            action: 'input_login',
            agentId,
            browserId,
          },
        };
        return { result, skipAutomaticCapture: true };
      }

      sessionId = session.sessionId;

      const { username, password, credential } =
        await this.browserCredentialService.resolveCredentialForSite(
          profileId,
          args.siteUrl,
          session.page.url()
        );

      console.log(
        `🔐 [InputLoginTool] Filling login form for ${credential.siteUrl} (${credential.id})`
      );

      await this.fillField(session.page, args.usernameField, username, 'username');
      await this.fillField(session.page, args.passwordField, password, 'password');

      await this.performSubmitIfRequested(
        session.page,
        args.submit as SubmitActionConfig | undefined
      );

      const waitAfter =
        typeof args.waitAfter === 'number' && Number.isFinite(args.waitAfter) && args.waitAfter > 0
          ? Math.min(args.waitAfter, 10000)
          : 0;
      if (waitAfter > 0) {
        await session.page.waitForTimeout(waitAfter);
      }

      await this.browserCredentialService.markCredentialUsed(profileId, credential.id);

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `✅ Login fields filled using stored credential for ${credential.siteUrl}. Sensitive values were substituted directly in the page.`,
          },
          {
            type: 'text',
            text: `Browser ID: ${browserId}`,
          },
        ],
        isError: false,
        _meta: {
          suppressScreenshot: true,
          action: 'input_login',
          credentialId: credential.id,
          browserProfileId: profileId,
          siteUrl: credential.siteUrl,
          agentId,
          sessionId: session.sessionId,
          browserId,
        },
      };

      return {
        result,
        sessionId,
        skipAutomaticCapture: true, // Prevent screenshots that could expose credentials
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `❌ Failed to fill login form: ${message}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'input_login',
          browserId,
          agentId: args.agentId || context?.agentId,
        },
      };

      return {
        result,
        sessionId,
        skipAutomaticCapture: true,
      };
    }
  }

  private assertNonEmptyString(value: unknown, fieldName: string): asserts value is string {
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new Error(`${fieldName} must be a non-empty string.`);
    }
  }

  private validateLocatorConfig(
    config: unknown,
    fieldName: string
  ): asserts config is FieldLocatorConfig {
    if (!config || typeof config !== 'object') {
      throw new Error(`${fieldName} must be an object with strategy and value.`);
    }

    const { value } = config as FieldLocatorConfig;
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new Error(`${fieldName}.value must be a non-empty string.`);
    }
  }

  private resolveLocator(page: Page, config: FieldLocatorConfig): Locator {
    const strategy: LocatorStrategy = config.strategy ?? 'css';
    const selector = config.value.trim();
    const exact = config.exact !== undefined ? Boolean(config.exact) : true;

    switch (strategy) {
      case 'label':
        return page.getByLabel(selector, { exact });
      case 'placeholder':
        return page.getByPlaceholder(selector, { exact });
      case 'testId':
        return page.getByTestId(selector);
      case 'css':
      default:
        return page.locator(selector);
    }
  }

  private async fillField(
    page: Page,
    config: FieldLocatorConfig,
    value: string,
    field: 'username' | 'password'
  ): Promise<void> {
    const locator = this.resolveLocator(page, config);

    await locator.waitFor({ state: 'visible', timeout: 5000 });

    // Ensure the field is cleared before inserting the secret
    await locator.fill('', { timeout: 5000 });
    await locator.fill(value, { timeout: 5000 });

    console.log(
      `🔐 [InputLoginTool] ${field === 'password' ? 'Password' : 'Username'} field filled.`
    );
  }

  private async performSubmitIfRequested(page: Page, submit?: SubmitActionConfig): Promise<void> {
    if (!submit || !submit.strategy || submit.strategy === 'none') {
      return;
    }

    if (submit.strategy === 'press_enter') {
      await page.keyboard.press('Enter');
      return;
    }

    if (submit.strategy === 'click') {
      if (!submit.target) {
        throw new Error('submit.target must be provided when submit.strategy is "click".');
      }
      const locator = this.resolveLocator(page, submit.target);
      await locator.waitFor({ state: 'visible', timeout: 5000 });
      await locator.click({ timeout: 5000 });
    }
  }
}
