import type { TaskSummary } from '../types/mobileApp';

const WEEKDAY_LABELS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

const formatTimeOfDay = (timeOfDay: unknown): string => {
  if (typeof timeOfDay !== 'string' || !/^\d{2}:\d{2}$/.test(timeOfDay)) {
    return 'scheduled time';
  }
  const [hoursText, minutesText] = timeOfDay.split(':');
  const hours = Number.parseInt(hoursText, 10);
  const minutes = Number.parseInt(minutesText, 10);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) {
    return timeOfDay;
  }

  const value = new Date();
  value.setHours(hours, minutes, 0, 0);
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    ...(minutes === 0 ? {} : { minute: '2-digit' }),
  }).format(value);
};

const formatDateLabel = (dateText: unknown): string | null => {
  if (typeof dateText !== 'string' || dateText.trim().length === 0) {
    return null;
  }
  const date = new Date(`${dateText}T00:00:00`);
  if (Number.isNaN(date.getTime())) {
    return dateText.trim();
  }
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
  }).format(date);
};

const readFirstTriggerValue = (...values: unknown[]): string | null => {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
    if (Array.isArray(value)) {
      const match = value.find(entry => typeof entry === 'string' && entry.trim().length > 0);
      if (typeof match === 'string') {
        return match.trim();
      }
    }
  }
  return null;
};

export const formatMobileTaskTriggerHint = (task: TaskSummary): string => {
  const triggers = Array.isArray(task.trigger) ? task.trigger : [];
  if (triggers.length === 0) {
    return 'Runs when you tap this card.';
  }

  const emailTrigger = triggers.find(trigger => trigger?.type === 'email');
  if (emailTrigger) {
    const routedMailbox = readFirstTriggerValue(
      emailTrigger.mailbox,
      emailTrigger.to,
      emailTrigger.allowedToEmailPatterns
    );
    if (routedMailbox) {
      return `Runs when you email ${routedMailbox}.`;
    }
    const sender = readFirstTriggerValue(emailTrigger.from, emailTrigger.allowedFromEmailPatterns);
    if (sender) {
      return `Runs when ${sender} emails you.`;
    }
    if (
      typeof emailTrigger.subjectIncludes === 'string' &&
      emailTrigger.subjectIncludes.trim().length > 0
    ) {
      return `Runs when an email subject includes "${emailTrigger.subjectIncludes.trim()}".`;
    }
    return 'Runs when an email arrives.';
  }

  const timeTrigger = triggers.find(trigger => trigger?.type === 'time');
  if (timeTrigger) {
    const timeLabel = formatTimeOfDay(timeTrigger.timeOfDay);
    const catchUpLabel = timeTrigger.runOnNextAvailability === true ? ' + catch up on wake' : '';
    switch (timeTrigger.frequency) {
      case 'once': {
        const dateLabel = formatDateLabel(timeTrigger.startDate);
        return dateLabel
          ? `Runs once on ${dateLabel} at ${timeLabel}${catchUpLabel}.`
          : `Runs once at ${timeLabel}${catchUpLabel}.`;
      }
      case 'hourly':
        return `Runs hourly${catchUpLabel}.`;
      case 'daily':
        return `Runs daily at ${timeLabel}${catchUpLabel}.`;
      case 'weekly': {
        const dayLabel =
          Array.isArray(timeTrigger.daysOfWeek) && timeTrigger.daysOfWeek.length > 0
            ? timeTrigger.daysOfWeek
                .filter(day => Number.isInteger(day) && day >= 0 && day <= 6)
                .map(day => WEEKDAY_LABELS[day as keyof typeof WEEKDAY_LABELS])
                .join(', ')
            : '';
        return dayLabel
          ? `Runs at ${timeLabel} on ${dayLabel}${catchUpLabel}.`
          : `Runs weekly at ${timeLabel}${catchUpLabel}.`;
      }
      case 'monthly':
        return `Runs monthly at ${timeLabel}${catchUpLabel}.`;
      case 'custom':
        return timeTrigger.cronExpression?.trim()
          ? `Runs on cron ${timeTrigger.cronExpression.trim()}${catchUpLabel}.`
          : `Runs on a custom schedule${catchUpLabel}.`;
      default:
        return `Runs on a schedule${catchUpLabel}.`;
    }
  }

  const webhookTrigger = triggers.find(trigger => trigger?.type === 'webhook');
  if (webhookTrigger?.eventType?.trim()) {
    return `Runs when ${webhookTrigger.eventType.trim()} fires.`;
  }

  return 'Runs when you tap this card.';
};
