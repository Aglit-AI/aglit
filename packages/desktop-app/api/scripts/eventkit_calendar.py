#!/usr/bin/env python3
"""EventKit and Contacts bridge for calendar and contacts integration."""

import argparse
import datetime as _dt
import json
import os
import re
import sys
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

try:
    import objc  # type: ignore
    from Foundation import NSDate  # type: ignore
    from EventKit import (  # type: ignore
        EKAuthorizationStatusAuthorized,
        EKAuthorizationStatusDenied,
        EKAuthorizationStatusNotDetermined,
        EKAuthorizationStatusRestricted,
        EKEntityTypeEvent,
        EKEntityTypeReminder,
        EKEventStore,
    )
    from Contacts import (  # type: ignore
        CNContactStore,
        CNEntityType,
        CNAuthorizationStatusAuthorized,
        CNAuthorizationStatusDenied,
        CNAuthorizationStatusNotDetermined,
        CNAuthorizationStatusRestricted,
        CNContactFetchRequest,
        CNContactGivenNameKey,
        CNContactFamilyNameKey,
        CNContactPhoneNumbersKey,
        CNContactEmailAddressesKey,
        CNContactPostalAddressesKey,
        CNContactOrganizationNameKey,
        CNContactJobTitleKey,
        CNContactNoteKey,
        CNContactImageDataKey,
    )
except ModuleNotFoundError as exc:  # pragma: no cover - import-time guard
    sys.stdout.write(json.dumps({
        "error": (
            "PyObjC / EventKit / Contacts bindings are required (install with `pip install pyobjc-framework-EventKit pyobjc-framework-Contacts`). "
            f"Import failure: {exc}"
        ),
        "error_code": "PYOBJC_MISSING"
    }))
    sys.stdout.flush()
    sys.exit(1)


DEFAULT_START = _dt.datetime(1970, 1, 1, tzinfo=_dt.timezone.utc)
DEFAULT_END = _dt.datetime(2100, 1, 1, tzinfo=_dt.timezone.utc)

CONTACT_KEYS: List[str] = [
    CNContactGivenNameKey,
    CNContactFamilyNameKey,
    CNContactPhoneNumbersKey,
    CNContactEmailAddressesKey,
    CNContactPostalAddressesKey,
    CNContactOrganizationNameKey,
    CNContactJobTitleKey,
    CNContactNoteKey,
]


def _datetime_to_nsdate(value: _dt.datetime) -> NSDate:
    if value.tzinfo is None:
        value = value.replace(tzinfo=_dt.timezone.utc)
    return NSDate.dateWithTimeIntervalSince1970_(value.timestamp())


def _nsdate_to_datetime(value: NSDate) -> _dt.datetime:
    return _dt.datetime.fromtimestamp(value.timeIntervalSince1970(), tz=_dt.timezone.utc)


def _escape_text(value: str) -> str:
    return (
        value.replace("\\", "\\\\")
        .replace("\n", "\\n")
        .replace("\r", "")
        .replace(";", "\\;")
        .replace(",", "\\,")
    )


def _sanitize_filename(value: str) -> str:
    sanitized = re.sub(r"[^A-Za-z0-9-_]+", "_", value).strip("_")
    return sanitized or "calendar"


def _request_access(store: EKEventStore, timeout: float = 30.0) -> bool:
    status = EKEventStore.authorizationStatusForEntityType_(EKEntityTypeEvent)
    if status == EKAuthorizationStatusAuthorized:
        return True
    if status in {EKAuthorizationStatusDenied, EKAuthorizationStatusRestricted}:
        return False

    finished = threading.Event()
    result = {"granted": False}

    def completion(granted: bool, error: object) -> None:  # type: ignore[override]
        result["granted"] = bool(granted)
        finished.set()

    store.requestAccessToEntityType_completion_(EKEntityTypeEvent, completion)  # type: ignore[attr-defined]

    waited = 0.0
    step = 0.05
    while not finished.is_set() and waited < timeout:
        time.sleep(step)
        waited += step

    return result["granted"]


def _request_reminders_access(store: EKEventStore, timeout: float = 30.0) -> bool:
    """Request access to Reminders with the same pattern as calendars"""
    status = EKEventStore.authorizationStatusForEntityType_(EKEntityTypeReminder)
    if status == EKAuthorizationStatusAuthorized:
        return True
    if status in {EKAuthorizationStatusDenied, EKAuthorizationStatusRestricted}:
        return False

    finished = threading.Event()
    result = {"granted": False}

    def completion(granted: bool, error: object) -> None:  # type: ignore[override]
        result["granted"] = bool(granted)
        finished.set()

    store.requestAccessToEntityType_completion_(EKEntityTypeReminder, completion)  # type: ignore[attr-defined]

    waited = 0.0
    step = 0.05
    while not finished.is_set() and waited < timeout:
        time.sleep(step)
        waited += step

    return result["granted"]


