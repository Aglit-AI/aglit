/** Read loaded Gmail evidence; a route change alone never establishes mailbox history. */
export function gmailSearchEvidenceScript(query: string, accountIndex: number): string {
  return `(() => {
    const query = ${JSON.stringify(query)};
    const accountIndex = ${JSON.stringify(accountIndex)};
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
    const main = document.querySelector('[role="main"]');
    const rows = Array.from(main?.querySelectorAll('tr.zA') || []);
    let routeQuery = null;
    try {
      if (location.hash.startsWith('#search/')) routeQuery = decodeURIComponent(location.hash.slice(8).replaceAll('+', ' '));
    } catch {}
    const routeMatches = location.hostname === 'mail.google.com' &&
      location.pathname.startsWith('/mail/u/' + accountIndex + '/') && routeQuery === query;
    // Gmail deep links can load search results while leaving its editable search box empty.
    // A different nonempty query still invalidates the evidence.
    const inputQuery = document.querySelector('input[name="q"]')?.value;
    const inputMatches = typeof inputQuery === 'string' &&
      (inputQuery.trim() === query.trim() || inputQuery.trim() === '');
    const loading = Boolean(main?.querySelector('[aria-busy="true"], [role="progressbar"]'));
    const noMatches = /no conversations found|no messages matched/i.test(main?.innerText || '');
    const messages = rows.slice(0, 10).map(row => ({
      sender: normalize(row.querySelector('.yW span, span[email]')?.textContent),
      email: row.querySelector('span[email]')?.getAttribute('email') || '',
      subject: normalize(row.querySelector('.bog, .y6 span[id]')?.textContent),
      snippet: normalize(row.querySelector('.y2')?.textContent).slice(0, 1200),
      date: normalize(row.querySelector('.xW span')?.getAttribute('title') || row.querySelector('.xW')?.textContent),
      threadId: row.getAttribute('data-legacy-thread-id') || row.querySelector('[data-legacy-thread-id]')?.getAttribute('data-legacy-thread-id') || ''
    }));
    const older = main?.querySelector('[aria-label="Older"]');
    const hasMore = rows.length > 10 || Boolean(older && older.getAttribute('aria-disabled') !== 'true' && !older.disabled);
    const verified = Boolean(routeMatches && inputMatches && !loading && (messages.length || noMatches));
    return { verified, empty: verified && messages.length === 0 && noMatches, hasMore, query, messages: verified ? messages : [] };
  })()`;
}

/** Require two consistent loaded reads before accepting a deep-linked search. */
export function isStableGmailSearchEvidence(previous: any, current: any): boolean {
  return Boolean(previous?.verified && current?.verified &&
    Array.isArray(previous.messages) && Array.isArray(current.messages) &&
    previous.query === current.query && previous.empty === current.empty &&
    previous.hasMore === current.hasMore &&
    JSON.stringify(previous.messages) === JSON.stringify(current.messages));
}

export function gmailOpenUniqueThreadScript(subject: string): string {
  return `(() => {
    const rows = Array.from(document.querySelector('[role="main"]')?.querySelectorAll('tr.zA') || []);
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
    if (rows.length !== 1 || normalize(rows[0].querySelector('.bog, .y6 span[id]')?.textContent) !== ${JSON.stringify(subject)}) return { clicked: false };
    aglitNativeClick(rows[0]);
    return { clicked: true };
  })()`;
}

export function gmailThreadEvidenceScript(
  subject: string,
  threadId: string,
  query: string,
  accountIndex: number
): string {
  return `(() => {
    const main = document.querySelector('[role="main"]');
    const nodes = Array.from(main?.querySelectorAll('.adn.ads') || []);
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
    const messages = nodes.slice(0, 10).map(node => {
      const body = String(node.querySelector('.a3s')?.innerText || '').trim();
      return {
        messageId: node.getAttribute('data-legacy-message-id') || node.querySelector('[data-legacy-message-id]')?.getAttribute('data-legacy-message-id') || '',
        sender: node.querySelector('.gD')?.getAttribute('email') || normalize(node.querySelector('.gD')?.textContent),
        recipient: node.querySelector('.g2')?.getAttribute('email') || normalize(node.querySelector('.g2')?.textContent),
        date: node.querySelector('.g3')?.getAttribute('title') || normalize(node.querySelector('.g3')?.textContent),
        body: body.slice(0, 4000), bodyTruncated: body.length > 4000, bodyLoaded: Boolean(body)
      };
    });
    const observedThreadId = main?.querySelector('[data-legacy-thread-id]')?.getAttribute('data-legacy-thread-id') || '';
    const observedSubject = normalize(main?.querySelector('h2.hP')?.textContent);
    const verified = location.hostname === 'mail.google.com' &&
      location.pathname.startsWith('/mail/u/' + ${JSON.stringify(accountIndex)} + '/') &&
      location.hash !== '#search/' + encodeURIComponent(${JSON.stringify(query)}) &&
      observedSubject === ${JSON.stringify(subject)} &&
      (!${JSON.stringify(threadId)} || observedThreadId === ${JSON.stringify(threadId)}) &&
      messages.some(message => message.bodyLoaded);
    return { verified, hasMore: nodes.length > 10 || messages.some(message => !message.bodyLoaded || message.bodyTruncated),
      threadId: observedThreadId, subject: observedSubject, messages: verified ? messages : [] };
  })()`;
}
