/// <reference types="jest" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';
import { EmployeeActionPreview, readEmployeeLoadSummary } from './EmployeeActionPreview';
import { TerminalActionTimelinePreview, readTerminalCloseResult } from './terminal-action-preview';
import { selectTaskAssignments, TaskAssignmentPreview } from '../tools/response/system/TaskAssignmentPreview';
import type { ToolExecutionRecord } from '@aglit-ai/types';

jest.mock('../../employeeChatLinkNavigation', () => ({ navigateToEmployeeChat: jest.fn() }));

const capacity = { status: 'available', incomplete: false, active_count: 2, queued_count: 1,
  device: { cpu_percent: 29.9, memory_percent: 73.8 } };
const text = (markup: string) => { const node = document.createElement('div'); node.innerHTML = markup; return node.textContent; };

describe('notification evidence matches canonical tool bodies', () => {
  it('finds the same resource metrics in MCP envelopes and the rendered load card', () => {
    const result = { content: [{ type: 'text', text: `Tool execution successful:\n\n${JSON.stringify({success:true, action:'computer_load', capacity})}\n\n[Tool Execution ID: original]` }] };
    const expected = readEmployeeLoadSummary(result);
    expect(expected).toBe('2 running · 1 queued · CPU 30% · memory 74%');
    const markup = renderToStaticMarkup(createElement(EmployeeActionPreview, {args:{action:'computer_load'},result,response:true}));
    expect(text(markup)).toContain(expected);
  });
  it('does not claim precise measurements from incomplete or invalid resources', () => {
    expect(readEmployeeLoadSummary({capacity:{...capacity,incomplete:true}})).toBe('unknown running · unknown queued · CPU unknown · memory unknown');
    expect(readEmployeeLoadSummary({capacity:{...capacity,device:{cpu_percent:NaN,memory_percent:105}}})).toContain('CPU unknown · memory unknown');
    expect(readEmployeeLoadSummary({success:true})).toBeNull();
  });
  it('keeps current employee creation receipts without legacy handoff metadata', () => {
    const created = { id: 'create', toolId: 'p1_employee', arguments: {action:'create', employee_id:'original-owner'},
      result: {content:[{type:'text',text:'Task created (active): Preserve mobile chat on resume [EFTO-59]'}],
        _meta:{result:{success:true,action:'create',taskId:'original-task',task:{id:'original-task',name:'Preserve mobile chat on resume',ticketId:'EFTO-59'}}}} } as unknown as ToolExecutionRecord;
    expect(selectTaskAssignments([created], [created])).toEqual([created]);
    const rendered = renderToStaticMarkup(createElement(TaskAssignmentPreview, {
      args:created.arguments!,result:created.result,response:true,
      _meta:{employeeTask:{handoff:{task_name:'Obsolete label'},manager:{ticketId:'OLD-1'}}}
    }));
    expect(text(rendered)).toContain('Created task EFTO-59: Preserve mobile chat on resume');
    expect(text(rendered)).not.toContain('Obsolete label');
    expect(text(rendered)).not.toContain('OLD-1');
    const conflictingLegacy = {...created, id:'legacy-conflict', _meta:{employeeTask:{handoff:{task_id:'obsolete-task'}}}} as unknown as ToolExecutionRecord;
    expect(selectTaskAssignments([created,conflictingLegacy],[created,conflictingLegacy])).toEqual([created]);
    const savedLegacy = {...created,id:'saved-legacy',result:undefined,_meta:{employeeTask:{handoff:{task_id:'saved-task'}}}} as unknown as ToolExecutionRecord;
    expect(selectTaskAssignments([savedLegacy],[savedLegacy])).toEqual([savedLegacy]);
    const run = {...created,id:'run',arguments:{action:'run',employee_id:'original-owner'},result:{_meta:{result:{success:true,taskId:'original-task'}}}} as unknown as ToolExecutionRecord;
    expect(selectTaskAssignments([created,run],[created,run])).toEqual([created]);
    const unverified = {...created,id:'unverified',result:{content:[{type:'text',text:'Task created'}]}} as unknown as ToolExecutionRecord;
    expect(selectTaskAssignments([unverified],[unverified])).toEqual([]);
  });
  it('renders terminal closure only from its audited structured result', () => {
    const output = readTerminalCloseResult('close', {content:[{type:'text',text:'transport with private identifiers'}],_meta:{sessionClosed:true}});
    expect(output).toBe('Terminal session closed.');
    const markup = renderToStaticMarkup(createElement(TerminalActionTimelinePreview, {action:'close',isResponse:true,output}));
    expect(text(markup)).toContain(output);
    expect(text(markup)).not.toContain('private identifiers');
    expect(readTerminalCloseResult('close',{isError:true,_meta:{sessionClosed:true}})).toBeNull();
    expect(readTerminalCloseResult('close',{success:true})).toBeNull();
    expect(readTerminalCloseResult('view',{_meta:{sessionClosed:true}})).toBeNull();
  });
});
