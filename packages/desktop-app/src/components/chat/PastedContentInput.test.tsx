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
    render: async (nextElement: ReactElement) => {
      await act(async () => {
        root.render(nextElement);
      });
    },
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

const placeCaretAtTextOffset = (container: HTMLElement, offset: number) => {
  const selection = window.getSelection();
  const textNode = container.firstChild;
  if (!selection || !textNode) return;
  const range = document.createRange();
  range.setStart(textNode, offset);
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

  it('forwards pasted files from clipboard files and items', async () => {
    const onPasteFiles = jest.fn(() => true);
    const { host, cleanup } = await renderInput(
      <PastedContentInput value="" onChange={jest.fn()} onPasteFiles={onPasteFiles} />
    );

    const editable = host.querySelector('.pasted-content-input') as HTMLDivElement;
    const firstFile = new File(['first'], 'first.png', { type: 'image/png' });
    const secondFile = new File(['second'], 'second.png', { type: 'image/png' });
    const fileList = {
      0: firstFile,
      length: 1,
      item: (index: number) => (index === 0 ? firstFile : null),
    };
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        files: fileList,
        items: [
          { kind: 'file', getAsFile: () => firstFile },
          { kind: 'file', getAsFile: () => secondFile },
        ],
        getData: () => '',
      },
    });

    await act(async () => {
      editable.dispatchEvent(pasteEvent);
    });

    expect(onPasteFiles).toHaveBeenCalledWith([firstFile, secondFile]);

    await cleanup();
  });

  it('deduplicates the same pasted file exposed through clipboard files and items', async () => {
    const onPasteFiles = jest.fn(() => true);
    const { host, cleanup } = await renderInput(
      <PastedContentInput value="" onChange={jest.fn()} onPasteFiles={onPasteFiles} />
    );

    const editable = host.querySelector('.pasted-content-input') as HTMLDivElement;
    const fileFromFiles = new File(['image'], 'image.png', {
      type: 'image/png',
      lastModified: 100,
    });
    const fileFromItems = new File(['image'], 'image.png', {
      type: 'image/png',
      lastModified: 200,
    });
    const fileList = {
      0: fileFromFiles,
      length: 1,
      item: (index: number) => (index === 0 ? fileFromFiles : null),
    };
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        files: fileList,
        items: [{ kind: 'file', getAsFile: () => fileFromItems }],
        getData: () => '',
      },
    });

    await act(async () => {
      editable.dispatchEvent(pasteEvent);
    });

    expect(onPasteFiles).toHaveBeenCalledWith([fileFromFiles]);

    await cleanup();
  });

  it('preserves caret position when external value sync rewrites text', async () => {
    const onChange = jest.fn();
    const { host, render, cleanup } = await renderInput(
      <PastedContentInput value="Hello" onChange={onChange} placeholder="Type here" />
    );

    const editable = host.querySelector('.pasted-content-input') as HTMLDivElement;
    editable.focus();
    placeCaretAtTextOffset(editable, 2);

    await render(
      <PastedContentInput value="Hello world" onChange={onChange} placeholder="Type here" />
    );

    const selection = window.getSelection();
    expect(editable.textContent).toBe('Hello world');
    expect(selection?.focusNode).toBe(editable.firstChild);
    expect(selection?.focusOffset).toBe(2);

    await cleanup();
  });

  it('does not overwrite an active local edit when the parent rerenders with the same stale value', async () => {
    const onChange = jest.fn();
    const { host, render, cleanup } = await renderInput(
      <PastedContentInput value="Hello" onChange={onChange} placeholder="Type here" />
    );

    const editable = host.querySelector('.pasted-content-input') as HTMLDivElement;
    editable.focus();
    editable.textContent = 'Hello!';
    placeCaretAtTextOffset(editable, 'Hello!'.length);

    await act(async () => {
      editable.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '!' })
      );
    });
    expect(onChange).toHaveBeenLastCalledWith('Hello!');

    await render(<PastedContentInput value="Hello" onChange={onChange} placeholder="Type here" />);

    const selection = window.getSelection();
    expect(editable.textContent).toBe('Hello!');
    expect(selection?.focusNode).toBe(editable.firstChild);
    expect(selection?.focusOffset).toBe('Hello!'.length);

    await cleanup();
  });

  it('does not truncate a fast local edit as intermediate parent values catch up', async () => {
    const onChange = jest.fn();
    const { host, render, cleanup } = await renderInput(
      <PastedContentInput value="" onChange={onChange} placeholder="Type here" />
    );

    const editable = host.querySelector('.pasted-content-input') as HTMLDivElement;
    editable.focus();
    editable.textContent = 'PATCHED_QUEUE_FINAL';
    placeCaretAtTextOffset(editable, 'PATCHED_QUEUE_FINAL'.length);

    await act(async () => {
      editable.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'L' })
      );
    });
    expect(onChange).toHaveBeenLastCalledWith('PATCHED_QUEUE_FINAL');

    await render(<PastedContentInput value="PATCHED_QUE" onChange={onChange} />);
    expect(editable.textContent).toBe('PATCHED_QUEUE_FINAL');

    await render(<PastedContentInput value="PATCHED_QUEUE" onChange={onChange} />);
    expect(editable.textContent).toBe('PATCHED_QUEUE_FINAL');

    await render(<PastedContentInput value="PATCHED_QUEUE_FINAL" onChange={onChange} />);
    await render(<PastedContentInput value="" onChange={onChange} />);
    expect(editable.textContent).toBe('');

    await cleanup();
  });

  it('clears an active local edit when a submitted message resets the draft', async () => {
    const onChange = jest.fn();
    const { host, render, cleanup } = await renderInput(
      <PastedContentInput value="" onChange={onChange} submissionVersion={0} />
    );

    const editable = host.querySelector('.pasted-content-input') as HTMLDivElement;
    editable.focus();
    editable.textContent = 'Sent message';
    await act(async () => {
      editable.dispatchEvent(new InputEvent('input', { bubbles: true }));
    });

    await render(<PastedContentInput value="" onChange={onChange} submissionVersion={1} />);
    expect(editable.textContent).toBe('');

    await cleanup();
  });

  it('places caret at the end when focused input hydrates from an empty value', async () => {
    const onChange = jest.fn();
    const { host, render, cleanup } = await renderInput(
      <PastedContentInput value="" onChange={onChange} placeholder="Type here" />
    );

    const editable = host.querySelector('.pasted-content-input') as HTMLDivElement;
    editable.focus();
    placeCaretAtEnd(editable);

    await render(
      <PastedContentInput value="Queued draft" onChange={onChange} placeholder="Type here" />
    );

    const selection = window.getSelection();
    expect(editable.textContent).toBe('Queued draft');
    expect(selection?.focusNode).toBe(editable.firstChild);
    expect(selection?.focusOffset).toBe('Queued draft'.length);

    await cleanup();
  });

  it('preserves typed spaces in single-line input', async () => {
    const onChange = jest.fn();
    const { host, cleanup } = await renderInput(
      <PastedContentInput value="Hello" onChange={onChange} placeholder="Type here" singleLine />
    );

    const editable = host.querySelector('.pasted-content-input') as HTMLDivElement;
    editable.textContent = 'Hello world';
    editable.focus();
    placeCaretAtTextOffset(editable, 6);

    await act(async () => {
      editable.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ' ' })
      );
    });

    expect(onChange).toHaveBeenLastCalledWith('Hello world');
    expect(editable.textContent).toBe('Hello world');

    await cleanup();
  });
});
