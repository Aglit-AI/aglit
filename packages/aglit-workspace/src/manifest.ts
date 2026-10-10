import {
  ROOT_AGENT_CONFIGURATION_SKILL,
  ROOT_COMPLETION_PROOF_SKILL,
  ROOT_MANAGER_SKILL,
  ROOT_MUSIC_CREATION_SKILL,
} from '@aglit-ai/root-workspace';
import type { AgentConfig } from '@aglit-ai/types';
import { FOCUSED_CODING_SKILL } from './skills/focused-coding';
import { ENGINEERING_DELIVERY_SKILLS } from './skills/engineering-delivery';
import { BACKFILL_SKILL } from './skills/backfill';
import { EMPLOYEE_DEVICE_RECOVERY_SKILL } from './skills/employee-device-recovery';
import { AGLIT_MODEL_CONFIG } from './model-config';
import { DEMO_REQUEST_TOOL } from './tools/demo-request-tool';
import type { AglitRepoPackageManifest } from './template-types';
import {
  AGLIT_AGLE_AGENT,
  AGLIT_MIKE_AGENT,
  AGLIT_MILLY_AGENT,
  AGLIT_ENGINEER_AGENTS,
  AGLIT_BASE_AGENT_ID,
} from './agents/aglit-agle-agent';
import { DEMO_TEAM_ACCOUNTING_TASKS } from './tasks/demo-team-accounting-tasks';
import { MANAGER_CADENCE_TASKS } from './tasks/manager-cadence-tasks';
import { SPREADSHEET_REPORT_SKILL } from './skills/spreadsheet-report';
import { PROACTIVE_EMAIL_SKILL } from './skills/proactive-email';
import { BROWSING_DISCOVERY_SKILL } from './skills/browsing-discovery';
import { STATE_TAX_EVIDENCE_SKILL } from './skills/state-tax-evidence';
import { COLORADO_REVENUE_ONLINE_SKILL } from './skills/colorado-revenue-online';
import { ARIZONA_LICENSE_LOOKUP_SKILL } from './skills/arizona-license-lookup';
import { CA_AR_KS_TAX_PORTALS_SKILL } from './skills/ca-ar-ks-tax-portals';

export const AGLIT_JOE_AGENT: AgentConfig = {
  id: 'aglit-joe-agent',
  baseAgentId: 'root-agent',
  name: 'Joe',
  version: 3,
  orgRole: 'manager',
  toolIds: [...AGLIT_MIKE_AGENT.toolIds, 'p1_music'],
  shortDescription: 'Family assistant',
  description: 'Helps Allen with family planning, household tasks, and everyday requests.',
  providerSettings: {
    chatProvider: 'codex',
    chatModel: 'gpt-6.1-sol',
    reasoningEffort: 'medium',
    visionProvider: 'codex',
    visionModel: 'gpt-6.1-sol',
  },
  extendedSystemPrompt:
    'You are Joe, the Family Assistant. Help Allen with family planning, household tasks, and everyday requests. Use only accounts and devices explicitly assigned to you. Preserve private information and existing work. Purchases, messages to other people, and changes to other devices require explicit user authorization. For music, use p1_music capabilities first. Import WAV audio or PDF, PNG, MusicXML and MIDI scores, submit a job, poll get_job and retrieve result assets. Use generate_song for queued YuE2 generation with prompt (musical style), lyrics, optional abc, seed and max_tokens. AuK edits require listening review; ASR and preservation statistics do not establish singing quality. Audio-to-notes and optical score transcription produce drafts requiring score review. Report verified outcomes and concrete blockers.',
};

/**
 * Static Aglit workspace identity.
 *
 * Device identity, routing, access, rollout, and platform metadata belong to the managed-device
 * registry. The user-facing agent name is the managed device name; this package only supplies the
 * stable agent record and its shared base system prompt.
 */
