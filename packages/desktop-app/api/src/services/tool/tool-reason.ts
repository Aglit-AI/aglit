/**
 * Build a default human-readable reason/description for a tool action based on its type and metadata.
 * This is used when the caller doesn't provide an explicit x_aglit_ai_tool_reason value.
 */
export function buildDefaultToolReason(
  actionType: string,
  meta: Record<string, any> = {}
): string {
  switch (actionType) {
    case 'click': {
      const windowCoords = meta.windowCoordinates ?? meta.coordinates ?? meta.clickCoordinates;
      const x =
        meta.x ??
        windowCoords?.x ??
        meta.screenCoordinates?.x ??
        meta.displayCoordinates?.x ??
        meta.coordinates?.x;
      const y =
        meta.y ??
        windowCoords?.y ??
        meta.screenCoordinates?.y ??
        meta.displayCoordinates?.y ??
        meta.coordinates?.y;
      const coords =
        typeof x === 'number' && typeof y === 'number' ? `(${x}, ${y})` : '(unknown)';
      const clickLabel =
        meta.clickType === 'double'
          ? 'Double-clicked'
          : meta.clickType === 'right'
            ? 'Right-clicked'
            : 'Clicked';
      const system = windowCoords ? ' (window coords)' : '';
      return `${clickLabel} at ${coords}${system}`;
    }
    case 'click_drag': {
      const hasWindowCoords = meta.windowCoordinates?.start && meta.windowCoordinates?.end;
      if (hasWindowCoords) {
        const { start, end } = meta.windowCoordinates;
        return `Dragged from (${start.x}, ${start.y}) to (${end.x}, ${end.y}) (window coords)`;
      }
      const startX = meta.startX ?? meta.start?.x;
      const startY = meta.startY ?? meta.start?.y;
      const endX = meta.endX ?? meta.end?.x;
      const endY = meta.endY ?? meta.end?.y;
      return `Dragged from (${startX}, ${startY}) to (${endX}, ${endY})`;
    }
    case 'type': {
      const textSource =
        meta.text ??
        meta.input ??
        meta.processedInput ??
        meta.text_to_be_typed ??
        meta.content ??
        '';
      if (typeof textSource !== 'string' || textSource.length === 0) {
        return 'Typed text';
      }
      const maxLength = 60;
      const displayText =
        textSource.length > maxLength ? `${textSource.substring(0, maxLength)}...` : textSource;
      const escapedText = displayText
        .replace(/\r/g, '\\r')
        .replace(/\n/g, '\\n')
        .replace(/\t/g, '\\t');
      return `Typed: "${escapedText}"`;
    }
    case 'keystroke': {
      const key = meta.key;
      if (!key) {
        return 'Pressed key';
      }
      const modifiers =
        meta.modifiers && Array.isArray(meta.modifiers) && meta.modifiers.length > 0
          ? `${meta.modifiers.join('+')}+`
          : '';
      return `Pressed: ${modifiers}${key}`;
    }
    case 'scroll': {
      const clicks = meta?.clicks;
      const deltaX = typeof meta?.deltaX === 'number' ? meta.deltaX : undefined;
      const deltaY = typeof meta?.deltaY === 'number' ? meta.deltaY : undefined;
      const direction = typeof meta?.direction === 'string' ? meta.direction.trim() : '';

      if (deltaX !== undefined || deltaY !== undefined) {
        const horizontal =
          deltaX !== undefined && deltaY !== undefined
            ? Math.abs(deltaX) >= Math.abs(deltaY)
            : deltaX !== undefined;
        if (horizontal) {
          if (!deltaX) {
            return 'Scroll: horizontal';
          }
          const directionLabel = deltaX > 0 ? 'right' : 'left';
          return `Scroll: ${directionLabel} ${Math.abs(deltaX)}px`;
        }
        if (deltaY === undefined || deltaY === 0) {
          return 'Scroll: vertical';
        }
        const directionLabel = deltaY > 0 ? 'down' : 'up';
        return `Scroll: ${directionLabel} ${Math.abs(deltaY)}px`;
      }

      if (direction) {
        const amount = clicks ? ` (${clicks} clicks)` : '';
        return `Scroll: ${direction}${amount}`;
      }

      if (clicks) {
        return `Scroll: ${clicks} clicks`;
      }

      return 'Scroll';
    }
    case 'execute_javascript': {
      const script = typeof meta?.script === 'string' ? meta.script : null;
      if (!script) {
        return 'JavaScript';
      }
      const firstLine = script.split('\n')[0].trim();
      const maxLength = 50;
      const displayScript =
        firstLine.length > maxLength ? `${firstLine.substring(0, maxLength)}...` : firstLine;
      return `JavaScript: ${displayScript}`;
    }
    case 'navigate': {
      const url = typeof meta?.url === 'string' ? meta.url : '';
      if (!url) {
        return 'Navigated to page';
      }
      const maxLength = 60;
      const displayUrl = url.length > maxLength ? `${url.substring(0, maxLength)}...` : url;
      return `Navigated to: ${displayUrl}`;
    }
    case 'start_recording': {
      const label =
        typeof meta?.desktopStreamLabel === 'string' ? meta.desktopStreamLabel : undefined;
      if (label && label.trim().length > 0) {
        return `Started recording (${label.trim()})`;
      }
      return 'Started recording';
    }
    case 'stop_recording': {
      const duration =
        typeof meta?.durationFormatted === 'string' ? meta.durationFormatted : undefined;
      if (duration) {
        return `Recording saved (${duration})`;
      }
      return 'Recording saved';
    }
    case 'view_app':
    case 'view_application':
    case 'view_desktop':
    case 'view_screens':
    case 'view_browser':
    case 'visual_analysis': {
      const visualTarget =
        typeof meta.visualTarget === 'string' ? meta.visualTarget.toLowerCase() : null;
      const action =
        actionType === 'visual_analysis' ? visualTarget : actionType.replace('view_', '');
      if (action === 'application' || action === 'app') {
        const { appName, windowTitle } = meta;
        if (windowTitle && typeof windowTitle === 'string') {
          return `Visual check: ${windowTitle}`;
        }
        if (appName && typeof appName === 'string') {
          return `Visual check: ${appName}`;
        }
        return 'Visual analysis (app)';
      }
      if (action === 'desktop' || action === 'screens') {
        const { displayId, screenId } = meta;
        if (displayId !== undefined) {
          return `Desktop #${displayId}`;
        }
        if (screenId !== undefined) {
          return `Desktop #${screenId}`;
        }
        return 'Desktop';
      }
      if (action === 'browser') {
        const { url, title } = meta;
        if (url && typeof url === 'string') {
          const maxLength = 60;
          const displayUrl = url.length > maxLength ? `${url.substring(0, maxLength)}...` : url;
          return `Visual check: ${displayUrl}`;
        }
        if (title && typeof title === 'string') {
          return `Visual check: ${title}`;
        }
        return 'Visual analysis (browser)';
      }
      return 'Visual analysis';
    }
    default: {
      const normalized = actionType
        .replace(/^p1_/, '')
        .replace(/_/g, ' ')
        .replace(/\b\w/g, match => match.toUpperCase());
      return normalized || 'Action performed';
    }
  }
}
