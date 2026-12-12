import { InputOptions } from '../components/chat/shared/InputOptions';
import { SuggestedReplyChip } from '../components/chat/shared/SuggestedReplyChip';

export function DemoSuggestions({ label, examples, submit }: {
  label: string; examples: string[]; submit: (text: string) => void;
}) {
  return <div role="group" aria-label={label} data-swipe-ignore style={{minWidth: 0}}>
    <InputOptions>
      {examples.map(text => <SuggestedReplyChip key={text} label={text} onClick={() => submit(text)} />)}
    </InputOptions>
  </div>;
}
