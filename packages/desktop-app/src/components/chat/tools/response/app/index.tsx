/**
 * App tool response components - Apple app integrations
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

import { BaseResponsePreview, CodeBlock } from '../../components/BaseToolPreview';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

const formatDateRange = (start?: string, end?: string) => {
  if (start && end) return `${start} - ${end}`;
  return start || end || '';
};

// p1_app_execute_applescript
export const ExecuteApplescriptResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{ result?: unknown; executionTime?: number }>(
    _meta?.result,
    _meta
  );
  return (
    <BaseResponsePreview
      icon={<Terminal size={12} className={isError ? 'text-rose-400' : 'text-purple-400'} />}
      title={t('toolResponse.appleScriptResult')}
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
        <div className="text-xs text-slate-500">
          {t('toolResponse.executedIn', { ms: result.executionTime })}
        </div>
      )}
    </BaseResponsePreview>
  );
});
ExecuteApplescriptResponse.displayName = 'ExecuteApplescriptResponse';

// p1_app_calendar
export const CalendarResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string;
  const result = extractTypedOutput<{
    events?: Array<{
      id?: string;
      title?: string;
      startDate?: string;
      endDate?: string;
      location?: string;
      calendar?: string;
    }>;
    message?: string;
    success?: boolean;
    operation?: string;
  }>(_meta?.result, _meta);
  const eventCount = Array.isArray(result?.events) ? result.events.length : 0;
  const previewEvents = Array.isArray(result?.events) ? result.events.slice(0, 3) : [];
  return (
    <BaseResponsePreview
      icon={<Calendar size={12} className={isError ? 'text-rose-400' : 'text-red-400'} />}
      title={t('toolResponse.calendarAction', { action: action || 'View' })}
      isError={isError}
    >
      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-300">
        <span className="rounded-full bg-slate-800 px-2 py-0.5">
          {result?.success ? t('toolResponse.success') : t('toolResponse.failed')}
        </span>
        {result?.operation && (
          <span className="rounded-full bg-red-500/10 px-2 py-0.5 text-red-200">
            {result.operation}
          </span>
        )}
        {eventCount > 0 && (
          <span className="rounded-full bg-slate-800 px-2 py-0.5">
            {t('toolResponse.eventCount', { count: eventCount })}
          </span>
        )}
      </div>
      {result?.message && <div className="text-[10px] text-slate-400">{result.message}</div>}
      {previewEvents.length > 0 && (
        <div className="space-y-1.5">
          {previewEvents.map((event, index) => (
            <div
              key={`${event.id || event.title || index}`}
              className="rounded border border-slate-700/60 bg-slate-900/60 p-2 text-xs text-slate-300"
            >
              <div className="font-semibold text-slate-100">
                {event.title || t('toolResponse.untitled')}
              </div>
              <div className="text-slate-400">
                {formatDateRange(event.startDate, event.endDate)}
              </div>
              {event.location && <div className="text-slate-400">{event.location}</div>}
            </div>
          ))}
        </div>
      )}
    </BaseResponsePreview>
  );
});
CalendarResponse.displayName = 'CalendarResponse';

// p1_app_reminders
export const RemindersResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string;
  const result = extractTypedOutput<{
    reminders?: Array<{ id?: string; title?: string; dueDate?: string; completed?: boolean }>;
    message?: string;
    success?: boolean;
    operation?: string;
  }>(_meta?.result, _meta);
  const reminderCount = Array.isArray(result?.reminders) ? result.reminders.length : 0;
  const previewReminders = Array.isArray(result?.reminders) ? result.reminders.slice(0, 4) : [];
  return (
    <BaseResponsePreview
      icon={<Bell size={12} className={isError ? 'text-rose-400' : 'text-orange-400'} />}
      title={t('toolResponse.remindersAction', { action: action || 'View' })}
      isError={isError}
    >
      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-300">
        <span className="rounded-full bg-slate-800 px-2 py-0.5">
          {result?.success ? t('toolResponse.success') : t('toolResponse.failed')}
        </span>
        {result?.operation && (
          <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-amber-200">
            {result.operation}
          </span>
        )}
        {reminderCount > 0 && (
          <span className="rounded-full bg-slate-800 px-2 py-0.5">
            {t('toolResponse.reminderCount', { count: reminderCount })}
          </span>
        )}
      </div>
      {result?.message && <div className="text-[10px] text-slate-400">{result.message}</div>}
      {previewReminders.length > 0 && (
        <div className="space-y-1.5">
          {previewReminders.map((reminder, index) => (
            <div
              key={`${reminder.id || reminder.title || index}`}
              className="flex items-start gap-2 rounded border border-slate-700/60 bg-slate-900/60 p-2 text-xs text-slate-300"
            >
              <div
                className={`mt-1 h-3.5 w-3.5 rounded border ${
                  reminder.completed
                    ? 'border-emerald-400/60 bg-emerald-400/20'
                    : 'border-amber-300/60 bg-amber-300/10'
                }`}
              />
              <div className="min-w-0">
                <div className="font-semibold text-slate-100">
                  {reminder.title || t('toolResponse.reminder')}
                </div>
                {reminder.dueDate && (
                  <div className="text-slate-400">
                    {t('toolResponse.due', { date: reminder.dueDate })}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </BaseResponsePreview>
  );
});
RemindersResponse.displayName = 'RemindersResponse';

// p1_app_notes
export const NotesResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string;
  const result = extractTypedOutput<{
    notes?: Array<{ id?: string; title?: string; body?: string; folder?: string }>;
    message?: string;
    success?: boolean;
    operation?: string;
  }>(_meta?.result, _meta);
  const noteCount = Array.isArray(result?.notes) ? result.notes.length : 0;
  const previewNotes = Array.isArray(result?.notes) ? result.notes.slice(0, 2) : [];
  return (
    <BaseResponsePreview
      icon={<StickyNote size={12} className={isError ? 'text-rose-400' : 'text-yellow-400'} />}
      title={t('toolResponse.notesAction', { action: action || 'View' })}
      isError={isError}
    >
      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-300">
        <span className="rounded-full bg-slate-800 px-2 py-0.5">
          {result?.success ? t('toolResponse.success') : t('toolResponse.failed')}
        </span>
        {result?.operation && (
          <span className="rounded-full bg-yellow-500/10 px-2 py-0.5 text-yellow-200">
            {result.operation}
          </span>
        )}
        {noteCount > 0 && (
          <span className="rounded-full bg-slate-800 px-2 py-0.5">
            {t('toolResponse.noteCount', { count: noteCount })}
          </span>
        )}
      </div>
      {result?.message && <div className="text-[10px] text-slate-400">{result.message}</div>}
      {previewNotes.length > 0 && (
        <div className="space-y-1.5">
          {previewNotes.map((note, index) => (
            <div
              key={`${note.id || note.title || index}`}
              className="rounded border border-yellow-400/20 bg-slate-900/70 p-2 text-xs text-slate-300"
            >
              <div className="border-l-4 border-yellow-400/70 pl-2">
                <div className="font-semibold text-slate-100">
                  {note.title || t('toolResponse.untitled')}
                </div>
                {note.folder && <div className="text-[11px] text-yellow-200">{note.folder}</div>}
                {note.body && <div className="mt-1 line-clamp-3 text-slate-300">{note.body}</div>}
              </div>
            </div>
          ))}
        </div>
      )}
    </BaseResponsePreview>
  );
});
NotesResponse.displayName = 'NotesResponse';

// p1_app_mail
export const MailResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string;
  const result = extractTypedOutput<{
    messages?: Array<{ id?: string; subject?: string; from?: string; date?: string }>;
    message?: string;
    success?: boolean;
    operation?: string;
  }>(_meta?.result, _meta);
  const messageCount = Array.isArray(result?.messages) ? result.messages.length : 0;
  const previewMessages = Array.isArray(result?.messages) ? result.messages.slice(0, 3) : [];
  return (
    <BaseResponsePreview
      icon={<Mail size={12} className={isError ? 'text-rose-400' : 'text-blue-400'} />}
      title={t('toolResponse.mailAction', { action: action || 'View' })}
      isError={isError}
    >
      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-300">
        <span className="rounded-full bg-slate-800 px-2 py-0.5">
          {result?.success ? t('toolResponse.success') : t('toolResponse.failed')}
        </span>
        {result?.operation && (
          <span className="rounded-full bg-blue-500/10 px-2 py-0.5 text-blue-200">
            {result.operation}
          </span>
        )}
        {messageCount > 0 && (
          <span className="rounded-full bg-slate-800 px-2 py-0.5">
            {t('toolResponse.messageCount', { count: messageCount })}
          </span>
        )}
      </div>
      {result?.message && <div className="text-[10px] text-slate-400">{result.message}</div>}
      {previewMessages.length > 0 && (
        <div className="space-y-1.5">
          {previewMessages.map((message, index) => (
            <div
              key={`${message.id || message.subject || index}`}
              className="rounded border border-slate-700/60 bg-slate-900/60 p-2 text-xs text-slate-300"
            >
              <div className="font-semibold text-slate-100">
                {message.subject || t('toolResponse.noSubject')}
              </div>
              {message.from && (
                <div className="text-slate-400">
                  {t('toolResponse.from', { from: message.from })}
                </div>
              )}
              {message.date && <div className="text-slate-500">{message.date}</div>}
            </div>
          ))}
        </div>
      )}
    </BaseResponsePreview>
  );
});
MailResponse.displayName = 'MailResponse';

// p1_app_messages
export const MessagesResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string;
  const result = extractTypedOutput<{
    messages?: Array<{
      id?: string;
      text?: string;
      sender?: string;
      date?: string;
      isFromMe?: boolean;
    }>;
    message?: string;
    success?: boolean;
    operation?: string;
  }>(_meta?.result, _meta);
  const previewMessages = Array.isArray(result?.messages) ? result.messages.slice(0, 3) : [];
  return (
    <BaseResponsePreview
      icon={<MessageSquare size={12} className={isError ? 'text-rose-400' : 'text-green-400'} />}
      title={t('toolResponse.messagesAction', { action: action || 'View' })}
      isError={isError}
    >
      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-300">
        <span className="rounded-full bg-slate-800 px-2 py-0.5">
          {result?.success ? t('toolResponse.success') : t('toolResponse.failed')}
        </span>
        {result?.operation && (
          <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-emerald-200">
            {result.operation}
          </span>
        )}
      </div>
      {result?.message && <div className="text-[10px] text-slate-400">{result.message}</div>}
      {previewMessages.length > 0 && (
        <div className="space-y-1.5">
          {previewMessages.map((message, index) => (
            <div
              key={`${message.id || message.text || index}`}
              className={`max-w-[85%] rounded-xl px-2 py-1.5 text-[10px] ${
                message.isFromMe
                  ? 'ml-auto rounded-br-sm bg-emerald-500/20 text-emerald-100'
                  : 'rounded-bl-sm bg-slate-800 text-slate-200'
              }`}
            >
              <div className="font-semibold text-[11px] text-slate-300">
                {message.isFromMe
                  ? t('toolResponse.you')
                  : message.sender || t('toolResponse.sender')}
              </div>
              <div>{message.text || t('toolResponse.message')}</div>
              {message.date && (
                <div className="mt-1 text-[10px] text-slate-400">{message.date}</div>
              )}
            </div>
          ))}
        </div>
      )}
    </BaseResponsePreview>
  );
});
MessagesResponse.displayName = 'MessagesResponse';

// p1_app_contacts
export const ContactsResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string;
  const result = extractTypedOutput<{
    contacts?: Array<{
      id?: string;
      firstName?: string;
      lastName?: string;
      emails?: string[];
      phones?: string[];
    }>;
    message?: string;
    success?: boolean;
    operation?: string;
  }>(_meta?.result, _meta);
  const contactCount = Array.isArray(result?.contacts) ? result.contacts.length : 0;
  const previewContacts = Array.isArray(result?.contacts) ? result.contacts.slice(0, 3) : [];
  return (
    <BaseResponsePreview
      icon={<Users size={12} className={isError ? 'text-rose-400' : 'text-cyan-400'} />}
      title={t('toolResponse.contactsAction', { action: action || 'View' })}
      isError={isError}
    >
      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-300">
        <span className="rounded-full bg-slate-800 px-2 py-0.5">
          {result?.success ? t('toolResponse.success') : t('toolResponse.failed')}
        </span>
        {result?.operation && (
          <span className="rounded-full bg-cyan-500/10 px-2 py-0.5 text-cyan-200">
            {result.operation}
          </span>
        )}
        {contactCount > 0 && (
          <span className="rounded-full bg-slate-800 px-2 py-0.5">
            {t('toolResponse.contactCount', { count: contactCount })}
          </span>
        )}
      </div>
      {result?.message && <div className="text-[10px] text-slate-400">{result.message}</div>}
      {previewContacts.length > 0 && (
        <div className="space-y-1.5">
          {previewContacts.map((contact, index) => {
            const name = [contact.firstName, contact.lastName].filter(Boolean).join(' ');
            const initials = name ? name.slice(0, 2).toUpperCase() : 'CT';
            const email = contact.emails?.[0];
            const phone = contact.phones?.[0];
            return (
              <div
                key={`${contact.id || name || index}`}
                className="flex items-center gap-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-2 text-xs text-slate-300"
              >
                <div className="flex h-7 w-7 items-center justify-center rounded-full bg-cyan-500/15 text-xs font-semibold text-cyan-100">
                  {initials}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-slate-100">
                    {name || t('toolResponse.contact')}
                  </div>
                  <div className="text-slate-400">
                    {[email, phone].filter(Boolean).join(' • ') || t('toolResponse.noDetails')}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </BaseResponsePreview>
  );
});
ContactsResponse.displayName = 'ContactsResponse';

// p1_app_photos
export const PhotosResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string;
  const result = extractTypedOutput<{
    albums?: Array<{ id?: string; name?: string; photoCount?: number }>;
    photos?: Array<{
      id?: string;
      filename?: string;
      date?: string;
      width?: number;
      height?: number;
    }>;
    message?: string;
    success?: boolean;
    operation?: string;
  }>(_meta?.result, _meta);
  const photoCount = Array.isArray(result?.photos) ? result.photos.length : 0;
  const albumCount = Array.isArray(result?.albums) ? result.albums.length : 0;
  const previewAlbums = Array.isArray(result?.albums) ? result.albums.slice(0, 4) : [];
  const previewPhotos = Array.isArray(result?.photos) ? result.photos.slice(0, 4) : [];
  return (
    <BaseResponsePreview
      icon={<Image size={12} className={isError ? 'text-rose-400' : 'text-pink-400'} />}
      title={t('toolResponse.photosAction', { action: action || 'View' })}
      isError={isError}
    >
      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-300">
        <span className="rounded-full bg-slate-800 px-2 py-0.5">
          {result?.success ? t('toolResponse.success') : t('toolResponse.failed')}
        </span>
        {result?.operation && (
          <span className="rounded-full bg-pink-500/10 px-2 py-0.5 text-pink-200">
            {result.operation}
          </span>
        )}
        {albumCount > 0 && (
          <span className="rounded-full bg-slate-800 px-2 py-0.5">
            {t('toolResponse.albumCount', { count: albumCount })}
          </span>
        )}
        {photoCount > 0 && (
          <span className="rounded-full bg-slate-800 px-2 py-0.5">
            {t('toolResponse.photoCount', { count: photoCount })}
          </span>
        )}
      </div>
      {result?.message && <div className="text-[10px] text-slate-400">{result.message}</div>}
      {previewAlbums.length > 0 && (
        <div className="grid gap-1.5 text-[10px] text-slate-300 sm:grid-cols-2">
          {previewAlbums.map((album, index) => (
            <div
              key={`${album.id || album.name || index}`}
              className="rounded border border-slate-700/60 bg-slate-900/60 p-2"
            >
              <div className="font-semibold text-slate-100">
                {album.name || t('toolResponse.album')}
              </div>
              <div className="text-slate-400">
                {t('toolResponse.photoCount', { count: album.photoCount ?? 0 })}
              </div>
            </div>
          ))}
        </div>
      )}
      {previewPhotos.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {previewPhotos.map((photo, index) => (
            <div
              key={`${photo.id || photo.filename || index}`}
              className="aspect-[4/3] rounded border border-slate-700/60 bg-gradient-to-br from-pink-500/20 via-slate-900/70 to-slate-950/80 p-2 text-[11px] text-slate-300"
            >
              <div className="font-semibold text-slate-100">
                {photo.filename || t('toolResponse.photo')}
              </div>
              {photo.date && <div className="text-slate-400">{photo.date}</div>}
            </div>
          ))}
        </div>
      )}
    </BaseResponsePreview>
  );
});
PhotosResponse.displayName = 'PhotosResponse';

// p1_app_maps (LEGACY - no schema exists, kept for reference)
export const MapsResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string;
  const result = extractTypedOutput<{
    results?: Array<{
      name?: string;
      address?: string;
      latitude?: number;
      longitude?: number;
    }>;
    directions?: { distance?: string; duration?: string; steps?: string[] };
    message?: string;
    success?: boolean;
    operation?: string;
  }>(_meta?.result, _meta);
  const previewResults = Array.isArray(result?.results) ? result.results.slice(0, 3) : [];
  return (
    <BaseResponsePreview
      icon={<MapPin size={12} className={isError ? 'text-rose-400' : 'text-green-500'} />}
      title={t('toolResponse.mapsAction', { action: action || 'Search' })}
      isError={isError}
    >
      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-300">
        <span className="rounded-full bg-slate-800 px-2 py-0.5">
          {result?.success ? t('toolResponse.success') : t('toolResponse.failed')}
        </span>
        {result?.operation && (
          <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-emerald-200">
            {result.operation}
          </span>
        )}
        {result?.directions?.distance && (
          <span className="rounded-full bg-slate-800 px-2 py-0.5">
            {result.directions.distance}
          </span>
        )}
        {result?.directions?.duration && (
          <span className="rounded-full bg-slate-800 px-2 py-0.5">
            {result.directions.duration}
          </span>
        )}
      </div>
      {result?.message && <div className="text-[10px] text-slate-400">{result.message}</div>}
      {previewResults.length > 0 && (
        <div className="space-y-1.5">
          {previewResults.map((item, index) => (
            <div
              key={`${item.name || item.address || index}`}
              className="rounded border border-slate-700/60 bg-slate-900/60 p-2 text-xs text-slate-300"
            >
              <div className="font-semibold text-slate-100">
                {item.name || t('toolResponse.result')}
              </div>
              {item.address && <div className="text-slate-400">{item.address}</div>}
              {item.latitude !== undefined && item.longitude !== undefined && (
                <div className="text-[11px] text-slate-500">
                  {item.latitude.toFixed(4)}, {item.longitude.toFixed(4)}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {result?.directions?.steps && result.directions.steps.length > 0 && (
        <div className="rounded border border-emerald-500/20 bg-slate-900/70 p-2 text-xs text-slate-300">
          <div className="mb-1 font-semibold text-emerald-100">{t('toolResponse.directions')}</div>
          <ol className="space-y-1">
            {result.directions.steps.slice(0, 4).map((step, index) => (
              <li key={`${step}-${index}`} className="text-slate-300">
                {index + 1}. {step}
              </li>
            ))}
            {result.directions.steps.length > 4 && (
              <li className="text-slate-500">
                {t('toolResponse.more', { count: result.directions.steps.length - 4 })}
              </li>
            )}
          </ol>
        </div>
      )}
    </BaseResponsePreview>
  );
});
MapsResponse.displayName = 'MapsResponse';

// p1_app_make_call
export const MakeCallResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{ success?: boolean; message?: string }>(_meta?.result, _meta);
  return (
    <BaseResponsePreview
      icon={<Phone size={12} className={isError ? 'text-rose-400' : 'text-green-400'} />}
      title={t('toolResponse.makeCall')}
      isError={isError}
    >
      {result?.message && <div className="text-[10px] text-slate-400">{result.message}</div>}
    </BaseResponsePreview>
  );
});
MakeCallResponse.displayName = 'MakeCallResponse';