def _collect_calendars(store: EKEventStore, name_filters: Optional[List[str]]) -> Tuple[List[object], List[str]]:
    calendars = store.calendarsForEntityType_(EKEntityTypeEvent)
    missing: List[str] = []

    if not name_filters:
        return list(calendars), missing

    lower_filters = [name.lower() for name in name_filters]
    matched = []
    remaining = set(lower_filters)

    for cal in calendars:
        title = str(cal.title())
        lower = title.lower()
        if lower in remaining:
            matched.append(cal)
            remaining.discard(lower)
        elif any(lower == candidate or lower.endswith("/" + candidate) for candidate in remaining):
            matched.append(cal)
            remaining = {item for item in remaining if item != lower}

    missing.extend([original for original in name_filters if original.lower() in remaining])
    return matched, missing


def _format_datetime(dt: _dt.datetime, all_day: bool) -> Tuple[str, Optional[str], bool]:
    if all_day:
        dt_date = dt.astimezone(_dt.timezone.utc).date()
        return dt_date.strftime("%Y%m%d"), "VALUE=DATE", False

    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=_dt.timezone.utc)

    offset = dt.utcoffset()
    if offset == _dt.timedelta(0):
        return dt.astimezone(_dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ"), None, True

    local = dt.astimezone()
    tzname = local.tzname() or "UTC"
    return local.strftime("%Y%m%dT%H%M%S"), f"TZID={tzname}", False


def _build_ics_event(event, now_utc: _dt.datetime) -> List[str]:
    title = _escape_text(str(event.title() or ""))
    location = _escape_text(str(event.location() or ""))
    notes = _escape_text(str(event.notes() or ""))

    url = event.URL()
    url_string = _escape_text(str(url.absoluteString())) if url else ""

    identifier = _escape_text(str(event.calendarItemIdentifier() or event.eventIdentifier() or ""))

    start_dt = _nsdate_to_datetime(event.startDate())
    end_dt = _nsdate_to_datetime(event.endDate())
    all_day = bool(event.isAllDay())

    dtstamp = now_utc.strftime("%Y%m%dT%H%M%SZ")
    dtstart_value, dtstart_param, dtstart_utc = _format_datetime(start_dt, all_day)
    dtend_value, dtend_param, dtend_utc = _format_datetime(end_dt, all_day)

    lines = ["BEGIN:VEVENT"]
    if identifier:
        lines.append(f"UID:{identifier}")
    lines.append(f"DTSTAMP:{dtstamp}")

    if dtstart_param:
        lines.append(f"DTSTART;{dtstart_param}:{dtstart_value}")
    else:
        lines.append(f"DTSTART:{dtstart_value}")

    if dtend_param:
        lines.append(f"DTEND;{dtend_param}:{dtend_value}")
    else:
        lines.append(f"DTEND:{dtend_value}")

    if title:
        lines.append(f"SUMMARY:{title}")
    if location:
        lines.append(f"LOCATION:{location}")
    if notes:
        lines.append(f"DESCRIPTION:{notes}")
    if url_string:
        lines.append(f"URL:{url_string}")

    lines.append("END:VEVENT")
    return lines


def export_calendars(store: EKEventStore, calendars: List[object], output_dir: str, start: _dt.datetime, end: _dt.datetime) -> List[Dict[str, object]]:
    os.makedirs(output_dir, exist_ok=True)
    results: List[Dict[str, object]] = []
    now_utc = _dt.datetime.now(tz=_dt.timezone.utc)

    start_nsdate = _datetime_to_nsdate(start)
    end_nsdate = _datetime_to_nsdate(end)

    for calendar in calendars:
        title = str(calendar.title())
        filename = _sanitize_filename(title) + ".ics"
        export_path = os.path.join(output_dir, filename)

        predicate = store.predicateForEventsWithStartDate_endDate_calendars_(start_nsdate, end_nsdate, [calendar])
        events = store.eventsMatchingPredicate_(predicate) or []
        events = sorted(events, key=lambda ev: ev.startDate())

        lines = [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//Aglit AI//EventKit Export 1.0//EN",
            f"X-WR-CALNAME:{_escape_text(title)}",
        ]

        source = calendar.source()
        if source is not None and hasattr(source, "title"):
            source_title = str(source.title() or "")
            if source_title:
                lines.append(f"X-WR-CALDESC:{_escape_text(source_title)}")
        else:
            source_title = ""

        for event in events:
            lines.extend(_build_ics_event(event, now_utc))

        lines.append("END:VCALENDAR")

        with open(export_path, "w", encoding="utf-8") as handle:
            handle.write("\r\n".join(lines) + "\r\n")

        results.append(
            {
                "name": title,
                "path": os.path.abspath(export_path),
                "event_count": len(events),
                "source": source_title,
            }
        )

    return results


def list_events(store: EKEventStore, calendars: List[object], start: _dt.datetime, end: _dt.datetime, limit: Optional[int]) -> List[Dict[str, object]]:
    start_nsdate = _datetime_to_nsdate(start)
    end_nsdate = _datetime_to_nsdate(end)

    results: List[Dict[str, object]] = []

    for calendar in calendars:
        predicate = store.predicateForEventsWithStartDate_endDate_calendars_(start_nsdate, end_nsdate, [calendar])
        events = store.eventsMatchingPredicate_(predicate) or []
        for event in events:
            start_dt = _nsdate_to_datetime(event.startDate())
            end_dt = _nsdate_to_datetime(event.endDate())
            timezone = None
            tz = event.timeZone()
            if tz is not None and hasattr(tz, "name"):
                timezone = str(tz.name())

            url = event.URL()
            url_string = str(url.absoluteString()) if url else ""

            results.append(
                {
                    "title": str(event.title() or ""),
                    "calendar": str(calendar.title() or ""),
                    "start": start_dt.isoformat(),
                    "end": end_dt.isoformat(),
                    "location": str(event.location() or ""),
                    "notes": str(event.notes() or ""),
                    "url": url_string,
                    "allDay": bool(event.isAllDay()),
                    "timezone": timezone,
                }
            )

    results.sort(key=lambda item: item["start"])

    if limit is not None and limit > 0:
        results = results[:limit]

    return results


def parse_datetime(value: Optional[str], default: _dt.datetime) -> _dt.datetime:
    if not value:
        return default
    try:
        dt = _dt.datetime.fromisoformat(value)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=_dt.timezone.utc)
        return dt
    except ValueError:
        raise ValueError(f"Invalid datetime value: {value}")


