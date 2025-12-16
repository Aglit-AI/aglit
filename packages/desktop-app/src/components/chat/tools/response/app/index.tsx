/**
 * App tool response components - Apple app integrations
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

import { BaseResponsePreview, CodeBlock } from '../../components/BaseToolPreview';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

// p1_app_execute_applescript
export const ExecuteApplescriptResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ result?: unknown; executionTime?: number }>(
    _meta?.result,
    _meta
  );
  return (
    <BaseResponsePreview
      icon={<Terminal size={16} className={isError ? 'text-rose-400' : 'text-purple-400'} />}
      title="AppleScript Result"
      isError={isError}
    >
      {result?.result !== undefined && (
        <CodeBlock
          code={
            typeof result.result === 'string'
              ? result.result
              : JSON.stringify(result.result, null, 2)
          }
        />
      )}
      {result?.executionTime && (
        <div className="text-xs text-slate-500">Executed in {result.executionTime}ms</div>
      )}
    </BaseResponsePreview>
  );
});
ExecuteApplescriptResponse.displayName = 'ExecuteApplescriptResponse';

// p1_app_calendar
export const CalendarResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const action = args.action as string;
  const result = extractTypedOutput<{ events?: unknown[]; message?: string }>(_meta?.result, _meta);
  const eventCount = Array.isArray(result?.events) ? result.events.length : 0;
  return (
    <BaseResponsePreview
      icon={<Calendar size={16} className={isError ? 'text-rose-400' : 'text-red-400'} />}
      title={`Calendar: ${action || 'View'}`}
      isError={isError}
    >
      {result?.message && <div className="text-sm text-slate-400">{result.message}</div>}
      {eventCount > 0 && (
        <div className="text-sm text-slate-400">
          {eventCount} event{eventCount !== 1 ? 's' : ''}
        </div>
      )}
    </BaseResponsePreview>
  );
});
CalendarResponse.displayName = 'CalendarResponse';

// p1_app_reminders
export const RemindersResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const action = args.action as string;
  const result = extractTypedOutput<{ reminders?: unknown[]; message?: string }>(
    _meta?.result,
    _meta
  );
  const reminderCount = Array.isArray(result?.reminders) ? result.reminders.length : 0;
  return (
    <BaseResponsePreview
      icon={<Bell size={16} className={isError ? 'text-rose-400' : 'text-orange-400'} />}
      title={`Reminders: ${action || 'View'}`}
      isError={isError}
    >
      {result?.message && <div className="text-sm text-slate-400">{result.message}</div>}
      {reminderCount > 0 && (
        <div className="text-sm text-slate-400">
          {reminderCount} reminder{reminderCount !== 1 ? 's' : ''}
        </div>
      )}
    </BaseResponsePreview>
  );
});
RemindersResponse.displayName = 'RemindersResponse';

// p1_app_notes
export const NotesResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const action = args.action as string;
  const result = extractTypedOutput<{ notes?: unknown[]; message?: string }>(_meta?.result, _meta);
  const noteCount = Array.isArray(result?.notes) ? result.notes.length : 0;
  return (
    <BaseResponsePreview
      icon={<StickyNote size={16} className={isError ? 'text-rose-400' : 'text-yellow-400'} />}
      title={`Notes: ${action || 'View'}`}
      isError={isError}
    >
      {result?.message && <div className="text-sm text-slate-400">{result.message}</div>}
      {noteCount > 0 && (
        <div className="text-sm text-slate-400">
          {noteCount} note{noteCount !== 1 ? 's' : ''}
        </div>
      )}
    </BaseResponsePreview>
  );
});
NotesResponse.displayName = 'NotesResponse';

// p1_app_mail
export const MailResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const action = args.action as string;
  const result = extractTypedOutput<{ messages?: unknown[]; message?: string }>(
    _meta?.result,
    _meta
  );
  const messageCount = Array.isArray(result?.messages) ? result.messages.length : 0;
  return (
    <BaseResponsePreview
      icon={<Mail size={16} className={isError ? 'text-rose-400' : 'text-blue-400'} />}
      title={`Mail: ${action || 'View'}`}
      isError={isError}
    >
      {result?.message && <div className="text-sm text-slate-400">{result.message}</div>}
      {messageCount > 0 && (
        <div className="text-sm text-slate-400">
          {messageCount} message{messageCount !== 1 ? 's' : ''}
        </div>
      )}
    </BaseResponsePreview>
  );
});
MailResponse.displayName = 'MailResponse';

// p1_app_messages
export const MessagesResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const action = args.action as string;
  const result = extractTypedOutput<{ conversations?: unknown[]; message?: string }>(
    _meta?.result,
    _meta
  );
  return (
    <BaseResponsePreview
      icon={<MessageSquare size={16} className={isError ? 'text-rose-400' : 'text-green-400'} />}
      title={`Messages: ${action || 'View'}`}
      isError={isError}
    >
      {result?.message && <div className="text-sm text-slate-400">{result.message}</div>}
    </BaseResponsePreview>
  );
});
MessagesResponse.displayName = 'MessagesResponse';

// p1_app_contacts
export const ContactsResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const action = args.action as string;
  const result = extractTypedOutput<{ contacts?: unknown[]; message?: string }>(
    _meta?.result,
    _meta
  );
  const contactCount = Array.isArray(result?.contacts) ? result.contacts.length : 0;
  return (
    <BaseResponsePreview
      icon={<Users size={16} className={isError ? 'text-rose-400' : 'text-cyan-400'} />}
      title={`Contacts: ${action || 'View'}`}
      isError={isError}
    >
      {result?.message && <div className="text-sm text-slate-400">{result.message}</div>}
      {contactCount > 0 && (
        <div className="text-sm text-slate-400">
          {contactCount} contact{contactCount !== 1 ? 's' : ''}
        </div>
      )}
    </BaseResponsePreview>
  );
});
ContactsResponse.displayName = 'ContactsResponse';

// p1_app_photos
export const PhotosResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const action = args.action as string;
  const result = extractTypedOutput<{ photos?: unknown[]; message?: string }>(_meta?.result, _meta);
  const photoCount = Array.isArray(result?.photos) ? result.photos.length : 0;
  return (
    <BaseResponsePreview
      icon={<Image size={16} className={isError ? 'text-rose-400' : 'text-pink-400'} />}
      title={`Photos: ${action || 'View'}`}
      isError={isError}
    >
      {result?.message && <div className="text-sm text-slate-400">{result.message}</div>}
      {photoCount > 0 && (
        <div className="text-sm text-slate-400">
          {photoCount} photo{photoCount !== 1 ? 's' : ''}
        </div>
      )}
    </BaseResponsePreview>
  );
});
PhotosResponse.displayName = 'PhotosResponse';

// p1_app_maps
export const MapsResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const action = args.action as string;
  const result = extractTypedOutput<{ locations?: unknown[]; message?: string }>(
    _meta?.result,
    _meta
  );
  return (
    <BaseResponsePreview
      icon={<MapPin size={16} className={isError ? 'text-rose-400' : 'text-green-500'} />}
      title={`Maps: ${action || 'Search'}`}
      isError={isError}
    >
      {result?.message && <div className="text-sm text-slate-400">{result.message}</div>}
    </BaseResponsePreview>
  );
});
MapsResponse.displayName = 'MapsResponse';

// p1_app_make_call
export const MakeCallResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ success?: boolean; message?: string }>(_meta?.result, _meta);
  return (
    <BaseResponsePreview
      icon={<Phone size={16} className={isError ? 'text-rose-400' : 'text-green-400'} />}
      title="Make Call"
      isError={isError}
    >
      {result?.message && <div className="text-sm text-slate-400">{result.message}</div>}
    </BaseResponsePreview>
  );
});
MakeCallResponse.displayName = 'MakeCallResponse';
