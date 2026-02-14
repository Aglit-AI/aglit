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
    name: typeof element.getAttribute === 'function' ? element.getAttribute('name') || null : null,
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

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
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

  return false;
});

try {
  chrome.runtime.sendMessage({
    type: 'recorderReady',
    url: window.location.href,
    title: document.title,
  });
} catch {
  // Ignore startup messaging errors.
}