def create_event(store: EKEventStore, calendar, title: str, start: _dt.datetime, end: _dt.datetime,
                all_day: bool = False, location: str = "", notes: str = "",
                alarm_minutes: Optional[int] = None) -> Dict[str, object]:
    """Create a new calendar event"""
    from EventKit import EKEvent, EKAlarm  # type: ignore

    event = EKEvent.eventWithEventStore_(store)
    event.setTitle_(title)
    event.setStartDate_(_datetime_to_nsdate(start))
    event.setEndDate_(_datetime_to_nsdate(end))
    event.setAllDay_(all_day)
    event.setCalendar_(calendar)

    if location:
        event.setLocation_(location)
    if notes:
        event.setNotes_(notes)

    # Add alarm if requested
    if alarm_minutes is not None and alarm_minutes > 0:
        alarm = EKAlarm.alarmWithRelativeOffset_(-alarm_minutes * 60)  # negative for "before"
        event.addAlarm_(alarm)

    # Save the event
    error = None
    success = store.saveEvent_span_error_(event, 0, error)  # 0 = this event only

    if not success:
        error_msg = str(error) if error else "Unknown error"
        raise RuntimeError(f"Failed to save event: {error_msg}")

    return {
        "title": str(event.title() or ""),
        "calendar": str(calendar.title() or ""),
        "start": _nsdate_to_datetime(event.startDate()).isoformat(),
        "end": _nsdate_to_datetime(event.endDate()).isoformat(),
        "location": str(event.location() or ""),
        "notes": str(event.notes() or ""),
        "allDay": bool(event.isAllDay()),
        "event_id": str(event.eventIdentifier() or "")
    }


