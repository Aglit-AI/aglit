import { randomUUID } from "node:crypto";
import type { DesktopService } from "../desktop-automation-service";
import type {
  AccessibilityTreeNode,
  DesktopWindow,
  SystemPromptReadiness,
} from "../../tool/first-party-providers/desktop/types";

export type SystemPromptScope = { employeeId: string; sessionId: string };
export type SystemPromptCredential = { username: string; password: string };
export type SystemPromptResult = {
  status: string;
  response_stage?: 'prepare'|'credential-lookup'|'window-focus'|'field-click'|'credential-input'|'post-input-recheck'|'submit'|'confirmation';
  credential_input_attempted?: boolean;
  submission_attempted?: boolean;
  input_submitted?: boolean | null;
  native_error_category?: 'target-not-ready'|'permission'|'native-unavailable'|'native-rejected';
  native_stage?: "inventory" | "observation" | "capture" | "recheck";
  challenge_id?: string;
  expires_at?: string;
  screenshotPath?: string;
  response?: "allow_once" | "deny";
  prompt?: {
    app_id: string;
    pid: number;
    window_id: number;
    text: string;
    buttons: string[];
    requires_authentication: boolean;
    credential_type: "system" | "keychain" | "none";
    allowed_responses: string[];
    readiness?: SystemPromptReadiness;
  };
};
type Snapshot = {
  window: DesktopWindow;
  localUsername?: string;
  fingerprint: string;
  prompt: NonNullable<SystemPromptResult["prompt"]>;
  field?: AccessibilityTreeNode;
  allow?: AccessibilityTreeNode;
  deny?: AccessibilityTreeNode;
};
type Challenge = {
  scope: string;
  snapshot: Snapshot;
  screenshotPath?: string;
  expires: number;
  cancelled: boolean;
  detach(): void;
};
const supportedApps = new Set([
  "com.apple.SecurityAgent",
  "com.apple.Passwords",
]);
const lifetimeMs = 45_000;
const center = (node: AccessibilityTreeNode) => {
  const f = node.frame;
  if (
    !f ||
    ![f.x, f.y, f.width, f.height].every(Number.isFinite) ||
    f.width <= 0 ||
    f.height <= 0
  )
    throw Error("Unsupported system prompt control");
  return { x: f.x + f.width / 2, y: f.y + f.height / 2 };
};

/** Orchestrates only DesktopService's existing observation, focus and native input methods. */
export class DesktopSystemPromptController {
  private challenges = new Map<string, Challenge>();
  private inspections = new Map<string, symbol>();
  private activeResponse?: Challenge;
  constructor(
    private readonly desktop: Pick<
      DesktopService,
      | "captureSystemPromptFrame"
      | "prepareSystemPromptInput"
      | "getWindows"
      | "getAccessibilityTree"
      | "focusWindow"
      | "clickInProcess"
      | "typeToProcess"
      | "sendKeyToProcess"
    >,
  ) {}
  private key(scope: SystemPromptScope) {
    return JSON.stringify([scope.employeeId, scope.sessionId]);
  }
  close(scope?: SystemPromptScope): void {
    if (
      this.activeResponse &&
      (!scope || this.activeResponse.scope === this.key(scope))
    ) {
      this.activeResponse.cancelled = true;
    }
    if (scope) this.inspections.delete(this.key(scope));
    else this.inspections.clear();
    for (const [id, entry] of this.challenges) {
      if (!scope || entry.scope === this.key(scope)) {
        this.challenges.delete(id);
        entry.detach();
      }
    }
  }

