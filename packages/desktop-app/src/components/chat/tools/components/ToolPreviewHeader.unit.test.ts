import { describe, expect, it } from '@jest/globals';
import { CircleCheck } from 'lucide-react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { ToolPreviewHeader } from './ToolPreviewHeader';
import { ToolPreviewPresentationProvider } from '../../shared/ToolPreviewPresentation';
import { TimelineToolPreviewProvider } from '../../tool-previews/TimelineToolPreviewContext';

describe('ToolPreviewHeader', () => {
  it.each(['default', 'success', 'error', 'warning', 'info'] as const)(
    'keeps the %s header monochrome',
    tone => {
      const markup = renderToStaticMarkup(
        createElement(ToolPreviewHeader, {
          icon: createElement(CircleCheck),
          title: 'Page loaded',
          tone,
        })
      );

      expect(markup).toContain('text-neutral-950');
      expect(markup).not.toMatch(/text-(?:emerald|rose|amber|sky)-/);
    }
  );

  it('keeps title, status, and actions in one truncating flow row', () => {
    const markup = renderToStaticMarkup(
      createElement(ToolPreviewHeader, {
        icon: createElement(CircleCheck),
        title: 'A very long backend-provided preview title',
        status: createElement('span', null, 'Running'),
        action: createElement('button', null, 'Open'),
      })
    );

    expect(markup).toContain('data-tool-preview-header-title');
    expect(markup).toContain('min-w-0 truncate');
    expect(markup).toContain('data-tool-preview-header-status');
    expect(markup).toContain('data-tool-preview-header-action');
    expect(markup.indexOf('data-tool-preview-header-title')).toBeLessThan(
      markup.indexOf('data-tool-preview-header-action')
    );
    expect(markup.indexOf('data-tool-preview-header-status')).toBeLessThan(
      markup.indexOf('data-tool-preview-header-action')
    );
    expect(markup).toContain('ml-auto inline-flex shrink-0 items-center');
    expect(markup).not.toMatch(/\babsolute\b|\btop-\d|\bright-\d/);
    expect(markup).toContain('padding-inline-start:env(safe-area-inset-left, 0px)');
    expect(markup).toContain('padding-inline-end:env(safe-area-inset-right, 0px)');
  });

  it('renders icons without a dark or outlined icon well', () => {
    const markup = renderToStaticMarkup(
      createElement(ToolPreviewHeader, {
        icon: createElement(CircleCheck),
        title: 'List History',
      })
    );

    expect(markup).toContain('data-tool-preview-header-icon');
    expect(markup).toContain('bg-transparent');
    expect(markup).not.toMatch(/bg-black|border-blue|outline-blue|ring-blue/);
  });

  it('shows the tool and action once when the reason repeats the action', () => {
    const presentation = {
      displayName: 'Browser',
      operationLabel: 'Read production workspace',
      reason: 'Read production workspace',
    } as any;
    const markup = renderToStaticMarkup(
      createElement(
        ToolPreviewPresentationProvider,
        { presentation },
        createElement(ToolPreviewHeader, { title: 'Read production workspace' })
      )
    );

    expect(markup).toContain('Browser');
    expect(markup).toContain('(Read production workspace)');
    expect(markup).not.toContain('data-tool-preview-header-reason');
  });
  it('keeps a compact employee row visible in timeline previews', () => {
    const presentation = {
      displayName: 'Employee',
      operationLabel: 'Check Run',
      reason: 'Checking details',
    } as any;
    const markup = renderToStaticMarkup(
      createElement(
        TimelineToolPreviewProvider,
        null,
        createElement(
          ToolPreviewPresentationProvider,
          { presentation },
          createElement(ToolPreviewHeader, {
            title: 'Employee',
            detail: 'Paused — Could someone physically unlock the attached iPhone?',
            hideReason: true,
          })
        )
      )
    );

    expect(markup).toContain('data-tool-preview-header');
    expect(markup).toContain('Employee');
    expect(markup).toContain('(Check Run)');
    expect(markup).toContain('Paused — Could someone physically unlock the attached iPhone?');
    expect(markup).not.toContain('Checking details');
    expect(markup).toContain('flex min-w-0 max-w-full items-center gap-1.5');
  });
});
