import type { P1ChatInput } from '@aglit-ai/types';
import type { AglitTaskTemplate } from '../template-types';

const MILLY_AGENT_ID = 'aglit-milly-agent';

type ChatSendMessageInput = Extract<P1ChatInput, { action: 'send_message'; message: string }>;
type TaskChatSendMessageArguments = Omit<ChatSendMessageInput, 'agent_id'>;

interface DemoTaskInput {
  id: string;
  name: string;
  description: string;
  message: string;
  categories: string[];
  timeoutMs: number;
}

const createDemoTask = (input: DemoTaskInput): AglitTaskTemplate => {
  const argumentsValue = {
    action: 'send_message',
    message: input.message.trim(),
    create_session_id: '{{workflow.runId}}',
    await_final_message: false,
    enable_agent_mode: true,
  } satisfies TaskChatSendMessageArguments;

  return {
    id: input.id,
    runMode: 'on_demand',
    task: {
      name: input.name,
      description: input.description,
      status: 'active',
      categories: [...input.categories, 'demo-team', 'on-demand'],
      trigger: [],
      sequence: {
        tool: {
          id: `task-node-${input.id}`,
          type: 'call-tool',
          label: 'Create chat',
          description: 'Launch an on-demand Demo Team task through Milly.',
          config: {
            toolId: 'p1_chat',
            agentId: MILLY_AGENT_ID,
            timeoutMs: input.timeoutMs,
            arguments: argumentsValue,
            metadata: {
              taskExecution: { autoApproveTools: true },
            },
          },
        },
      },
    },
  };
};

const ACCOUNTING_RULES = `Handle this as a general Demo Team accounting workflow. Milly owns the outcome and may delegate bounded work to Brian or Iris.

Rules:
1. Identify the source files, links, statements, exports, or portal inputs needed. Ask only for genuinely missing material.
2. Use reliable typed tools and preserve user-visible proof.
3. Never invent amounts, payment status, vendor details, tax status, matches, approvals, or accounting conclusions.
4. Return a review-ready summary with evidence, exceptions, unresolved questions, and recommended next actions.
5. Keep credentials, cookies, tokens, and raw financial secrets out of the final response.`;

const PORTAL_RULES = `QA the five state sales-tax verification portals below using all supplied samples. Milly owns the main task: delegate independent portal subtasks to Brian and Iris, perform remaining checks locally, then review and consolidate actual teammate results. Preserve the original manager task and existing employee subtasks; do not replace them with new duplicates.

Use an owned background browser tab per portal and retain screenshot proof. Never fabricate validity: record the exact visible result and classify it as valid, invalid, blocked, or inconclusive. Normalize only as specified. After native form input, allow passive CAPTCHA or Turnstile verification to complete and inspect the visible state. If an interactive challenge remains, preserve the live proof surface and request human action. Never bypass a challenge or infer a result from a blocked submit.

- Arizona: https://www.aztaxes.gov/Home/LicenseVerification. Enter LicenseNumber with native typing, wait for passive Turnstile verification, then submit if enabled. Request human action only if an interactive challenge remains. Samples: 21502941, 07658320, AZ 21094444, 21414809.
- California: https://onlineservices.cdtfa.ca.gov/_/. Choose Verify a Permit, License or Account; select Sellers Permit; enter nine digits without letters or dashes. Samples: 239-311776 -> 239311776; 027-809023 -> 027809023; invalid-format SR-YAA-040-644747.
- Colorado: https://www.colorado.gov/revenueonline/_/. Choose Verify a License or Exemption Certificate; select Yes for a single license. The current portal accepts only an 8-digit CAN or 12-digit Location ID with no hyphens or spaces. Enter only samples that normalize unambiguously to one of those lengths; otherwise preserve the raw input and classify it as invalid format. Press Enter to search. Samples: 01816728-0001, 95984232-003-SLS, 950401060001, 25-328620005.
- Arkansas: https://atap.arkansas.gov/_/. Choose Validate Sales Tax Permit/Certificate/Farm ID Card. Use Sales & Use Permit for eight-digit IDs or Streamline Sales Tax ID for S########. Samples: 55734648-SLS -> 55734648; 54869317-SLS -> 54869317; S00063180.
- Kansas: https://www.kdor.ks.gov/Apps/Misc/Miscellaneous/CertDefaultCheckRegNum. Enter sTaxAcctNum with native typing, wait for passive Turnstile verification, then search if enabled. Request human action only if an interactive challenge remains. Treat this first page only as an authorization gateway: it currently opens a second exemption-certificate page rather than returning a validity result. The second page requires a separate exemption certificate number and an affirmation that the operator is a Kansas retailer authorized to access the data. Never check that affirmation without explicit user confirmation, and classify the lookup as inconclusive if no certificate number is supplied. Registration samples: 004-451506494F-01, 004-472292409F-01, 004-411634357F-01; invalid-format S00063180.

Start with one representative sample per state, then continue through every remaining supplied sample. A blocked portal must not stop other employees or independent checks. Recheck current visible challenge state rather than relying on an old screenshot; passive challenge completion is not a blocker. Request human action only for an interactive CAPTCHA that does not complete passively; continue after it is completed. Do not expand the task into second-stage exemption-certificate validation or ask for unrelated certificate numbers; report that boundary and continue other samples. Return a table covering every sample with state, raw input, normalized input, portal status, exact result text, classification, proof, and responsible employee. Report exact teammate dispatch failures without claiming delegation succeeded.`;