  private async observe(window: DesktopWindow): Promise<Snapshot | 'unlocked' | null> {
    const pid = window.ownerProcessId,
      id = Number(window.id);
    if (
      !supportedApps.has(window.appId) ||
      !pid ||
      !Number.isSafeInteger(id) ||
      id <= 0
    )
      return null;
    const inspect = (maxDepth: number) =>
      this.desktop.getAccessibilityTree({
        appId: window.appId,
        processName: window.ownerName,
        processId: pid,
        windowId: id,
        windowBounds: window.bounds,
        maxDepth,
        includeAttributes: true,
        systemPrompt: true,
      });
    // Do not traverse an unlocked password vault or inspect its saved entries.
    let result = await inspect(window.appId === "com.apple.Passwords" ? 3 : 7);
    if (window.appId === "com.apple.Passwords" && result?.success &&
        result.windowId === id && result.systemPromptWindowState === 'unlocked') return 'unlocked';
    if (
      window.appId === "com.apple.Passwords" &&
      result?.success &&
      result.tree
    ) {
      const shallow = [result.tree],
        names: string[] = [];
      let secure = false;
      while (shallow.length) {
        const node = shallow.shift()!;
        if (node.title) names.push(node.title);
        if (node.subrole === "AXSecureTextField") secure = true;
        shallow.push(...(node.children ?? []));
      }
      if (!/Passwords Is Locked/i.test(names.join(" "))) return null;
      if (!secure) result = await inspect(7);
    }
    if (!result?.success || result.windowId !== id || !result.tree)
      throw Error("System prompt observation unavailable");
    const nodes: AccessibilityTreeNode[] = [],
      queue = [result.tree];
    while (queue.length) {
      const node = queue.shift()!;
      nodes.push(node);
      if (nodes.length > 160) throw Error("System prompt tree is too large");
      queue.push(...(node.children ?? []));
    }
    // Existing AX tree inspection reads names/roles/frames, never editable AXValue.
    const labels = nodes.flatMap((node) => (node.title ? [node.title] : []));
    const text = [...new Set(labels)].join("\n");
    if (text.length > 4096) return null;
    const fields = nodes.filter((node) => node.subrole === "AXSecureTextField");
    const buttons = nodes.filter((node) => node.role === "AXButton");
    const find = (names: string[]) => {
      const matches = buttons.filter(
        (node) => names.includes(node.title ?? "") && node.enabled !== false,
      );
      return matches.length === 1 ? matches[0] : undefined;
    };
    const keychain =
      window.appId === "com.apple.SecurityAgent" &&
      /keychain/i.test(text) &&
      buttons.some((node) => node.title === "Always Allow") &&
      !!find(["Allow"]) &&
      !!find(["Deny"]);
    const requestedUser =
      /Enter the password for the user [“"]([^”"]+)[”"]/i.exec(text)?.[1];
    const passwords =
      window.appId === "com.apple.Passwords" &&
      fields.length === 1 &&
      /Passwords Is Locked/i.test(text) &&
      !!result.localAccount &&
      (result.systemPromptWindowState === "locked" ||
        (!!requestedUser &&
          [result.localAccount.username, result.localAccount.fullName].includes(requestedUser)));
    if (!keychain && !passwords) return null;
    if (
      fields.length > 1 ||
      nodes.some(
        (node) =>
          ["AXCheckBox", "AXRadioButton", "AXPopUpButton"].includes(
            node.role ?? "",
          ) ||
          node.role === "AXTextArea" ||
          node.role === "AXComboBox" ||
          (node.role === "AXTextField" && node.subrole !== "AXSecureTextField"),
      )
    )
      return null;
    const allow = keychain ? find(["Allow"]) : find(["Unlock", "OK"]);
    const deny = keychain ? find(["Deny"]) : find(["Cancel"]);
    const credentialType = !fields.length
      ? "none"
      : passwords || /[“"']login[”"'] keychain password/i.test(text)
        ? "system"
        : "keychain";
    const prompt: NonNullable<SystemPromptResult["prompt"]> = {
      app_id: window.appId,
      pid,
      window_id: id,
      text,
      buttons: buttons.map((node) => node.title ?? ""),
      requires_authentication: fields.length === 1,
      credential_type: credentialType,
      allowed_responses: ["allow_once", ...(deny ? ["deny"] : [])],
      ...(result.systemPromptReadiness ? {readiness: result.systemPromptReadiness} : {}),
    };
    const fingerprint = JSON.stringify({
      pid,
      id,
      appId: window.appId,
      bounds: window.bounds,
      tree: nodes.map((node) => ({
        role: node.role,
        subrole: node.subrole,
        title: node.title,
        identifier: node.identifier,
        enabled: node.enabled,
        frame: node.frame,
      })),
    });
    return {
      window,
      localUsername: result.localAccount?.username,
      fingerprint,
      prompt,
      field: fields[0],
      allow,
      deny,
    };
  }

  private async current(original: Snapshot): Promise<Snapshot | 'unlocked' | null> {
    const matches = (
      await this.desktop.getWindows(original.window.appId)
    ).filter(
      (window) =>
        Number(window.id) === original.prompt.window_id &&
        window.ownerProcessId === original.prompt.pid &&
        window.appId === original.window.appId,
    );
    return matches.length === 1 ? this.observe(matches[0]) : null;
  }

  async inspect(
    scope: SystemPromptScope,
    authorize: () => Promise<void>,
    signal?: AbortSignal,
    targetAppId?: string,
  ): Promise<SystemPromptResult> {
    await authorize();
    signal?.throwIfAborted();
    this.close(scope);
    if (this.challenges.size + this.inspections.size >= 32)
      return { status: "native_busy" };
    const inspection = Symbol(),
      scopeKey = this.key(scope);
    this.inspections.set(scopeKey, inspection);
    let stage: NonNullable<SystemPromptResult["native_stage"]> = "inventory";
    try {
      const windows = (await this.desktop.getWindows(targetAppId)).filter((window) =>
        supportedApps.has(window.appId) && (!targetAppId || window.appId === targetAppId),
      );
      if (windows.length > 8) return { status: "ambiguous_prompt" };
      stage = "observation";
      const matches: Snapshot[] = [];
      for (const window of windows) {
        signal?.throwIfAborted();
        const snapshot = await this.observe(window);
        if (snapshot && snapshot !== 'unlocked') matches.push(snapshot);
      }
      if (!matches.length)
        return {
          status: windows.some(
            (window) => window.appId === "com.apple.SecurityAgent",
          )
            ? "unsupported_prompt"
            : "no_prompt",
        };
      if (matches.length !== 1) return { status: "ambiguous_prompt" };
      await authorize();
      signal?.throwIfAborted();
      if (this.inspections.get(scopeKey) !== inspection)
        return { status: "execution_cancelled" };
      // Capture only the inspected window; never substitute a full desktop or
      // a different prompt. Recheck its identity after the native capture.
      stage = "capture";
      let screenshotPath: string | undefined;
      try {
        if (matches[0].prompt.app_id !== "com.apple.Passwords") {
          screenshotPath = await this.desktop.captureSystemPromptFrame(scope, matches[0].prompt) ?? undefined;
        }
      } catch { /* Inspection remains usable when window capture is unavailable. */ }
      await authorize();
      signal?.throwIfAborted();
      stage = "recheck";
      const current = await this.current(matches[0]);
      if (!current || current === 'unlocked' || current.fingerprint !== matches[0].fingerprint ||
          this.inspections.get(scopeKey) !== inspection) return { status: "stale_challenge" };
      const id = randomUUID(),
        expires = Date.now() + lifetimeMs,
        abort = () => this.close(scope);
      const timer = setTimeout(() => {
        this.challenges.delete(id);
        detach();
      }, lifetimeMs);
      const detach = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        if (this.inspections.get(scopeKey) === inspection)
          this.inspections.delete(scopeKey);
      };
      timer.unref();
      signal?.addEventListener("abort", abort, { once: true });
      this.challenges.set(id, {
        scope: this.key(scope),
        snapshot: matches[0],
        ...(screenshotPath ? { screenshotPath } : {}),
        expires,
        cancelled: false,
        detach,
      });
      return {
        status: "pending",
        challenge_id: id,
        expires_at: new Date(expires).toISOString(),
        prompt: matches[0].prompt,
        ...(screenshotPath ? { screenshotPath } : {}),
      };
    } catch {
      return {
        status: signal?.aborted ? "execution_cancelled" : "native_unavailable",
        native_stage: stage,
      };
    } finally {
      if (this.inspections.get(scopeKey) === inspection)
        this.inspections.delete(scopeKey);
    }
  }

