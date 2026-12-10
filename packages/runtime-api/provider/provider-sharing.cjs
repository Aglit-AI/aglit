/**
 * How another computer uses a shared model account, declared per provider.
 *
 *   harness-credential  The account host issues a short-lived access credential over the
 *                       private device channel. The requesting computer runs the code
 *                       harness with it and calls the provider itself.
 *   full-proxy          The requesting computer's harness sends its provider traffic to
 *                       the account host over the private device channel. The host
 *                       attaches its own login and calls the provider. No credential
 *                       leaves the host.
 *
 * This table is the only place that decides the mode. Catalogs publish it as the
 * existing `transport` value (see SHARING_TRANSPORT), so older computers read it unchanged.
 * Admission, ownership, grants and credential custody stay with the native caller.
 */
const HARNESS_CREDENTIAL = 'harness-credential';
const FULL_PROXY = 'full-proxy';

/** Catalog `transport` for each mode. The wire values predate this table and do not change. */
const SHARING_TRANSPORT = Object.freeze({
  [HARNESS_CREDENTIAL]: 'provider-credential',
  [FULL_PROXY]: 'private-endpoint',
});

/**
 * mode       how a signed-in account of this provider is shared.
 * keyMode    how an account that holds a portable API key or token for this provider is
 *            shared instead (the key is issued; the requesting computer calls the provider).
 * protocol   what a full-proxy request carries: `responses` (OpenAI Responses) or
 *            `anthropic-messages` (Anthropic Messages, wrapped in the Responses envelope).
 * harness    the code harness that runs the turn on the requesting computer.
 * pool       whether the account may join a team account pool.
 * broker     whether the account serves the local Responses broker.
 */
const PROVIDER_SHARING = Object.freeze({
  // Codex OAuth and API-key accounts: a short-lived access token or the key is issued.
  codex: Object.freeze({ mode: HARNESS_CREDENTIAL, harness: 'codex', pool: true, broker: true }),
  // Grok CLI and API-key accounts: the current CLI credential or the key is issued.
  grok: Object.freeze({ mode: HARNESS_CREDENTIAL, harness: 'codex', pool: true, broker: true }),
  // Copilot: the short-lived inference token is issued; the GitHub login stays on the host.
  copilot: Object.freeze({ mode: HARNESS_CREDENTIAL, harness: 'codex', pool: true, broker: true }),
  // Gemini through Antigravity: the signed-in helper stays on the host and serves Responses.
  // A Gemini API-key account issues its key.
  gemini: Object.freeze({ mode: FULL_PROXY, keyMode: HARNESS_CREDENTIAL, protocol: 'responses', harness: 'gemini', pool: true, broker: true }),
  // Claude Code login: the login cannot be issued. Claude Code on the requesting computer
  // sends Anthropic Messages requests through the host, directly or through an account pool.
  // A Claude API-key account issues its key.
  claude: Object.freeze({ mode: FULL_PROXY, keyMode: HARNESS_CREDENTIAL, protocol: 'anthropic-messages', harness: 'claude-code', pool: true, broker: false }),
  // Saved custom endpoints: the URL and headers stay on the host, which serves Responses.
  // One bearer key on a first-party API origin is issued as a key instead.
  custom: Object.freeze({ mode: FULL_PROXY, keyMode: HARNESS_CREDENTIAL, protocol: 'responses', harness: 'codex', pool: true, broker: true }),
});

/** Providers without a row (other signed-in accounts served through the Codex harness). */
const DEFAULT_SHARING = Object.freeze({ mode: HARNESS_CREDENTIAL, harness: 'codex', pool: true, broker: true });

/** Account pools forward Responses to their member accounts, whatever the member's own row
 * says. Pool membership and pool publication are decided by the pool code. */
const POOL_SHARING = Object.freeze({ mode: FULL_PROXY, protocol: 'responses', harness: 'codex', pool: true, broker: true });

/** The connection id of a computer's own Claude Code login. */
const CLAUDE_LOGIN_CONNECTION_ID = 'local:claude';
/** What a pool member accepts. A pool sends each request only to members of its protocol. */
const poolMemberProtocol = connectionId => connectionId === CLAUDE_LOGIN_CONNECTION_ID ? 'anthropic-messages' : 'responses';
/** The protocol of one pool request: the Anthropic envelope names itself in `metadata`. */
const requestProtocol = request => request?.metadata?.aglit_protocol === 'anthropic-messages' ? 'anthropic-messages' : 'responses';

const isPoolConnection = id => id === 'local:aglit-account-pool' || id.startsWith('local:team-pool:');

/** The table row for one account: by connection kind first, then by its models' provider. */
function providerSharing(account) {
  const id = typeof account?.id === 'string' ? account.id : '';
  if (isPoolConnection(id)) return POOL_SHARING;
  if (id.startsWith('local:custom:')) return PROVIDER_SHARING.custom;
  const provider = account?.models?.[0]?.provider;
  return typeof provider === 'string' && Object.prototype.hasOwnProperty.call(PROVIDER_SHARING, provider)
    ? PROVIDER_SHARING[provider] : DEFAULT_SHARING;
}

/**
 * The handling of one local account.
 *
 * `issuesCredential` says whether the account holds something it can issue (an access
 * token or a key). A row that names `keyMode` uses it for such an account. An account
 * that can issue nothing is always proxied, whatever its row says: nothing else is possible.
 * `shareable: false` marks an account whose host cannot serve other computers yet.
 */
function sharedAccountHandling(account) {
  const row = providerSharing(account);
  const issues = account?.issuesCredential === true;
  const mode = issues ? row.keyMode ?? row.mode : FULL_PROXY;
  // A key account runs like any other credential account: Codex harness, pools and the broker.
  const keyAccount = issues && row.keyMode !== undefined && row.mode === FULL_PROXY;
  const managedPool = account?.id === 'local:aglit-account-pool';
  const pool = !managedPool && (keyAccount || row.pool);
  const broker = keyAccount ? true : row.broker;
  const publish = !managedPool && account?.shareable !== false;
  return {
    mode,
    transport: SHARING_TRANSPORT[mode],
    protocol: mode === FULL_PROXY ? row.protocol ?? 'responses' : undefined,
    harness: keyAccount ? 'codex' : row.harness,
    pool, broker, publish,
  };
}

module.exports = { HARNESS_CREDENTIAL, FULL_PROXY, SHARING_TRANSPORT, PROVIDER_SHARING, CLAUDE_LOGIN_CONNECTION_ID, providerSharing, sharedAccountHandling, poolMemberProtocol, requestProtocol };
