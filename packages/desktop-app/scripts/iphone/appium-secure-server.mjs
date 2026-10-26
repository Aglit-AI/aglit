// The bridge owns this stdio child. Never use the upstream CLI for focused text:
// its built-in set-value tool logs and returns the supplied text.
import { logger } from '@appium/support';
import { z } from 'zod';

// Appium preprocesses before emitting, retaining, or writing each log record.
// Keep this rule for the whole child lifetime: late driver errors must remain
// masked too. Parent bridge diagnostics retain command/status metadata only.
const log = logger.getLogger('aglit-phone-input').unwrap();
const masking = await log.loadSecureValuesPreprocessingRules({
  pattern: '[\\s\\S]+',
  replacer: '[phone driver log redacted]',
});
if (masking.issues.length || masking.rules.length !== 1) {
  throw new Error('Phone driver log protection unavailable');
}
process.env.APPIUM_MCP_OTEL_ENABLED = 'false';
process.env.APPIUM_MCP_OTEL_INCLUDE_ARGUMENT_VALUES = 'false';

const { createAppiumMcpServer } = await import('appium-mcp/core');
const focusedText = z.object({
  sessionId: z.string().min(1).max(256),
  secretText: z.string().max(32768),
  elementId: z.string().min(1).max(256).optional(),
}).strict();

const server = await createAppiumMcpServer({
  plugins: [{
    name: 'aglit-focused-phone-input',
    version: '1.0.0',
    register(registry, core) {
      registry.addTool({
        name: 'aglit_type_focused',
        description: 'Enter text in an explicitly owned phone session, at its focused field or resolved element, without returning the text.',
        parameters: focusedText,
        annotations: { readOnlyHint: false, openWorldHint: false },
        execute: async args => {
          // Validate closed inputs before resolving the session or sending keys.
          const input = focusedText.safeParse(args);
          if (!input.success) {
            return { isError: true, content: [{ type: 'text', text: 'Invalid focused phone input' }] };
          }
          try {
            const driver = core.getDriver(input.data.sessionId);
            if (!driver) {
              throw new Error('Owned phone session unavailable');
            }
            if (input.data.elementId !== undefined) {
              // Public embedded XCUITestDriver signature used by upstream's
              // set_value: setValue(text, elementId), in the selected context.
              if (typeof driver.setValue !== 'function') throw new Error('Phone element input unavailable');
              await driver.setValue(input.data.secretText, input.data.elementId);
            } else {
              if (typeof driver.performActions !== 'function') throw new Error('Phone focused input unavailable');
              // W3C keys are Unicode codepoints, including non-BMP characters.
              await driver.performActions([{
                type: 'key', id: 'keyboard',
                actions: Array.from(input.data.secretText).flatMap(value => [
                  { type: 'keyDown', value }, { type: 'keyUp', value },
                ]),
              }]);
            }
            return { content: [{ type: 'text', text: 'Focused phone input completed' }] };
          } catch {
            // Driver errors can echo request values. Never return their message,
            // stack, or cause across MCP or the HTTP bridge.
            return { isError: true, content: [{ type: 'text', text: 'Focused phone input failed; inspect the phone before retrying' }] };
          }
        },
      });
    },
  }],
});
await server.start({ transportType: 'stdio' });