  /** Owner-only readiness probe: one existing secure-field focus click, no credential or key input. */
  async focusCredentialField(scope: SystemPromptScope, id: string, authorize: () => Promise<void>): Promise<SystemPromptResult> {
    await authorize();
    if (this.activeResponse) return {status:'native_busy'};
    const entry=this.challenges.get(id);
    if(!entry||entry.scope!==this.key(scope)||entry.expires<=Date.now())return {status:'stale_challenge'};
    const original=entry.snapshot;
    if(original.prompt.app_id!=='com.apple.Passwords'||original.prompt.credential_type!=='system'||!original.field)
      return {status:'unsupported_prompt'};
    this.challenges.delete(id);entry.detach();this.activeResponse=entry;
    let stage:NonNullable<SystemPromptResult['response_stage']>='prepare';
    const result=(status:string,prompt?:SystemPromptResult['prompt']):SystemPromptResult=>({status,response_stage:stage,
      credential_input_attempted:false,submission_attempted:false,input_submitted:false,...(prompt?{prompt}:{})});
    const current=async()=>{
      await authorize();
      if(entry.cancelled||Date.now()>=entry.expires)throw Error('Original challenge expired');
      const observed=await this.current(original);
      if(!observed||observed==='unlocked'||observed.fingerprint!==original.fingerprint)throw Error('Original challenge changed');
      return observed;
    };
    try{
      await this.desktop.prepareSystemPromptInput();
      let observed=await current();
      stage='window-focus';
      const focus=observed.prompt.readiness;
      if(focus?.frontmostProcessMatches!==true||focus.focusedWindowMatches!==true){
        if(!await this.desktop.focusWindow(original.window.appId,original.prompt.window_id,original.window.ownerName,original.prompt.pid))
          return result('native_unavailable');
        observed=await current();
      }
      if(observed.prompt.readiness?.frontmostProcessMatches!==true||observed.prompt.readiness.focusedWindowMatches!==true)
        return result('field_focus_unconfirmed',observed.prompt);
      stage='field-click';
      const point=center(original.field);
      await authorize();
      const clicked=await this.desktop.clickInProcess(original.prompt.pid,point.x,point.y,'left',{windowNumber:original.prompt.window_id});
      if(!clicked.success)return result('field_focus_unconfirmed');
      stage='confirmation';
      for(let attempt=0;attempt<3;attempt++){
        observed=await current();
        const ready=observed.prompt.readiness;
        if(ready?.frontmostProcessMatches===true&&ready.focusedWindowMatches===true&&ready.secureFieldSystemFocused===true&&ready.secureFieldWindowMatches===true)
          return result('field_focus_ready',observed.prompt);
        if(attempt<2)await new Promise(resolve=>setTimeout(resolve,75));
      }
      return result('field_focus_unconfirmed',observed.prompt);
    }catch{return result('field_focus_unconfirmed');}
    finally{this.activeResponse=undefined;}
  }