export const DEMO_TEAM_ACCOUNTING_TASKS: AglitTaskTemplate[] = [
  createDemoTask({
    id: 'demo-team-review-vendor-invoices',
    name: 'Review Vendor Invoices',
    description: 'Extract invoice details, flag exceptions, and produce an audit-ready review.',
    categories: ['accounting', 'accounts-payable'],
    timeoutMs: 30 * 60 * 1000,
    message: `${ACCOUNTING_RULES}\n\nReview the supplied invoices and supporting purchase orders or contracts. Extract vendor, invoice number, dates, totals, currency, payment instructions, references, and approval status. Flag duplicates, missing approvals, mismatches, overdue invoices, and incomplete tax or vendor details.`,
  }),
  createDemoTask({
    id: 'demo-team-reconcile-monthly-expenses',
    name: 'Reconcile Monthly Expenses',
    description: 'Match statement and ledger exports and report unresolved differences.',
    categories: ['accounting', 'reconciliation'],
    timeoutMs: 45 * 60 * 1000,
    message: `${ACCOUNTING_RULES}\n\nReconcile the supplied bank or card statements against ledger exports. Match conservatively, explain non-exact matches, and report unmatched lines, duplicates, mismatches, totals, unresolved delta, and next actions.`,
  }),
  createDemoTask({
    id: 'demo-team-prepare-month-end-close-packet',
    name: 'Prepare Month-End Close Packet',
    description: 'Assemble accounting evidence, exceptions, and blockers into a close packet.',
    categories: ['accounting', 'month-end-close'],
    timeoutMs: 60 * 60 * 1000,
    message: `${ACCOUNTING_RULES}\n\nPrepare a close checklist and evidence index from the supplied AP, AR, expense, reconciliation, and tax-certificate inputs. State what is complete, what is blocked, and the exact evidence for each conclusion.`,
  }),
  createDemoTask({
    id: 'demo-team-audit-revenue-recognition-inputs',
    name: 'Audit Revenue Recognition Inputs',
    description:
      'Review contract, invoice, and schedule inputs for missing or inconsistent evidence.',
    categories: ['accounting', 'revenue-recognition', 'audit'],
    timeoutMs: 45 * 60 * 1000,
    message: `${ACCOUNTING_RULES}\n\nReview the supplied contracts, invoices, amendments, and revenue schedules for missing support, service-period mismatches, billing or schedule deltas, and untraceable entries. Do not make unsupported GAAP conclusions; route uncertain items to controller review.`,
  }),
  createDemoTask({
    id: 'demo-team-validate-state-tax-certificates',
    name: 'Validate State Tax Certificates',
    description: 'Verify a supplied state permit or certificate with exact result text and proof.',
    categories: ['accounting', 'tax-certificates', 'browser'],
    timeoutMs: 30 * 60 * 1000,
    message: `${PORTAL_RULES}\n\nIf the run supplies a specific state and permit, validate that item first.`,
  }),
  createDemoTask({
    id: 'demo-team-smoke-test-tax-certificate-portals',
    name: 'Smoke Test Tax Certificate Portals',
    description: 'Run the known-failure state portal samples and report automation blockers.',
    categories: ['accounting', 'tax-certificates', 'qa', 'browser'],
    timeoutMs: 45 * 60 * 1000,
    message: PORTAL_RULES,
  }),
];
