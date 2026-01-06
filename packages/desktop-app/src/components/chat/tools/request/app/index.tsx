/**
 * App tool request components - Apple app integrations
 */
import { useTypedTranslation } from '@/i18n';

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

const formatDateRange = (start?: string, end?: string, notSet?: string) => {
  if (start && end) return `${start} - ${end}`;
  return start || end || notSet || 'Not set';
};

const formatList = (value?: string[] | string) => {
  if (Array.isArray(value)) return value.filter(Boolean).join(', ');
  return value || '';
};

const TagList = ({ items }: { items: string[] }) => {
  if (items.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {items.map(item => (
        <span
          key={item}
          className="rounded-full border border-slate-700/70 bg-slate-900/70 px-2 py-0.5 text-[11px] text-slate-300"
        >
          {item}
        </span>
      ))}
    </div>
  );
};

// p1_app_execute_applescript
export const ExecuteApplescriptRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const script = args.script as string;
  const reason = args.x_aglit_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <BaseRequestPreview
        icon={<Terminal size={12} className="text-purple-400" />}
        title={t('toolRequest.executeAppleScript')}
        reason={reason}
      />
      {script && <CodeBlock code={script.length > 500 ? script.slice(0, 500) + '...' : script} />}
    </div>
  );
});
ExecuteApplescriptRequest.displayName = 'ExecuteApplescriptRequest';