def create_reminder(store: EKEventStore, list_name: Optional[str], title: str,
                   due_date: Optional[_dt.datetime] = None, notes: str = "",
                   priority: int = 0, alarm_minutes: Optional[int] = None) -> Dict[str, object]:
    """Create a new reminder in the specified list (or default list if None)"""
    from EventKit import EKReminder, EKAlarm  # type: ignore

    reminder = EKReminder.reminderWithEventStore_(store)
    reminder.setTitle_(title)

    # Get reminder lists (calendars of type reminder)
    reminder_lists = store.calendarsForEntityType_(EKEntityTypeReminder)

    # Find the target list
    target_list = None
    if list_name:
        # Search for list by name (case-insensitive)
        list_name_lower = list_name.lower()
        for reminder_list in reminder_lists:
            if str(reminder_list.title()).lower() == list_name_lower:
                target_list = reminder_list
                break

        if not target_list:
            # If exact match not found, try default list
            default_list = store.defaultCalendarForNewReminders()
            if default_list:
                target_list = default_list
    else:
        # Use default list
        target_list = store.defaultCalendarForNewReminders()

    if not target_list:
        raise RuntimeError("No reminder list available. Please create a list in the Reminders app first.")

    reminder.setCalendar_(target_list)

    if notes:
        reminder.setNotes_(notes)

    # Set priority (0 = None, 1 = High, 5 = Medium, 9 = Low)
    if priority in [0, 1, 5, 9]:
        reminder.setPriority_(priority)

    # Set due date if provided
    if due_date:
        try:
            from Foundation import NSCalendar, NSDateComponents  # type: ignore
            calendar = NSCalendar.currentCalendar()
            units = 0x7FFF  # All calendar units
            due_date_components = calendar.components_fromDate_(units, _datetime_to_nsdate(due_date))
            reminder.setDueDateComponents_(due_date_components)
        except Exception as e:
            print(f"Warning: Could not set due date: {e}", file=sys.stderr)

    # Add alarm if requested
    if alarm_minutes is not None and alarm_minutes > 0 and due_date is not None:
        alarm = EKAlarm.alarmWithRelativeOffset_(-alarm_minutes * 60)  # negative for "before"
        reminder.addAlarm_(alarm)

    # Save the reminder
    error = None
    success = store.saveReminder_commit_error_(reminder, True, error)

    if not success:
        error_msg = str(error) if error else "Unknown error"
        raise RuntimeError(f"Failed to save reminder: {error_msg}")

    result = {
        "title": str(reminder.title() or ""),
        "list": str(target_list.title() or ""),
        "notes": str(reminder.notes() or ""),
        "priority": int(reminder.priority()),
        "completed": bool(reminder.isCompleted()),
        "reminder_id": str(reminder.calendarItemIdentifier() or "")
    }

    # Add due date to result if it was set
    if due_date:
        result["due_date"] = due_date.isoformat()

    return result


def _request_contacts_access(store: CNContactStore, timeout: float = 30.0) -> bool:
    """Request access to Contacts"""
    status = CNContactStore.authorizationStatusForEntityType_(0)  # 0 = CNEntityTypeContacts
    if status == CNAuthorizationStatusAuthorized:
        return True
    if status in {CNAuthorizationStatusDenied, CNAuthorizationStatusRestricted}:
        return False

    finished = threading.Event()
    result = {"granted": False}

    def completion(granted: bool, error: object) -> None:  # type: ignore[override]
        result["granted"] = bool(granted)
        finished.set()

    store.requestAccessForEntityType_completionHandler_(0, completion)  # type: ignore[attr-defined]

    waited = 0.0
    step = 0.05
    while not finished.is_set() and waited < timeout:
        time.sleep(step)
        waited += step

    return result["granted"]


def _format_phone_numbers(phone_numbers) -> List[Dict[str, str]]:
    phones: List[Dict[str, str]] = []
    if phone_numbers:
        for phone in phone_numbers:
            label = str(phone.label() or "other").replace("_$!<", "").replace(">!$_", "")
            phones.append({
                "label": label,
                "number": str(phone.value().stringValue() or "")
            })
    return phones


def _format_email_addresses(email_addresses) -> List[Dict[str, str]]:
    emails: List[Dict[str, str]] = []
    if email_addresses:
        for email in email_addresses:
            label = str(email.label() or "other").replace("_$!<", "").replace(">!$_", "")
            emails.append({
                "label": label,
                "address": str(email.value() or "")
            })
    return emails


def _format_postal_addresses(postal_addresses) -> List[Dict[str, str]]:
    addresses: List[Dict[str, str]] = []
    if postal_addresses:
        for addr in postal_addresses:
            label = str(addr.label() or "other").replace("_$!<", "").replace(">!$_", "")
            value = addr.value()
            addresses.append({
                "label": label,
                "street": str(value.street() or ""),
                "city": str(value.city() or ""),
                "state": str(value.state() or ""),
                "postalCode": str(value.postalCode() or ""),
                "country": str(value.country() or "")
            })
    return addresses