  async respond(
    scope: SystemPromptScope,
    id: string,
    response: "allow_once" | "deny",
    authorize: () => Promise<void>,
    credential: () => Promise<SystemPromptCredential | null>,
    signal?: AbortSignal,
  ): Promise<SystemPromptResult> {
    await authorize();
    signal?.throwIfAborted();
    if (this.activeResponse) return { status: "native_busy" };
    const entry = this.challenges.get(id);
    if (
      !entry ||
      entry.scope !== this.key(scope) ||
      entry.expires <= Date.now()
    )
      return { status: "stale_challenge" };
    this.challenges.delete(id);
    entry.detach();
    const original = entry.snapshot;
    if (!original.prompt.allowed_responses.includes(response))
      return { status: "unsupported_response" };
    this.activeResponse = entry;
    const passwordUnlock = original.prompt.app_id === "com.apple.Passwords" && response === "allow_once";
    let secret: SystemPromptCredential | null = null,
      inputStarted = false,
      submitted = false;
    let responseStage: NonNullable<SystemPromptResult['response_stage']> = 'prepare';
    let credentialInputAttempted = false, submissionAttempted = false, submissionConfirmed = false;
    const outcome = (status: string, error?: unknown): SystemPromptResult => {
      const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
      const category: SystemPromptResult['native_error_category'] = !message ? undefined :
        /exact focused secure field|Secure system prompt|target.*changed|window.*changed/i.test(message) ? 'target-not-ready' :
        /permission|accessibility|not authorized/i.test(message) ? 'permission' :
        /helper|not writable|unavailable|timed out/i.test(message) ? 'native-unavailable' : 'native-rejected';
      return {status,response_stage:responseStage,credential_input_attempted:credentialInputAttempted,
        submission_attempted:submissionAttempted,input_submitted:submissionConfirmed ? true : submissionAttempted ? null : false,
        ...(category ? {native_error_category:category} : {})};
    };
    const live = async () => {
      await authorize();
      signal?.throwIfAborted();
      if (entry.cancelled || Date.now() >= entry.expires)
        throw Error("System prompt challenge expired or cancelled");
    };
    try {
      await live();
      await this.desktop.prepareSystemPromptInput();
      const before = await this.current(original);
      if (!before || before === 'unlocked' || before.fingerprint !== original.fingerprint)
        return outcome("stale_challenge");
      const promptText = original.prompt.text ?? "";
      const wantsTo = promptText.match(/\bwants to\b/gi)?.length ?? 0;
      // Only a signing tool using a key is answered automatically, and only when that
      // is the dialog's one request. The requester's name is part of this text and is
      // chosen by whoever runs it, so the whole sentence is matched, not a phrase. A
      // second "wants to" (a renamed requester), "confidential information" or
      // "export" means an item's secret would be released: a person decides.
      const keyUse = original.prompt.app_id === "com.apple.SecurityAgent" && wantsTo === 1 &&
        !/confidential information|\bexport\b/i.test(promptText) &&
        promptText.split("\n").some(line =>
          /^[“"]?(?:codesign|productbuild|productsign|pkgbuild)[”"]? wants to (?:sign using|access) key [“"][^“”"\n]{1,256}[”"] in your keychain\.?$/i
            .test(line.trim()));
      // The only prompt without a request sentence that is answered is the Passwords
      // app's own lock screen.
      const passwordsUnlock = original.prompt.app_id === "com.apple.Passwords" && wantsTo === 0;
      if (response === "allow_once" && !keyUse && !passwordsUnlock) return outcome("authentication_required");
      if (response === "allow_once" && original.field) {
        if (original.prompt.credential_type !== "system") return outcome("authentication_required");
        if (!passwordUnlock) {
          await live();
          responseStage = 'credential-lookup';
          secret = await credential();
          if (!secret?.password || secret.username !== original.localUsername)
            return outcome("credential_not_configured");
        }
      }
      await live();
      const rechecked = passwordUnlock ? before : await this.current(original);
      if (!rechecked || rechecked === 'unlocked' || rechecked.fingerprint !== original.fingerprint)
        return outcome("stale_challenge");
      const w = original.window,
        pid = original.prompt.pid,
        windowNumber = original.prompt.window_id;
      await live();
      // SecurityAgent is an OS background service. Its native scoped AX click
      // acknowledges the original control without normal-app activation.
      // Credential HID still requires the exact system-focused secure field.
      responseStage = 'window-focus';
      if (
        w.appId !== "com.apple.SecurityAgent" &&
        (before.prompt.readiness?.frontmostProcessMatches !== true ||
          before.prompt.readiness.focusedWindowMatches !== true) &&
        !(await this.desktop.focusWindow(
          w.appId,
          windowNumber,
          w.ownerName,
          pid,
        ))
      )
        return outcome("native_unavailable");
      const focused = await this.current(original);
      if (!focused || focused === 'unlocked' || focused.fingerprint !== original.fingerprint)
        return outcome("stale_challenge");
      if (response === "allow_once" && original.field) {
        const focus = focused.prompt.readiness;
        if (!passwordUnlock || focus?.secureFieldSystemFocused !== true || focus.secureFieldWindowMatches !== true) {
          const point = center(original.field);
          await live();
          responseStage = 'field-click';
          inputStarted = true;
          const clicked = await this.desktop.clickInProcess(pid, point.x, point.y, "left", { windowNumber });
          if (!clicked.success) return outcome("response_unconfirmed", clicked.error);
        }
        if (passwordUnlock) {
          await live();
          responseStage = 'credential-lookup';
          const ready = await this.current(original);
          if (!ready || ready === 'unlocked' || ready.fingerprint !== original.fingerprint ||
              ready.prompt.readiness?.frontmostProcessMatches !== true ||
              ready.prompt.readiness.focusedWindowMatches !== true ||
              ready.prompt.readiness.secureFieldSystemFocused !== true ||
              ready.prompt.readiness.secureFieldWindowMatches !== true)
            return outcome("stale_challenge");
          secret = await credential();
        }
        if (!secret?.password || secret.username !== original.localUsername)
          return outcome("credential_not_configured");
        await live();
        inputStarted = true;
        // Use the native guard for both entry and Return on the same secure field.
        submitted = passwordUnlock || !original.allow;
        responseStage = 'credential-input';
        credentialInputAttempted = true;
        submissionAttempted = submitted;
        const typed = await this.desktop.typeToProcess(pid, secret.password, {
          windowNumber,
          sensitive: true,
          pressEnter: submitted,
        });
        secret = null;
        if (!typed.success) return outcome("response_unconfirmed", typed.error);
        submissionConfirmed = submitted;
      }
      if (!submitted) {
        await live();
        responseStage = 'post-input-recheck';
        const ready = await this.current(original);
        if (!ready || ready === 'unlocked' || ready.fingerprint !== original.fingerprint)
          return outcome("response_unconfirmed");
        const button = response === "deny" ? original.deny : original.allow;
        await live();
        inputStarted = true;
        responseStage = 'submit';
        submissionAttempted = true;
        if (button) {
          const point = center(button);
          if (
            !(
              await this.desktop.clickInProcess(pid, point.x, point.y, "left", {
                windowNumber,
              })
            ).success
          )
            return outcome("response_unconfirmed");
        } else if (
          !(await this.desktop.sendKeyToProcess(pid, 36, { windowNumber }))
            .success
        ) {
          return outcome("response_unconfirmed");
        }
      }
      submissionConfirmed = true;
      responseStage = 'confirmation';
      for (let attempt = 0; attempt < 4; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        let after: Awaited<ReturnType<DesktopSystemPromptController["current"]>>;
        try {
          after = await this.current(original);
        } catch (error) {
          if (!passwordUnlock) throw error;
          // The lock window's accessibility tree can be unavailable briefly as it closes.
          after = null;
        }
        if (after === 'unlocked' || (!after && !passwordUnlock)) return {
          ...outcome("responded"), response,
          ...(entry.screenshotPath ? { screenshotPath: entry.screenshotPath } : {}),
        };
        if (after && after.fingerprint !== original.fingerprint)
          return outcome("authentication_failed");
        if (!after && passwordUnlock) {
          // Passwords can replace its lock window during authentication. Accept
          // only a fresh native vault observation from the same Apple process.
          const windows = (await this.desktop.getWindows(original.window.appId))
            .filter(window => window.appId === original.window.appId &&
              window.ownerProcessId === original.prompt.pid);
          if (windows.length <= 4) {
            for (const window of windows) {
              const state = await this.observe(window).catch(() => null);
              if (state === 'unlocked') return { ...outcome("responded"), response };
            }
          }
        }
      }
      return outcome("response_unconfirmed");
    } catch (error) {
      return outcome(inputStarted ? "response_unconfirmed" : signal?.aborted || entry.cancelled
        ? "execution_cancelled" : "native_unavailable", error);
    } finally {
      secret = null;
      this.activeResponse = undefined;
    }
  }
}
