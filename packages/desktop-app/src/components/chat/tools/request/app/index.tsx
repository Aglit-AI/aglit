/**
 * App tool request components - Apple app integrations
 */
import { memo } from 'react';

import {
  Bell,
  Calendar,
  Image,
  Mail,
  MapPin,
  MessageSquare,
  Phone,
  StickyNote,
  Terminal,
  Users,
} from 'lucide-react';

import { BaseRequestPreview, CodeBlock, KeyValueRow } from '../../components/BaseToolPreview';
import { ToolRequestProps } from '../../shared';

// p1_app_execute_applescript
export const ExecuteApplescriptRequest = memo(({ args }: ToolRequestProps) => {
  const script = args.script as string;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-3">
      <BaseRequestPreview
        icon={<Terminal size={14} className="text-purple-400" />}
        title="Execute AppleScript"
        reason={reason}
      />
      {script && <CodeBlock code={script.length > 500 ? script.slice(0, 500) + '...' : script} />}
    </div>
  );
});
ExecuteApplescriptRequest.displayName = 'ExecuteApplescriptRequest';

// p1_app_calendar
export const CalendarRequest = memo(({ args }: ToolRequestProps) => {
  const action = args.action as string;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Calendar size={14} className="text-red-400" />}
      title={`Calendar: ${action || 'View'}`}
      reason={reason}
    >
      {args.calendarName && <KeyValueRow label="Calendar" value={args.calendarName as string} />}
      {args.title && <KeyValueRow label="Event" value={args.title as string} />}
    </BaseRequestPreview>
  );
});
CalendarRequest.displayName = 'CalendarRequest';

// p1_app_reminders
export const RemindersRequest = memo(({ args }: ToolRequestProps) => {
  const action = args.action as string;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Bell size={14} className="text-orange-400" />}
      title={`Reminders: ${action || 'View'}`}
      reason={reason}
    >
      {args.listName && <KeyValueRow label="List" value={args.listName as string} />}
      {args.title && <KeyValueRow label="Reminder" value={args.title as string} />}
    </BaseRequestPreview>
  );
});
RemindersRequest.displayName = 'RemindersRequest';

// p1_app_notes
export const NotesRequest = memo(({ args }: ToolRequestProps) => {
  const action = args.action as string;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <BaseRequestPreview
      icon={<StickyNote size={14} className="text-yellow-400" />}
      title={`Notes: ${action || 'View'}`}
      reason={reason}
    >
      {args.folderName && <KeyValueRow label="Folder" value={args.folderName as string} />}
      {args.title && <KeyValueRow label="Note" value={args.title as string} />}
    </BaseRequestPreview>
  );
});
NotesRequest.displayName = 'NotesRequest';

// p1_app_mail
export const MailRequest = memo(({ args }: ToolRequestProps) => {
  const action = args.action as string;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Mail size={14} className="text-blue-400" />}
      title={`Mail: ${action || 'View'}`}
      reason={reason}
    >
      {args.to && <KeyValueRow label="To" value={args.to as string} />}
      {args.subject && <KeyValueRow label="Subject" value={args.subject as string} />}
    </BaseRequestPreview>
  );
});
MailRequest.displayName = 'MailRequest';

// p1_app_messages
export const MessagesRequest = memo(({ args }: ToolRequestProps) => {
  const action = args.action as string;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <BaseRequestPreview
      icon={<MessageSquare size={14} className="text-green-400" />}
      title={`Messages: ${action || 'View'}`}
      reason={reason}
    >
      {args.recipient && <KeyValueRow label="To" value={args.recipient as string} />}
    </BaseRequestPreview>
  );
});
MessagesRequest.displayName = 'MessagesRequest';

// p1_app_contacts
export const ContactsRequest = memo(({ args }: ToolRequestProps) => {
  const action = args.action as string;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Users size={14} className="text-cyan-400" />}
      title={`Contacts: ${action || 'View'}`}
      reason={reason}
    >
      {args.name && <KeyValueRow label="Name" value={args.name as string} />}
    </BaseRequestPreview>
  );
});
ContactsRequest.displayName = 'ContactsRequest';

// p1_app_photos
export const PhotosRequest = memo(({ args }: ToolRequestProps) => {
  const action = args.action as string;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Image size={14} className="text-pink-400" />}
      title={`Photos: ${action || 'View'}`}
      reason={reason}
    >
      {args.albumName && <KeyValueRow label="Album" value={args.albumName as string} />}
    </BaseRequestPreview>
  );
});
PhotosRequest.displayName = 'PhotosRequest';

// p1_app_maps
export const MapsRequest = memo(({ args }: ToolRequestProps) => {
  const action = args.action as string;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <BaseRequestPreview
      icon={<MapPin size={14} className="text-green-500" />}
      title={`Maps: ${action || 'Search'}`}
      reason={reason}
    >
      {args.query && <KeyValueRow label="Query" value={args.query as string} />}
      {args.address && <KeyValueRow label="Address" value={args.address as string} />}
    </BaseRequestPreview>
  );
});
MapsRequest.displayName = 'MapsRequest';

// p1_app_make_call
export const MakeCallRequest = memo(({ args }: ToolRequestProps) => {
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Phone size={14} className="text-green-400" />}
      title="Make Call"
      reason={reason}
    >
      {args.phoneNumber && <KeyValueRow label="Number" value={args.phoneNumber as string} mono />}
    </BaseRequestPreview>
  );
});
MakeCallRequest.displayName = 'MakeCallRequest';