export const AGLIT_AGLIT_PACKAGE: AglitRepoPackageManifest = {
  workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
  slug: 'aglit-workspace',
  displayName: 'Aglit',
  companyId: 'aglit.ai',
  companyName: 'Aglit AI',
  companyLogoUrl: 'assets/company-logo.png',
  primaryAssistantAgentId: AGLIT_MIKE_AGENT.id,
  primaryAssistantName: AGLIT_MIKE_AGENT.name,
  primaryAssistantShortDescription: AGLIT_MIKE_AGENT.shortDescription,
  runtime: { models: AGLIT_MODEL_CONFIG },
  resources: {
    toolHints: [
      {
        id: 'manager-resource-checkpoint',
        audience: 'manager',
        toolId: 'p1_employee',
        actions: ['list', 'get', 'get_run', 'list_runs', 'computer_load'],
        text: 'When work stalls or heavy work is planned, use employee_device_recovery to inspect the affected device, fix recoverable resource blockers within existing authority, and verify progress. Preserve active work and avoid repeated unchanged checks.',
      },
      {
        id: 'engineering-checkpoint',
        teamId: 'aglit-squad',
        toolId: 'p1_terminal',
        actions: ['type', 'view'],
        text: 'Commit and push coherent owned changes after focused checks. Record the branch, commit, results and genuine remaining gates in the existing task. Preserve concurrent edits and inspect relevant evidence before acceptance.',
      },
    ],
    retiredEmployeeDeviceIds: ['fc9035e43a728bf5'],
    retiredTaskIds: ['aglit-squad-weekly-retro', 'demo-team-weekly-retro'],
    employeeTeams: [
      {
        id: 'family-assistant',
        name: 'Family Assistant',
        taskIdPrefix: 'FAM',
        managerDeviceId: 'ac89116073c26299',
        icDeviceIds: [],
      },
      {
        id: 'aglit-squad',
        name: 'Aglit Squad',
        taskIdPrefix: 'AGLI',
        managerDeviceId: '17c125cde5b5f413',
        icDeviceIds: ['6274c588cc041450', '9ebc83c5d85d7b0e', 'ecc0ab8810cb1ebf'],
      },
      {
        id: 'demo-team',
        name: 'Support & Demo Squad',
        taskIdPrefix: 'DEMO',
        managerDeviceId: '6ff440cb793a8849',
        icDeviceIds: ['591197d57223499c', '7ff0961a4b103a28'],
      },
    ],
    employeeIds: [
      'employee-ac89116073c26299',
      'employee-6274c588cc041450',
      'employee-ecc0ab8810cb1ebf',
      'employee-6ff440cb793a8849',
      'employee-591197d57223499c',
      'employee-7ff0961a4b103a28',
      'employee-9ebc83c5d85d7b0e',
      'employee-17c125cde5b5f413',
    ],
    deviceAssignments: [
      {
        employeeId: 'employee-ac89116073c26299',
        agentId: 'aglit-joe-agent',
        primaryLaptopDeviceId: 'ac89116073c26299',
        additionalDeviceIds: [],
      },
      {
        employeeId: 'employee-17c125cde5b5f413',
        agentId: 'aglit-mike-agent',
        primaryLaptopDeviceId: '17c125cde5b5f413',
        additionalDeviceIds: [],
      },
      {
        employeeId: 'employee-6274c588cc041450',
        managerEmployeeId: 'employee-17c125cde5b5f413',
        agentId: AGLIT_BASE_AGENT_ID,
        primaryLaptopDeviceId: '6274c588cc041450',
        additionalDeviceIds: ['device-agle-iphone', 'device-agle-android'],
      },
      {
        employeeId: 'employee-ecc0ab8810cb1ebf',
        managerEmployeeId: 'employee-17c125cde5b5f413',
        agentId: 'aglit-eglit-agent',
        primaryLaptopDeviceId: 'ecc0ab8810cb1ebf',
        additionalDeviceIds: [],
      },
      {
        employeeId: 'employee-6ff440cb793a8849',
        agentId: 'aglit-milly-agent',
        primaryLaptopDeviceId: '6ff440cb793a8849',
        additionalDeviceIds: [],
      },
      {
        employeeId: 'employee-591197d57223499c',
        managerEmployeeId: 'employee-6ff440cb793a8849',
        agentId: 'aglit-brian-agent',
        primaryLaptopDeviceId: '591197d57223499c',
        additionalDeviceIds: [],
      },
      {
        employeeId: 'employee-7ff0961a4b103a28',
        managerEmployeeId: 'employee-6ff440cb793a8849',
        agentId: 'aglit-iris-agent',
        primaryLaptopDeviceId: '7ff0961a4b103a28',
        additionalDeviceIds: [],
      },
      {
        employeeId: 'employee-9ebc83c5d85d7b0e',
        managerEmployeeId: 'employee-17c125cde5b5f413',
        agentId: 'aglit-miki-agent',
        primaryLaptopDeviceId: '9ebc83c5d85d7b0e',
        additionalDeviceIds: [],
      },
    ],
    agents: [AGLIT_MIKE_AGENT, AGLIT_MILLY_AGENT, AGLIT_AGLE_AGENT, ...AGLIT_ENGINEER_AGENTS, AGLIT_JOE_AGENT],
    tasks: [...DEMO_TEAM_ACCOUNTING_TASKS, ...MANAGER_CADENCE_TASKS],
    customTools: [DEMO_REQUEST_TOOL],
    workspaceMemories: [
      {
        id: 'tax-portal-evidence',
        content:
          'A portal login redirect, security challenge, or duplicate-tab warning is an access observation, not a tax-ID result. Recover the portal path before accepting a blocked row; preserve the exact submitted ID and screenshot for every sample.',
      },
    ],
    // Unassigned workspace skills are inherited by every employee in the workspace.
    skills: [
      ROOT_MUSIC_CREATION_SKILL,
      ROOT_AGENT_CONFIGURATION_SKILL,
      ROOT_COMPLETION_PROOF_SKILL,
      ...ENGINEERING_DELIVERY_SKILLS,
      BACKFILL_SKILL,
      FOCUSED_CODING_SKILL,
      ROOT_MANAGER_SKILL,
  ROOT_MUSIC_CREATION_SKILL,
      EMPLOYEE_DEVICE_RECOVERY_SKILL,
      SPREADSHEET_REPORT_SKILL,
      PROACTIVE_EMAIL_SKILL,
      BROWSING_DISCOVERY_SKILL,
      STATE_TAX_EVIDENCE_SKILL,
      COLORADO_REVENUE_ONLINE_SKILL,
      ARIZONA_LICENSE_LOOKUP_SKILL,
      CA_AR_KS_TAX_PORTALS_SKILL,
    ],
    widgets: [],
    browserProfiles: [],
    containerProfiles: [],
    desktopAppProfiles: [],
  },
};
