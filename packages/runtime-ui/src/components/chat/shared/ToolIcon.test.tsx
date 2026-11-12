import { render, fireEvent } from '@testing-library/react';
import { COMPUTER_APP_ICONS, createToolPresentation } from '@aglit-ai/types';
import { ToolIcon } from './ToolIcon';

it('renders the audited stream app icon when its owning tool has a generic icon', () => {
  const streamIcon = 'data:image/png;base64,c3RyZWFt';
  const view = render(<ToolIcon src={streamIcon} presentation={{ icon: 'https://example.com/platform.svg', glyph: null }} />);
  expect(view.container.querySelector('img')?.getAttribute('src')).toBe(streamIcon);
});

it('uses the same terminal app asset for shell and terminal tool presentations', () => {
  for (const toolName of ['p1_terminal', 'exec_command', 'Bash']) {
    const presentation = createToolPresentation({ toolName });
    const view = render(<ToolIcon toolPresentation={presentation} />);
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe(COMPUTER_APP_ICONS.terminal);
    view.unmount();
  }
});

it('retains a supplied native app icon and falls back when it cannot load', () => {
  const appIcon = 'data:image/png;base64,bmF0aXZl';
  const presentation = createToolPresentation({ toolName: 'p1_computer_use', appId: 'com.apple.calculator', appIcon });
  const view = render(<ToolIcon toolPresentation={presentation} fallback={<span>App unavailable</span>} />);
  expect(view.container.querySelector('img')?.getAttribute('src')).toBe(appIcon);
  fireEvent.error(view.container.querySelector('img')!);
  expect(view.getByText('App unavailable')).toBeTruthy();
});
