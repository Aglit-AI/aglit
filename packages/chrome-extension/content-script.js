(() => {
  if (globalThis.__aglitContentScriptRuntime?.dispose) {
    try {
      globalThis.__aglitContentScriptRuntime.dispose();
    } catch {
      // Best effort cleanup of older injected runtime.
    }
  }

  const ACTION_RECORDER = {
    active: false,
    recordingId: null,
    maxEvents: 500,
    listenersAttached: false,
    lastInputByKey: new Map(),
    scrollTimer: null,
    lastScrollSentAt: 0,
  };

  const INPUT_EVENT_THROTTLE_MS = 300;
  const SCROLL_EVENT_THROTTLE_MS = 400;
  const ACTION_INDICATOR = {
    activeCount: 0,
    root: null,
    shownAtMs: 0,
    hideTimer: null,
  };
  const ACTION_INDICATOR_ROOT_ID = '__aglit_action_indicator_root__';
  const ACTION_INDICATOR_STYLE_ID = '__aglit_action_indicator_style__';
  const ACTION_INDICATOR_VISIBLE_CLASS = 'aglit-action-indicator-visible';
  const ACTION_INDICATOR_FRAME_CLASS = 'aglit-action-indicator-frame';
  const ACTION_INDICATOR_BADGE_CLASS = 'aglit-action-indicator-badge';
  const ACTION_INDICATOR_BADGE_ICON_CLASS = 'aglit-action-indicator-badge-icon';
  const ACTION_INDICATOR_BADGE_LABEL_CLASS = 'aglit-action-indicator-badge-label';
  const ACTION_INDICATOR_BRAND_ICON_PATH = 'icons/icon-32x32.png';
  const ACTION_INDICATOR_MIN_VISIBLE_MS = 6000;

  const ACTION_INDICATOR_STYLE_TEXT = `
@property --aglit-ring-angle {
  syntax: '<angle>';
  inherits: false;
  initial-value: 0deg;
}

#${ACTION_INDICATOR_ROOT_ID} {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483647;
  visibility: visible;
  opacity: 0;
  transition: opacity 120ms ease-out;
}

#${ACTION_INDICATOR_ROOT_ID}.${ACTION_INDICATOR_VISIBLE_CLASS} {
  opacity: 1;
}

#${ACTION_INDICATOR_ROOT_ID} .${ACTION_INDICATOR_BADGE_CLASS} {
  position: absolute;
  top: 18px;
  right: 12px;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: min(56vw, 420px);
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(7, 13, 28, 0.64);
  border: 1px solid rgba(148, 163, 184, 0.42);
  color: rgba(255, 255, 255, 0.98);
  font-family:
    "Sora",
    "Manrope",
    -apple-system,
    BlinkMacSystemFont,
    "SF Pro Display",
    "Segoe UI",
    "Roboto",
    "Helvetica Neue",
    Arial,
    sans-serif;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.25;
  letter-spacing: -0.004em;
  text-shadow:
    0 1px 2px rgba(0, 0, 0, 0.52),
    0 0 7px rgba(0, 0, 0, 0.38);
  white-space: nowrap;
  user-select: none;
  opacity: 0.9;
}

#${ACTION_INDICATOR_ROOT_ID} .${ACTION_INDICATOR_BADGE_ICON_CLASS} {
  width: 15px;
  height: 15px;
  min-width: 15px;
  object-fit: contain;
  display: inline-block;
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.55));
}

#${ACTION_INDICATOR_ROOT_ID} .${ACTION_INDICATOR_BADGE_LABEL_CLASS} {
  display: inline-block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

#${ACTION_INDICATOR_ROOT_ID} .${ACTION_INDICATOR_FRAME_CLASS} {
  position: absolute;
  inset: 4px;
  border-radius: 18px;
  padding: 6px;
  box-sizing: border-box;
  background: conic-gradient(
    from var(--aglit-ring-angle, 0deg),
    rgba(103, 232, 249, 0.05) 0deg,
    rgba(103, 232, 249, 0.1) 40deg,
    rgba(125, 211, 252, 0.95) 60deg,
    rgba(59, 130, 246, 0.98) 100deg,
    rgba(14, 165, 233, 0.62) 128deg,
    rgba(8, 47, 73, 0.16) 155deg,
    rgba(103, 232, 249, 0.05) 360deg
  );
  -webkit-mask:
    linear-gradient(#000 0 0) content-box,
    linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask:
    linear-gradient(#000 0 0) content-box,
    linear-gradient(#000 0 0);
  mask-composite: exclude;
  transform-origin: 50% 50%;
}

#${ACTION_INDICATOR_ROOT_ID}.${ACTION_INDICATOR_VISIBLE_CLASS} .${ACTION_INDICATOR_FRAME_CLASS} {
  box-shadow:
    0 0 0 1px rgba(2, 6, 23, 0.4),
    0 0 0 2px rgba(103, 232, 249, 0.72),
    0 0 14px rgba(56, 189, 248, 0.62),
    0 0 30px rgba(37, 99, 235, 0.38);
  animation:
    aglit-action-indicator-sweep 1.9s linear infinite,
    aglit-action-indicator-breathe 2.2s ease-in-out infinite;
}

@keyframes aglit-action-indicator-sweep {
  0% {
    --aglit-ring-angle: 0deg;
  }
  100% {
    --aglit-ring-angle: 360deg;
  }
}

@keyframes aglit-action-indicator-breathe {
  0% {
    opacity: 0.78;
  }
  50% {
    opacity: 1;
  }
  100% {
    opacity: 0.78;
  }
}
`;

  function ensureActionIndicator() {
    if (!document || !document.documentElement) {
      return null;
    }

    if (!document.getElementById(ACTION_INDICATOR_STYLE_ID)) {
      const style = document.createElement('style');
      style.id = ACTION_INDICATOR_STYLE_ID;
      style.textContent = ACTION_INDICATOR_STYLE_TEXT;
      (document.head || document.documentElement).appendChild(style);
    }

    if (ACTION_INDICATOR.root && document.contains(ACTION_INDICATOR.root)) {
      ensureActionIndicatorBadgeStructure(ACTION_INDICATOR.root);
      return ACTION_INDICATOR.root;
    }

    let root = document.getElementById(ACTION_INDICATOR_ROOT_ID);
    if (!root) {
      root = document.createElement('div');
      root.id = ACTION_INDICATOR_ROOT_ID;
      root.setAttribute('aria-hidden', 'true');
      const frame = document.createElement('div');
      frame.className = ACTION_INDICATOR_FRAME_CLASS;
      root.appendChild(frame);
      (document.body || document.documentElement).appendChild(root);
    }

    ensureActionIndicatorBadgeStructure(root);
    ACTION_INDICATOR.root = root;
    return root;
  }

  function ensureActionIndicatorBadgeStructure(root) {
    if (!root) {
      return;
    }

    let badge = root.querySelector(`.${ACTION_INDICATOR_BADGE_CLASS}`);
    if (!badge) {
      badge = document.createElement('div');
      badge.className = ACTION_INDICATOR_BADGE_CLASS;
      root.insertBefore(badge, root.firstChild);
    }

    let icon = badge.querySelector(`.${ACTION_INDICATOR_BADGE_ICON_CLASS}`);
    if (!(icon instanceof HTMLImageElement)) {
      if (icon) {
        icon.remove();
      }
      icon = document.createElement('img');
      icon.className = ACTION_INDICATOR_BADGE_ICON_CLASS;
      icon.alt = 'Aglit';
      badge.appendChild(icon);
    }
    try {
      icon.src = chrome.runtime.getURL(ACTION_INDICATOR_BRAND_ICON_PATH);
    } catch {
      // Keep badge functional if runtime URL resolution fails.
    }

    let label = badge.querySelector(`.${ACTION_INDICATOR_BADGE_LABEL_CLASS}`);
    if (!label) {
      const existingText = (badge.textContent || '').trim();
      label = document.createElement('span');
      label.className = ACTION_INDICATOR_BADGE_LABEL_CLASS;
      label.textContent = existingText || 'Aglit is controlling this tab';
      badge.textContent = '';
      badge.appendChild(icon);
      badge.appendChild(label);
    }
  }

  function syncActionIndicatorVisibility(immediate = false) {
    const root = ensureActionIndicator();
    if (!root) {
      return;
    }
    if (ACTION_INDICATOR.hideTimer) {
      clearTimeout(ACTION_INDICATOR.hideTimer);
      ACTION_INDICATOR.hideTimer = null;
    }
    if (ACTION_INDICATOR.activeCount > 0) {
      ACTION_INDICATOR.shownAtMs = Date.now();
      root.classList.add(ACTION_INDICATOR_VISIBLE_CLASS);
    } else {
      const elapsed = Date.now() - ACTION_INDICATOR.shownAtMs;
      const delay = immediate ? 0 : Math.max(0, ACTION_INDICATOR_MIN_VISIBLE_MS - elapsed);
      ACTION_INDICATOR.hideTimer = setTimeout(() => {
        ACTION_INDICATOR.hideTimer = null;
        if (ACTION_INDICATOR.activeCount <= 0) {
          root.classList.remove(ACTION_INDICATOR_VISIBLE_CLASS);
        }
      }, delay);
    }
  }

  function normalizeControllerName(value) {
    if (typeof value !== 'string') {
      return 'Aglit';
    }
    const trimmed = value.trim();
    if (!trimmed) {
      return 'Aglit';
    }
    return trimmed.slice(0, 64);
  }

  function updateActionIndicator(command, labelText) {
    const normalized =
      typeof command === 'string' && command.trim().length > 0
        ? command.trim().toLowerCase()
        : 'pulse';
    if (typeof labelText === 'string' && labelText.trim().length > 0) {
      const root = ensureActionIndicator();
      if (root) {
        const label = root.querySelector(`.${ACTION_INDICATOR_BADGE_LABEL_CLASS}`);
        if (label) {
          label.textContent = labelText.trim();
        }
      }
    }
    if (normalized === 'start') {
      ACTION_INDICATOR.activeCount += 1;
    } else if (normalized === 'stop') {
      ACTION_INDICATOR.activeCount = Math.max(0, ACTION_INDICATOR.activeCount - 1);
    } else if (normalized === 'reset') {
      ACTION_INDICATOR.activeCount = 0;
    } else {
      ACTION_INDICATOR.activeCount = Math.max(1, ACTION_INDICATOR.activeCount);
    }
    syncActionIndicatorVisibility(normalized === 'reset');
    return {
      ok: true,
      active: ACTION_INDICATOR.activeCount > 0,
      activeCount: ACTION_INDICATOR.activeCount,
    };
  }

  function cssEscape(value) {
    if (typeof value !== 'string') {
      return '';
    }
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(value);
    }
    return value.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
  }

  function truncateText(value, maxLength = 400) {
    if (typeof value !== 'string') {
      return '';
    }
    return value.length > maxLength ? value.slice(0, maxLength) : value;
  }

  function isElement(value) {
    return Boolean(value && value.nodeType === Node.ELEMENT_NODE);
  }

  function buildSelector(element) {
    if (!isElement(element)) {
      return null;
    }

    if (element.id) {
      return `#${cssEscape(element.id)}`;
    }

    const parts = [];
    let current = element;

    while (isElement(current) && parts.length < 8) {
      const tag = String(current.localName || '').toLowerCase();
      if (!tag) {
        break;
      }

      let part = tag;
      const classNames = Array.from(current.classList || [])
        .filter(Boolean)
        .slice(0, 2);
      if (classNames.length > 0) {
        part += `.${classNames.map(cssEscape).join('.')}`;
      }

      const parent = current.parentElement;
      if (parent) {
        const sameTagSiblings = Array.from(parent.children).filter(
          child => String(child.localName || '').toLowerCase() === tag
        );
        if (sameTagSiblings.length > 1) {
          const index = sameTagSiblings.indexOf(current) + 1;
          if (index > 0) {
            part += `:nth-of-type(${index})`;
          }
        }
      }

      parts.unshift(part);
      current = parent;
      if (current && String(current.localName || '').toLowerCase() === 'html') {
        parts.unshift('html');
        break;
      }
    }

    return parts.join(' > ') || null;
  }

  function getElementDetails(target) {
    const element = isElement(target) ? target : null;
    if (!element) {
      return {};
    }

    const tagName = String(element.tagName || '').toLowerCase();
    const role = typeof element.getAttribute === 'function' ? element.getAttribute('role') : null;
    const inputType =
      tagName === 'input' && 'type' in element ? String(element.type || '').toLowerCase() : null;

    return {
      selector: buildSelector(element),
      tagName,
      role: role || null,
      inputType,
      name:
        typeof element.getAttribute === 'function' ? element.getAttribute('name') || null : null,
      placeholder:
        typeof element.getAttribute === 'function'
          ? element.getAttribute('placeholder') || null
          : null,
      ariaLabel:
        typeof element.getAttribute === 'function'
          ? element.getAttribute('aria-label') || null
          : null,
      text:
        tagName === 'button' || tagName === 'a'
          ? truncateText((element.textContent || '').trim(), 120)
          : null,
    };
  }

  function sendRecordedEvent(eventType, details) {
    if (!ACTION_RECORDER.active) {
      return;
    }

    try {
      chrome.runtime.sendMessage({
        type: 'recordActionEvent',
        recordingId: ACTION_RECORDER.recordingId,
        eventType,
        url: window.location.href,
        title: document.title,
        details: details || {},
      });
    } catch {
      // Ignore messaging failures while recording.
    }
  }

  function onClick(event) {
    if (!ACTION_RECORDER.active || !event.isTrusted) {
      return;
    }
    const elementDetails = getElementDetails(event.target);
    sendRecordedEvent('click', {
      ...elementDetails,
      button: event.button,
      x: event.clientX,
      y: event.clientY,
    });
  }

  function shouldIgnoreInputElement(details) {
    const inputType = String(details?.inputType || '').toLowerCase();
    return inputType === 'password' || inputType === 'hidden';
  }

  function onInput(event) {
    if (!ACTION_RECORDER.active || !event.isTrusted) {
      return;
    }

    const elementDetails = getElementDetails(event.target);
    if (shouldIgnoreInputElement(elementDetails)) {
      return;
    }

    const selectorKey = elementDetails.selector || `${elementDetails.tagName || 'unknown'}:input`;
    const now = Date.now();
    const lastAt = ACTION_RECORDER.lastInputByKey.get(selectorKey) || 0;
    if (now - lastAt < INPUT_EVENT_THROTTLE_MS) {
      return;
    }
    ACTION_RECORDER.lastInputByKey.set(selectorKey, now);

    const value =
      event.target && typeof event.target.value === 'string'
        ? truncateText(event.target.value, 300)
        : null;

    sendRecordedEvent('input', {
      ...elementDetails,
      value,
    });
  }

  function onChange(event) {
    if (!ACTION_RECORDER.active || !event.isTrusted) {
      return;
    }

    const elementDetails = getElementDetails(event.target);
    if (shouldIgnoreInputElement(elementDetails)) {
      return;
    }

    const value =
      event.target && typeof event.target.value === 'string'
        ? truncateText(event.target.value, 300)
        : null;

    sendRecordedEvent('change', {
      ...elementDetails,
      value,
    });
  }

  function onKeyDown(event) {
    if (!ACTION_RECORDER.active || !event.isTrusted) {
      return;
    }
    if (event.key !== 'Enter') {
      return;
    }
    const elementDetails = getElementDetails(event.target);
    sendRecordedEvent('keydown_enter', {
      ...elementDetails,
    });
  }

  function onSubmit(event) {
    if (!ACTION_RECORDER.active || !event.isTrusted) {
      return;
    }
    const elementDetails = getElementDetails(event.target);
    sendRecordedEvent('submit', {
      ...elementDetails,
    });
  }

  function flushScrollEvent() {
    ACTION_RECORDER.scrollTimer = null;
    if (!ACTION_RECORDER.active) {
      return;
    }
    ACTION_RECORDER.lastScrollSentAt = Date.now();
    sendRecordedEvent('scroll', {
      x: window.scrollX,
      y: window.scrollY,
    });
  }

  function onScroll(event) {
    if (!ACTION_RECORDER.active || !event.isTrusted) {
      return;
    }
    const now = Date.now();
    if (now - ACTION_RECORDER.lastScrollSentAt > SCROLL_EVENT_THROTTLE_MS) {
      flushScrollEvent();
      return;
    }
    if (ACTION_RECORDER.scrollTimer) {
      clearTimeout(ACTION_RECORDER.scrollTimer);
    }
    ACTION_RECORDER.scrollTimer = setTimeout(flushScrollEvent, SCROLL_EVENT_THROTTLE_MS);
  }

  function attachRecorderListeners() {
    if (ACTION_RECORDER.listenersAttached) {
      return;
    }
    document.addEventListener('click', onClick, true);
    document.addEventListener('input', onInput, true);
    document.addEventListener('change', onChange, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('submit', onSubmit, true);
    window.addEventListener('scroll', onScroll, true);
    ACTION_RECORDER.listenersAttached = true;
  }

  function detachRecorderListeners() {
    if (!ACTION_RECORDER.listenersAttached) {
      return;
    }
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('input', onInput, true);
    document.removeEventListener('change', onChange, true);
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('submit', onSubmit, true);
    window.removeEventListener('scroll', onScroll, true);
    ACTION_RECORDER.listenersAttached = false;
    ACTION_RECORDER.lastInputByKey.clear();
    if (ACTION_RECORDER.scrollTimer) {
      clearTimeout(ACTION_RECORDER.scrollTimer);
      ACTION_RECORDER.scrollTimer = null;
    }
  }

  function startActionRecorder(message) {
    ACTION_RECORDER.active = true;
    ACTION_RECORDER.recordingId =
      typeof message?.recordingId === 'string' && message.recordingId.length > 0
        ? message.recordingId
        : `rec_${Date.now()}`;
    const maxEventsInput = Number(message?.maxEvents);
    ACTION_RECORDER.maxEvents = Number.isFinite(maxEventsInput)
      ? Math.max(1, Math.min(2000, Math.floor(maxEventsInput)))
      : 500;
    attachRecorderListeners();
    return {
      ok: true,
      recordingId: ACTION_RECORDER.recordingId,
      ready: true,
      url: window.location.href,
    };
  }

  function stopActionRecorder() {
    ACTION_RECORDER.active = false;
    const recordingId = ACTION_RECORDER.recordingId;
    ACTION_RECORDER.recordingId = null;
    detachRecorderListeners();
    return {
      ok: true,
      stopped: true,
      recordingId,
    };
  }

  function handleStructuredDomAction(message) {
    const isVisible = element => {
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return (
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        style.opacity !== '0' &&
        rect.width > 0 &&
        rect.height > 0
      );
    };
    const selector = String(message?.selector || '');
    const matches = Array.from(document.querySelectorAll(selector));
    if (message?.action === 'query') {
      const filtered = message.visibleOnly ? matches.filter(isVisible) : matches;
      const selected = filtered.slice(0, Math.max(1, Number(message.limit) || 25));
      return {
        ok: true,
        url: location.href,
        title: document.title,
        totalMatched: filtered.length,
        returnedCount: selected.length,
        truncated: filtered.length > selected.length,
        matches: selected.map((element, index) => {
          const rect = element.getBoundingClientRect();
          const attributes = {};
          for (const name of Array.isArray(message.attributes) ? message.attributes : []) {
            attributes[name] = element.getAttribute(name);
          }
          return {
            index,
            tagName: String(element.tagName || '').toLowerCase(),
            ...(message.includeText !== false ? { text: element.textContent || '' } : {}),
            ...(message.includeHtml === true ? { html: element.innerHTML || '' } : {}),
            ...(message.includeOuterHtml === true ? { outerHtml: element.outerHTML || '' } : {}),
            attributes,
            visible: isVisible(element),
            ...(message.includeCoordinates !== false
              ? {
                  x: rect.left + rect.width / 2,
                  y: rect.top + rect.height / 2,
                  center: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
                  bounds: {
                    left: rect.left,
                    top: rect.top,
                    right: rect.right,
                    bottom: rect.bottom,
                    width: rect.width,
                    height: rect.height,
                  },
                }
              : {}),
          };
        }),
      };
    }
    if (message?.action === 'type') {
      const editable = matches.filter(
        element =>
          element instanceof HTMLInputElement ||
          element instanceof HTMLTextAreaElement ||
          element.isContentEditable ||
          String(element.getAttribute('role') || '').toLowerCase() === 'textbox'
      );
      const candidates = message.visibleOnly === false ? editable : editable.filter(isVisible);
      const target = candidates[Math.max(0, Number(message.matchIndex) || 0)];
      if (!target) return { ok: false, error: 'No editable element found for selector' };
      target.scrollIntoView({ block: 'center', inline: 'center' });
      target.focus({ preventScroll: true });
      const text = String(message.text ?? '');
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
        const prototype =
          target instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
        const current = message.clearBeforeType ? '' : target.value;
        setter?.call(target, current + text);
      } else {
        target.textContent = (message.clearBeforeType ? '' : target.textContent || '') + text;
      }
      target.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text })
      );
      if (message.pressEnter) {
        for (const type of ['keydown', 'keypress', 'keyup']) {
          target.dispatchEvent(
            new KeyboardEvent(type, { key: 'Enter', code: 'Enter', bubbles: true })
          );
        }
        target.closest('form')?.requestSubmit();
      }
      return {
        ok: true,
        selector,
        matchIndex: Math.max(0, Number(message.matchIndex) || 0),
        totalMatched: editable.length,
        candidateCount: candidates.length,
        tagName: String(target.tagName || '').toLowerCase(),
        inputType:
          target instanceof HTMLInputElement ? String(target.type || '').toLowerCase() : '',
      };
    }
    return { ok: false, error: 'Unsupported DOM action' };
  }

  const onRuntimeMessage = (message, _sender, sendResponse) => {
    if (message?.type === 'pageInfo') {
      sendResponse({
        ok: true,
        title: document.title,
        url: window.location.href,
      });
      return true;
    }

    if (message?.type === 'ping') {
      sendResponse({ ok: true, ready: true });
      return true;
    }

    if (message?.type === 'aglit:startActionRecorder') {
      sendResponse(startActionRecorder(message));
      return true;
    }

    if (message?.type === 'aglit:stopActionRecorder') {
      sendResponse(stopActionRecorder());
      return true;
    }

    if (message?.type === 'aglit:browserActionIndicator') {
      sendResponse(updateActionIndicator(message?.command, message?.labelText));
      return true;
    }

    if (message?.type === 'aglit:structuredDomAction') {
      try {
        sendResponse(handleStructuredDomAction(message));
      } catch (error) {
        sendResponse({ ok: false, error: error?.message || String(error) });
      }
      return true;
    }

    return false;
  };

  chrome.runtime.onMessage.addListener(onRuntimeMessage);

  try {
    chrome.runtime.sendMessage({
      type: 'recorderReady',
      url: window.location.href,
      title: document.title,
    });
  } catch {
    // Ignore startup messaging errors.
  }

  globalThis.__aglitContentScriptRuntime = {
    dispose: () => {
      try {
        chrome.runtime.onMessage.removeListener(onRuntimeMessage);
      } catch {
        // Best effort cleanup.
      }
      try {
        detachRecorderListeners();
      } catch {
        // Best effort cleanup.
      }
      try {
        if (ACTION_INDICATOR.hideTimer) {
          clearTimeout(ACTION_INDICATOR.hideTimer);
          ACTION_INDICATOR.hideTimer = null;
        }
        if (ACTION_INDICATOR.root && ACTION_INDICATOR.root.parentElement) {
          ACTION_INDICATOR.root.parentElement.removeChild(ACTION_INDICATOR.root);
        }
        ACTION_INDICATOR.root = null;
        ACTION_INDICATOR.activeCount = 0;
      } catch {
        // Best effort cleanup.
      }
      try {
        const style = document.getElementById(ACTION_INDICATOR_STYLE_ID);
        if (style && style.parentElement) {
          style.parentElement.removeChild(style);
        }
      } catch {
        // Best effort cleanup.
      }
    },
  };
})();
