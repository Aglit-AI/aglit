import { ROOT_AGENT_CONFIGURATION_SKILL, ROOT_MANAGER_SKILL } from '@aglit-ai/root-workspace';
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
        text: 'At this checkpoint, if employee progress is slow, check fresh computer_load and exact task activity before assigning more work. Identify competing builds, tests, local dev, browser or capture processes through the shared employee_device_recovery skill. Pause lower-priority conflicts within your authority; stop verified blocking dev/browser resources, preserve work and production, and use focused serial tests while heavy dev is stopped. Keep one critical-path owner, verify actual progress after recovery, and ask the user to choose only when priorities genuinely conflict. Do not repeatedly poll unchanged load or interrupt healthy work.',
      },
      {
        id: 'engineering-checkpoint',
        teamId: 'aglit-squad',
        toolId: 'p1_terminal',
        actions: ['type', 'view'],
        text: 'At this progress checkpoint, commit and push coherent owned changes to the task branch after relevant code checks. A blocked E2E gate does not prevent publishing a code checkpoint; keep acceptance open and report the unfinished gate. Include the branch and commit in your normal progress update. Managers must verify the remote commit and actual product evidence before accepting employee work. Preserve concurrent edits; do not stash or stage unrelated files.',
      },
    ],
    retiredEmployeeDeviceIds: ['fc9035e43a728bf5'],
    retiredTaskIds: ['aglit-squad-weekly-retro', 'demo-team-weekly-retro'],
    employeeTeams: [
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
    agents: [AGLIT_MIKE_AGENT, AGLIT_MILLY_AGENT, AGLIT_AGLE_AGENT, ...AGLIT_ENGINEER_AGENTS],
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
      ROOT_AGENT_CONFIGURATION_SKILL,
      ...ENGINEERING_DELIVERY_SKILLS,
      BACKFILL_SKILL,
      FOCUSED_CODING_SKILL,
      ROOT_MANAGER_SKILL,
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
