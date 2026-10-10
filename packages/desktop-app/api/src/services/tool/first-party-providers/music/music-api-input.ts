import { getToolSchema } from '@aglit-ai/types';
import { validateGeneratedToolInput } from '../../tool-input-schema-validation';

/** Validate the execution envelope, then send only declared action fields over HTTP. */
export function musicApiInput(args: Record<string, unknown>): Record<string, any> {
  const validation = validateGeneratedToolInput('p1_music', args);
  if (!validation.ok) throw new Error('Invalid music input: ' + JSON.stringify(validation.issues));
  const schema = getToolSchema('p1_music')?.inputSchema as any;
  const action = schema?.oneOf?.find((branch: any) => branch.properties?.action?.const === args.action);
  if (!action?.properties) throw new Error('Music action schema unavailable');
  return Object.fromEntries(Object.keys(action.properties)
    .filter(key => Object.prototype.hasOwnProperty.call(args, key))
    .map(key => [key, args[key]]));
}
