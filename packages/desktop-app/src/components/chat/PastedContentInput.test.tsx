import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

import { PastedContentInput, stripPastedTags } from './PastedContentInput';

const renderInput = async (element: ReactElement) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  await act(async () => {
    root.render(element);
  });

  return {
    host,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
};

const placeCaretAtEnd = (container: HTMLElement) => {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.setStart(container, container.childNodes.length);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
};

describe('PastedContentInput', () => {
  it('strips pasted tags for rendered text', () => {
    // Pasted tags should be removed before displaying content elsewhere.
    const value = 'Hello <x_aglit_ai_pasted>World</x_aglit_ai_pasted>';
    expect(stripPastedTags(value)).toBe('Hello World');
  });

  it('sanitizes pasted content and notifies onChange', async () => {
    // Paste should normalize CRLF and call onChange with the new content.
    const onChange = jest.fn();
    const { host, cleanup } = await renderInput(
      <PastedContentInput value="" onChange={onChange} placeholder="Type here" />
    );

    const editable = host.querySelector('.pasted-content-input') as HTMLDivElement;
    expect(editable).not.toBeNull();

    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: { getData: () => 'Line 1\r\nLine 2' },
    });

    await act(async () => {
      editable.dispatchEvent(pasteEvent);
    });

    expect(onChange).toHaveBeenCalledWith('Line 1\nLine 2');

    await cleanup();
  });

  it('inserts a newline on Shift+Enter', async () => {
    // Shift+Enter should insert a newline for multi-line input.
    const onChange = jest.fn();
    const { host, cleanup } = await renderInput(
      <PastedContentInput value="Hello" onChange={onChange} placeholder="Type here" />
    );

    const editable = host.querySelector('.pasted-content-input') as HTMLDivElement;
    editable.textContent = 'Hello';
    placeCaretAtEnd(editable);

    (document as any).queryCommandSupported = () => false;
    (document as any).execCommand = () => false;

    await act(async () => {
      editable.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true })
      );
    });

    expect(onChange).toHaveBeenCalledWith('Hello\n');

    await cleanup();
  });

  it('forwards Enter without Shift to onKeyDown', async () => {
    // Desktop Enter without Shift should forward to parent handler.
    const onKeyDown = jest.fn();
    const { host, cleanup } = await renderInput(
      <PastedContentInput value="Hello" onChange={jest.fn()} onKeyDown={onKeyDown} />
    );

    const editable = host.querySelector('.pasted-content-input') as HTMLDivElement;

    await act(async () => {
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    expect(onKeyDown).toHaveBeenCalled();

    await cleanup();
  });

  it('forwards dropped files to onDropFiles', async () => {
    const onDropFiles = jest.fn(() => true);
    const { host, cleanup } = await renderInput(
      <PastedContentInput value="" onChange={jest.fn()} onDropFiles={onDropFiles} />
    );

    const editable = host.querySelector('.pasted-content-input') as HTMLDivElement;
    const file = new File(['hello'], 'hello.txt', { type: 'text/plain' });
    const fileList = {
      0: file,
      length: 1,
      item: (index: number) => (index === 0 ? file : null),
    };
    const dropEvent = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(dropEvent, 'dataTransfer', {
      value: {
        files: fileList,
        types: ['Files'],
        dropEffect: 'none',
      },
    });

    await act(async () => {
      editable.dispatchEvent(dropEvent);
    });

    expect(onDropFiles).toHaveBeenCalledWith([file]);

    await cleanup();
  });
});