// p1_app_calendar
export const CalendarRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string;
  const reason = args.x_aglit_tool_reason as string | undefined;
  const eventTitle = (args.eventTitle || args.title) as string | undefined;
  const dateRange = formatDateRange(
    args.startDate as string,
    args.endDate as string,
    t('toolRequest.notSet')
  );
  const location = args.location as string | undefined;
  const notes = args.notes as string | undefined;
  return (
    <div className="space-y-1.5">
      <BaseRequestPreview
        icon={<Calendar size={12} className="text-red-400" />}
        title={t('toolRequest.calendarAction', { action: action || 'View' })}
        reason={reason}
      />
      <div className="rounded border border-slate-700/70 bg-slate-900/60 p-2">
        <div className="flex gap-1.5">
          <div className="w-1.5 rounded-full bg-red-400/80" />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-100">
                  {eventTitle || t('toolRequest.untitledEvent')}
                </div>
                <div className="text-[10px] text-slate-400">{dateRange}</div>
              </div>
              {args.calendarName && (
                <span className="rounded-full bg-red-500/10 px-2 py-0.5 text-[11px] text-red-200">
                  {args.calendarName as string}
                </span>
              )}
            </div>
            <div className="grid gap-1.5 text-[10px] text-slate-300 sm:grid-cols-2">
              <div className="flex items-center gap-1.5">
                <span className="text-slate-500">{t('toolRequest.location')}</span>
                <span className="truncate">{location || t('toolRequest.notSet')}</span>
              </div>
              <div className="flex items-center gap-1.5 sm:justify-end">
                <span className="text-slate-500">{t('toolRequest.labels.action')}</span>
                <span>{action || 'view'}</span>
              </div>
            </div>
            {notes && (
              <div className="rounded border border-slate-800 bg-slate-950/60 p-2 text-[10px] text-slate-300">
                {notes}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
CalendarRequest.displayName = 'CalendarRequest';

// p1_app_reminders
export const RemindersRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string;
  const reason = args.x_aglit_tool_reason as string | undefined;
  const title = args.title as string | undefined;
  const query = args.query as string | undefined;
  const dueDate = args.dueDate as string | undefined;
  const notes = args.notes as string | undefined;
  const priority = args.priority as string | undefined;
  const showCompleted = typeof args.showCompleted === 'boolean' ? args.showCompleted : undefined;
  const limit =
    typeof args.limit === 'number' && Number.isFinite(args.limit) ? `${args.limit}` : undefined;
  return (
    <div className="space-y-1.5">
      <BaseRequestPreview
        icon={<Bell size={12} className="text-orange-400" />}
        title={t('toolRequest.remindersAction', { action: action || 'View' })}
        reason={reason}
      />
      <div className="rounded border border-amber-500/20 bg-gradient-to-br from-amber-500/10 via-slate-900/70 to-slate-950/80 p-2">
        <div className="flex items-start gap-1.5">
          <div className="mt-1 h-4 w-4 rounded border border-amber-300/70 bg-amber-400/10" />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="text-xs font-semibold text-slate-100">
              {title || query || t('toolRequest.reminder')}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-300">
              {args.listName && (
                <span className="rounded-full bg-amber-400/10 px-2 py-0.5 text-amber-200">
                  {args.listName as string}
                </span>
              )}
              {priority && (
                <span className="rounded-full bg-slate-800 px-2 py-0.5 text-slate-200">
                  {t('toolRequest.labels.priority')}: {priority}
                </span>
              )}
              {limit && (
                <span className="rounded-full bg-slate-800 px-2 py-0.5 text-slate-200">
                  {t('toolRequest.labels.limit')}: {limit}
                </span>
              )}
              {showCompleted !== undefined && (
                <span className="rounded-full bg-slate-800 px-2 py-0.5 text-slate-200">
                  {t('toolRequest.labels.completed')}:{' '}
                  {showCompleted ? t('common.yes') : t('common.no')}
                </span>
              )}
            </div>
            <div className="grid gap-1.5 text-[10px] text-slate-300 sm:grid-cols-2">
              <div className="flex items-center gap-1.5">
                <span className="text-slate-500">{t('toolRequest.labels.due')}</span>
                <span className="truncate">{dueDate || t('toolRequest.notSet')}</span>
              </div>
              <div className="flex items-center gap-1.5 sm:justify-end">
                <span className="text-slate-500">{t('toolRequest.labels.action')}</span>
                <span>{action || 'view'}</span>
              </div>
            </div>
            {notes && (
              <div className="rounded border border-amber-400/20 bg-slate-950/60 p-2 text-[10px] text-slate-300">
                {notes}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
RemindersRequest.displayName = 'RemindersRequest';

// p1_app_notes
export const NotesRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string;
  const reason = args.x_aglit_tool_reason as string | undefined;
  const folder = args.folder as string | undefined;
  const title = args.title as string | undefined;
  const content = args.content as string | undefined;
  const noteName = args.note_name as string | undefined;
  const query = args.query as string | undefined;
  const limit =
    typeof args.limit === 'number' && Number.isFinite(args.limit) ? `${args.limit}` : undefined;
  return (
    <div className="space-y-1.5">
      <BaseRequestPreview
        icon={<StickyNote size={12} className="text-yellow-400" />}
        title={t('toolRequest.notesAction', { action: action || 'View' })}
        reason={reason}
      />
      <div className="rounded border border-yellow-400/20 bg-[linear-gradient(180deg,rgba(15,23,42,0.9)_0%,rgba(15,23,42,0.9)_20%,rgba(30,41,59,0.85)_100%)] p-2">
        <div className="border-l-4 border-yellow-400/70 pl-3">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-xs font-semibold text-slate-100">
              {title || noteName || query || t('toolRequest.untitledNote')}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-300">
              {folder && (
                <span className="rounded-full bg-yellow-400/10 px-2 py-0.5 text-yellow-200">
                  {folder}
                </span>
              )}
              {limit && (
                <span className="rounded-full bg-slate-800 px-2 py-0.5 text-slate-200">
                  {t('toolRequest.labels.limit')}: {limit}
                </span>
              )}
            </div>
          </div>
          <div className="mt-2 space-y-1 text-[10px] text-slate-300">
            <div className="flex items-center gap-1.5">
              <span className="text-slate-500">{t('toolRequest.labels.action')}</span>
              <span>{action || 'view'}</span>
            </div>
            {content && (
              <div className="rounded border border-slate-800 bg-slate-950/60 p-2 text-[10px] text-slate-300">
                {content}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
NotesRequest.displayName = 'NotesRequest';

// p1_app_mail
export const MailRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string;
  const reason = args.x_aglit_tool_reason as string | undefined;
  const to = formatList(args.to as string[] | string | undefined);
  const cc = formatList(args.cc as string[] | string | undefined);
  const bcc = formatList(args.bcc as string[] | string | undefined);
  const body = args.body as string | undefined;
  const mailboxName = args.mailboxName as string | undefined;
  const limit =
    typeof args.limit === 'number' && Number.isFinite(args.limit) ? `${args.limit}` : undefined;
  return (
    <div className="space-y-1.5">
      <BaseRequestPreview
        icon={<Mail size={12} className="text-blue-400" />}
        title={t('toolRequest.mailAction', { action: action || 'View' })}
        reason={reason}
      />
      <div className="rounded border border-blue-500/20 bg-slate-900/70 p-2">
        <div className="flex flex-col gap-1.5 text-[10px] text-slate-300">
          <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-xs font-semibold text-slate-100">
              {args.subject ? (args.subject as string) : t('toolRequest.noSubject')}
            </div>
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {mailboxName && (
                <span className="rounded-full bg-blue-500/10 px-2 py-0.5 text-blue-200">
                  {mailboxName}
                </span>
              )}
              {limit && (
                <span className="rounded-full bg-slate-800 px-2 py-0.5 text-slate-200">
                  {t('toolRequest.labels.limit')}: {limit}
                </span>
              )}
            </div>
          </div>
          <div className="grid gap-1.5 sm:grid-cols-[auto_minmax(0,1fr)]">
            <span className="text-slate-500">{t('toolResponse.labels.to')}</span>
            <span className="break-words">{to || t('toolRequest.notSet')}</span>
            <span className="text-slate-500">{t('toolRequest.labels.cc')}</span>
            <span className="break-words">{cc || t('toolRequest.none')}</span>
            <span className="text-slate-500">{t('toolRequest.labels.bcc')}</span>
            <span className="break-words">{bcc || t('toolRequest.none')}</span>
          </div>
          {body && (
            <div className="rounded border border-slate-800 bg-slate-950/60 p-2 text-[10px] text-slate-300">
              {body}
            </div>
          )}
          <div className="text-[11px] text-slate-500">
            {t('toolRequest.labels.action')}: {action || 'view'}
          </div>
        </div>
      </div>
    </div>
  );
});
MailRequest.displayName = 'MailRequest';

// p1_app_messages
export const MessagesRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string;
  const reason = args.x_aglit_tool_reason as string | undefined;
  const message = args.message as string | undefined;
  const limit =
    typeof args.limit === 'number' && Number.isFinite(args.limit) ? `${args.limit}` : undefined;
  return (
    <div className="space-y-1.5">
      <BaseRequestPreview
        icon={<MessageSquare size={12} className="text-green-400" />}
        title={t('toolRequest.messagesAction', { action: action || 'View' })}
        reason={reason}
      />
      <div className="rounded border border-emerald-500/20 bg-slate-900/70 p-2">
        <div className="flex flex-col gap-1.5 text-[10px] text-slate-300">
          <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-xs font-semibold text-slate-100">
              {args.recipient ? (args.recipient as string) : t('toolRequest.recipient')}
            </div>
            {limit && (
              <span className="rounded-full bg-slate-800 px-2 py-0.5 text-slate-200">
                {t('toolRequest.labels.limit')}: {limit}
              </span>
            )}
          </div>
          {message && (
            <div className="self-start rounded-2xl rounded-bl-sm bg-emerald-500/15 px-3 py-2 text-xs text-emerald-100">
              {message}
            </div>
          )}
          <div className="text-[11px] text-slate-500">
            {t('toolRequest.labels.action')}: {action || 'view'}
          </div>
        </div>
      </div>
    </div>
  );
});
MessagesRequest.displayName = 'MessagesRequest';

// p1_app_contacts
export const ContactsRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string;
  const reason = args.x_aglit_tool_reason as string | undefined;
  const searchQuery = args.searchQuery as string | undefined;
  const firstName = args.firstName as string | undefined;
  const lastName = args.lastName as string | undefined;
  const email = args.email as string | undefined;
  const phone = args.phone as string | undefined;
  const contactName =
    [firstName, lastName].filter(Boolean).join(' ') || searchQuery || t('toolRequest.contact');
  return (
    <div className="space-y-1.5">
      <BaseRequestPreview
        icon={<Users size={12} className="text-cyan-400" />}
        title={t('toolRequest.contactsAction', { action: action || 'View' })}
        reason={reason}
      />
      <div className="rounded border border-cyan-500/20 bg-slate-900/70 p-2">
        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-1.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-cyan-500/15 text-xs font-semibold text-cyan-100">
              {contactName.slice(0, 2).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-100">{contactName}</div>
              <div className="text-[10px] text-slate-400">
                {searchQuery
                  ? `${t('toolRequest.labels.search')}: ${searchQuery}`
                  : `${t('toolRequest.labels.action')}: ${action || 'view'}`}
              </div>
            </div>
          </div>
          <TagList items={[action || 'view'].filter(Boolean)} />
        </div>
        <div className="mt-1.5 grid gap-1.5 text-[10px] text-slate-300 sm:grid-cols-2">
          <div className="flex items-center gap-1.5">
            <span className="text-slate-500">{t('toolRequest.labels.first')}</span>
            <span className="truncate">{firstName || '—'}</span>
          </div>
          <div className="flex items-center gap-1.5 sm:justify-end">
            <span className="text-slate-500">{t('toolRequest.labels.last')}</span>
            <span className="truncate">{lastName || '—'}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-slate-500">{t('toolRequest.labels.email')}</span>
            <span className="truncate">{email || '—'}</span>
          </div>
          <div className="flex items-center gap-1.5 sm:justify-end">
            <span className="text-slate-500">{t('toolRequest.labels.phone')}</span>
            <span className="truncate">{phone || '—'}</span>
          </div>
        </div>
      </div>
    </div>
  );
});
ContactsRequest.displayName = 'ContactsRequest';

// p1_app_photos
export const PhotosRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string;
  const reason = args.x_aglit_tool_reason as string | undefined;
  const limit =
    typeof args.limit === 'number' && Number.isFinite(args.limit) ? `${args.limit}` : undefined;
  const exportPath = args.exportPath as string | undefined;
  return (
    <div className="space-y-1.5">
      <BaseRequestPreview
        icon={<Image size={12} className="text-pink-400" />}
        title={t('toolRequest.photosAction', { action: action || 'View' })}
        reason={reason}
      />
      <div className="rounded border border-pink-500/20 bg-slate-900/70 p-2">
        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-xs font-semibold text-slate-100">
            {args.albumName ? (args.albumName as string) : t('toolRequest.allPhotos')}
          </div>
          <div className="flex flex-wrap gap-1.5 text-[11px] text-slate-300">
            {limit && (
              <span className="rounded-full bg-slate-800 px-2 py-0.5">
                {t('toolRequest.labels.limit')}: {limit}
              </span>
            )}
            {exportPath && (
              <span className="rounded-full bg-pink-500/10 px-2 py-0.5 text-pink-200">
                {t('common.export')}
              </span>
            )}
          </div>
        </div>
        <div className="mt-1.5 grid grid-cols-3 gap-1.5 sm:grid-cols-4">
          {['from-pink-500/20', 'from-amber-500/20', 'from-sky-500/20', 'from-emerald-500/20'].map(
            (tone, index) => (
              <div
                key={`${tone}-${index}`}
                className={`aspect-[4/3] rounded border border-slate-700/60 bg-gradient-to-br ${tone} via-slate-900/70 to-slate-950/80`}
              />
            )
          )}
        </div>
        {exportPath && (
          <div className="mt-1.5 rounded border border-pink-400/20 bg-slate-950/70 p-2 text-[10px] text-slate-300">
            {t('common.exportTo')}: {exportPath}
          </div>
        )}
      </div>
    </div>
  );
});
PhotosRequest.displayName = 'PhotosRequest';

// p1_app_maps (LEGACY - no schema exists, kept for reference)
export const MapsRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string;
  const reason = args.x_aglit_tool_reason as string | undefined;
  const startAddress = args.startAddress as string | undefined;
  const endAddress = args.endAddress as string | undefined;
  const transportType = args.transportType as string | undefined;
  const latitude =
    typeof args.latitude === 'number' && Number.isFinite(args.latitude)
      ? args.latitude.toFixed(4)
      : undefined;
  const longitude =
    typeof args.longitude === 'number' && Number.isFinite(args.longitude)
      ? args.longitude.toFixed(4)
      : undefined;
  return (
    <div className="space-y-1.5">
      <BaseRequestPreview
        icon={<MapPin size={12} className="text-green-500" />}
        title={t('toolRequest.mapsAction', { action: action || 'Search' })}
        reason={reason}
      />
      <div className="rounded border border-emerald-500/20 bg-slate-900/70 p-2">
        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-xs font-semibold text-slate-100">
            {args.query ? (args.query as string) : t('toolRequest.location')}
          </div>
          {transportType && (
            <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-200">
              {transportType}
            </span>
          )}
        </div>
        <div className="mt-1.5 space-y-1 text-[10px] text-slate-300">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-slate-500">{t('toolRequest.labels.start')}</span>
            <span className="text-right">{startAddress || '—'}</span>
          </div>
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-slate-500">{t('toolRequest.labels.end')}</span>
            <span className="text-right">{endAddress || '—'}</span>
          </div>
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-slate-500">{t('toolRequest.labels.coordinates')}</span>
            <span className="text-right">
              {latitude && longitude ? `${latitude}, ${longitude}` : '—'}
            </span>
          </div>
        </div>
        <div className="mt-1.5 h-24 rounded border border-slate-700/60 bg-[radial-gradient(circle_at_top,rgba(16,185,129,0.2),transparent_60%),linear-gradient(120deg,rgba(15,23,42,0.8),rgba(30,41,59,0.9))]" />
      </div>
    </div>
  );
});
MapsRequest.displayName = 'MapsRequest';

// p1_app_make_call
export const MakeCallRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const reason = args.x_aglit_tool_reason as string | undefined;
  return (
    <BaseRequestPreview
      icon={<Phone size={12} className="text-green-400" />}
      title={t('toolRequest.makeCall')}
      reason={reason}
    >
      {args.phoneNumber && (
        <KeyValueRow
          label={t('toolRequest.labels.number')}
          value={args.phoneNumber as string}
          mono
        />
      )}
    </BaseRequestPreview>
  );
});
MakeCallRequest.displayName = 'MakeCallRequest';