def _contact_to_dict(contact) -> Dict[str, object]:
    note = ""
    try:
        note = str(contact.note() or "")
    except Exception:  # pragma: no cover - defensive
        note = ""

    return {
        "identifier": str(contact.identifier() or ""),
        "givenName": str(contact.givenName() or ""),
        "familyName": str(contact.familyName() or ""),
        "organizationName": str(contact.organizationName() or ""),
        "jobTitle": str(contact.jobTitle() or ""),
        "phoneNumbers": _format_phone_numbers(contact.phoneNumbers()),
        "emailAddresses": _format_email_addresses(contact.emailAddresses()),
        "postalAddresses": _format_postal_addresses(contact.postalAddresses()),
        "note": note
    }


def search_contacts(store: CNContactStore, query: Optional[str] = None, limit: Optional[int] = None) -> List[Dict[str, object]]:
    """Search contacts by name, email, or phone"""
    contacts_list = []

    # Create fetch request
    fetch_request = CNContactFetchRequest.alloc().initWithKeysToFetch_(CONTACT_KEYS)

    # Fetch all contacts
    error = None
    success = store.enumerateContactsWithFetchRequest_error_usingBlock_(
        fetch_request,
        error,
        lambda contact, stop: contacts_list.append(contact)
    )

    if not success:
        raise RuntimeError(f"Failed to fetch contacts: {error}")

    # Filter contacts if query provided
    if query:
        query_lower = query.lower()
        filtered = []
        for contact in contacts_list:
            # Check name
            given_name = str(contact.givenName() or "").lower()
            family_name = str(contact.familyName() or "").lower()
            full_name = f"{given_name} {family_name}".strip()

            if query_lower in full_name:
                filtered.append(contact)
                continue

            # Check phone numbers
            phone_numbers = contact.phoneNumbers()
            if phone_numbers:
                for phone in phone_numbers:
                    phone_value = str(phone.value().stringValue() or "")
                    if query_lower in phone_value.lower():
                        filtered.append(contact)
                        break
                else:
                    # Check emails
                    emails = contact.emailAddresses()
                    if emails:
                        for email in emails:
                            email_value = str(email.value() or "").lower()
                            if query_lower in email_value:
                                filtered.append(contact)
                                break

        contacts_list = filtered

    # Apply limit
    if limit and limit > 0:
        contacts_list = contacts_list[:limit]

    # Convert to dict format
    results = []
    for contact in contacts_list:
        results.append(_contact_to_dict(contact))

    return results


