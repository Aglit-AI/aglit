import { createContext } from 'react';
import { SessionResourceLink, type SessionResourceScope } from './live-stream/SessionResourceLink';
import { parseSessionResourceUri } from './live-stream/sessionResourceUri';

export const NativeUserInputScopeContext = createContext<SessionResourceScope | undefined>(undefined);

export function NativeUserInputQuestion({ text, scope }: { text: string; scope?: SessionResourceScope }) {
  if (!scope || !text.includes('/session-resources/')) return text;
  const parts = text.split(/(\[[^\]\n]*\]\(\/session-resources\/[^\s)]+\)|\/session-resources\/[^\s)\]<>]+)/g);
  return parts.map((part, index) => {
    if (index % 2 === 0) return part;
    const uri = part.startsWith('[') ? part.slice(part.indexOf('](') + 2, -1) : part;
    const label = part.startsWith('[') ? part.slice(1, part.indexOf('](')).trim() : '';
    return parseSessionResourceUri(uri)
      ? <SessionResourceLink key={index} href={uri} scope={scope} className="underline underline-offset-2">{label || 'Open resource'}</SessionResourceLink>
      : part;
  });
}
