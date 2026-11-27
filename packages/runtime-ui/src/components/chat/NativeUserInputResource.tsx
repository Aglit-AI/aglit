import { createContext } from 'react';
import type { ApprovalResource } from '@aglit-ai/types';
import { ApprovalResourceAction } from './ApprovalResourceAction';
import { SessionResourceLink, type SessionResourceScope } from './live-stream/SessionResourceLink';
import { parseSessionResourceUri } from './live-stream/sessionResourceUri';

type NativeUserInputResourceProps = {
  scope: SessionResourceScope;
  resource?: ApprovalResource;
};

export const NativeUserInputResourceContext = createContext<NativeUserInputResourceProps | undefined>(undefined);

export function NativeUserInputTakeover({ scope, resource }: NativeUserInputResourceProps) {
  if (!resource || !parseSessionResourceUri(resource.uri)) return null;
  return <ApprovalResourceAction resource={resource} scope={scope} />;
}

export function NativeUserInputQuestion({ text, scope }: { text: string; scope?: SessionResourceScope }) {
  if (!scope || !text.includes('/session-resources/')) return text;
  const parts = text.split(/(\[[^\]\n]*\]\(\/session-resources\/[^\s)]+\)|\/session-resources\/[^\s)\]<>]+)/g);
  return parts.map((part, index) => {
    if (index % 2 === 0) return part;
    const uri = part.startsWith('[') ? part.slice(part.indexOf('](') + 2, -1) : part;
    return parseSessionResourceUri(uri)
      ? <SessionResourceLink key={index} href={uri} scope={scope} className="underline underline-offset-2">Open and take over</SessionResourceLink>
      : part;
  });
}