def main() -> int:
    parser = argparse.ArgumentParser(description="EventKit calendar and Contacts bridge")
    subparsers = parser.add_subparsers(dest="mode", required=True)

    export_parser = subparsers.add_parser("export", help="Export calendars to ICS files")
    export_parser.add_argument("--calendar", action="append", dest="calendars")
    export_parser.add_argument("--output-dir", required=True)
    export_parser.add_argument("--start")
    export_parser.add_argument("--end")

    list_parser = subparsers.add_parser("list", help="List events for a time range")
    list_parser.add_argument("--calendar", action="append", dest="calendars")
    list_parser.add_argument("--start")
    list_parser.add_argument("--end")
    list_parser.add_argument("--limit", type=int)

    create_parser = subparsers.add_parser("create", help="Create a new calendar event")
    create_parser.add_argument("--calendar", dest="calendar")
    create_parser.add_argument("--title", required=True)
    create_parser.add_argument("--start", required=True)
    create_parser.add_argument("--end", required=True)
    create_parser.add_argument("--all-day", action="store_true")
    create_parser.add_argument("--location", default="")
    create_parser.add_argument("--notes", default="")
    create_parser.add_argument("--alarm-minutes", type=int)

    reminder_parser = subparsers.add_parser("create-reminder", help="Create a new reminder")
    reminder_parser.add_argument("--list", dest="list_name", help="Reminder list name (uses default if not specified)")
    reminder_parser.add_argument("--title", required=True, help="Reminder title")
    reminder_parser.add_argument("--due-date", dest="due_date", help="Due date (ISO format)")
    reminder_parser.add_argument("--notes", default="", help="Reminder notes")
    reminder_parser.add_argument("--priority", type=int, default=0, choices=[0, 1, 5, 9], help="Priority: 0=None, 1=High, 5=Medium, 9=Low")
    reminder_parser.add_argument("--alarm-minutes", type=int, dest="alarm_minutes", help="Alarm before due date (minutes)")

    contacts_parser = subparsers.add_parser("contacts", help="Search contacts")
    contacts_parser.add_argument("--query", help="Search query (name, email, or phone)")
    contacts_parser.add_argument("--limit", type=int, help="Maximum number of results")
    contacts_parser.add_argument("--me", action="store_true", help="Return only the current user's contact card")

    args = parser.parse_args()

    # Handle contacts mode separately (uses CNContactStore instead of EKEventStore)
    if args.mode == "contacts":
        contact_store = CNContactStore.alloc().init()
        if not _request_contacts_access(contact_store):
            raise PermissionError("Contacts access was not granted. Please allow access to Contacts data.")

        if getattr(args, "me", False):
            me_contact = None
            try:
                me_contact, error = contact_store.unifiedMeContactWithKeysToFetch_error_(CONTACT_KEYS, None)
                if error:
                    raise RuntimeError(str(error))
            except Exception as exc:  # pragma: no cover - defensive
                result = {"contacts": [], "count": 0, "error": str(exc)}
            else:
                if me_contact is None:
                    result = {"contacts": [], "count": 0}
                else:
                    payload = _contact_to_dict(me_contact)
                    result = {"contacts": [payload], "count": 1, "is_me": True}
        else:
            contacts_results = search_contacts(contact_store, args.query, args.limit)
            result = {"contacts": contacts_results, "count": len(contacts_results)}

        sys.stdout.write(json.dumps(result, ensure_ascii=False))
        sys.stdout.flush()
        return 0

    # Reminder or Calendar modes (use EKEventStore)
    store = EKEventStore.alloc().init()

    # Request appropriate access based on mode
    if args.mode == "create-reminder":
        if not _request_reminders_access(store):
            raise PermissionError("Reminders access was not granted. Please allow access to Reminders data.")
    else:
        if not _request_access(store):
            raise PermissionError("Calendar access was not granted. Please allow access to Calendar data.")

    if args.mode == "create-reminder":
        # Create reminder mode
        due_date = parse_datetime(args.due_date, None) if args.due_date else None

        reminder_data = create_reminder(
            store,
            args.list_name,
            args.title,
            due_date=due_date,
            notes=args.notes,
            priority=args.priority,
            alarm_minutes=args.alarm_minutes
        )

        result = {
            "reminder": reminder_data,
            "list_used": args.list_name if args.list_name else reminder_data.get("list", "default")
        }
    elif args.mode == "create":
        # Create event mode
        calendar_filter = [args.calendar] if args.calendar else None
        calendars, missing = _collect_calendars(store, calendar_filter)

        if len(calendars) == 0:
            if calendar_filter:
                raise ValueError(f"Calendar not found: {args.calendar}")
            else:
                raise ValueError("No calendars available")

        calendar = calendars[0]  # Use first matched calendar

        start = parse_datetime(args.start, None)
        end = parse_datetime(args.end, None)

        if start is None:
            raise ValueError("Invalid start datetime")
        if end is None:
            raise ValueError("Invalid end datetime")
        if start >= end:
            raise ValueError("Start datetime must be before end datetime")

        event_data = create_event(
            store,
            calendar,
            args.title,
            start,
            end,
            all_day=args.all_day,
            location=args.location,
            notes=args.notes,
            alarm_minutes=args.alarm_minutes
        )

        result = {
            "event": event_data,
            "calendar_used": args.calendar if args.calendar else str(calendar.title())
        }
    else:
        # Export/list modes
        calendars, missing = _collect_calendars(store, args.calendars if getattr(args, "calendars", None) else None)

        start = parse_datetime(getattr(args, "start", None), DEFAULT_START)
        end = parse_datetime(getattr(args, "end", None), DEFAULT_END)

        if start >= end:
            raise ValueError("Start datetime must be before end datetime")

        if args.mode == "export":
            exported = export_calendars(store, calendars, args.output_dir, start, end)
            result = {"exported": exported, "missing": missing}
        else:
            events = list_events(store, calendars, start, end, args.limit)
            result = {"events": events, "missing": missing}

    sys.stdout.write(json.dumps(result, ensure_ascii=False))
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:  # noqa: BLE001
        payload = {"error": str(exc)}
        sys.stdout.write(json.dumps(payload, ensure_ascii=False))
        sys.stdout.flush()
        raise
