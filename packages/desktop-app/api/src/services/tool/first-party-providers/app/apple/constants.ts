/**
 * Common Apple Script templates and constants
 */

export const APPLESCRIPT_TEMPLATES = {
  // Messages app integration
  SEND_IMESSAGE: `
tell application "Messages"
    set targetService to 1st service whose service type = iMessage
    set targetBuddy to buddy "{{recipient}}" of targetService
    send "{{message}}" to targetBuddy
end tell
`,

  SEND_SMS: `
tell application "Messages"
    set targetService to 1st service whose service type = SMS
    set targetBuddy to buddy "{{recipient}}" of targetService
    send "{{message}}" to targetBuddy
end tell
`,

  // Phone/FaceTime integration
  MAKE_PHONE_CALL: `
tell application "System Events"
    open location "tel:{{phoneNumber}}"
end tell
`,

  MAKE_FACETIME_AUDIO_CALL: `
tell application "FaceTime"
    open location "facetime-audio://{{recipient}}"
end tell
`,

  MAKE_FACETIME_VIDEO_CALL: `
tell application "FaceTime"
    open location "facetime://{{recipient}}"
end tell
`,

  // Contact lookup
  LOOKUP_CONTACT: `
tell application "Contacts"
    set contactList to people whose name contains "{{searchTerm}}"
    set resultList to {}
    repeat with currentContact in contactList
        set contactName to name of currentContact
        set phoneNumbers to {}
        set emails to {}

        repeat with currentPhone in phones of currentContact
            set end of phoneNumbers to value of currentPhone
        end repeat

        repeat with currentEmail in emails of currentContact
            set end of emails to value of currentEmail
        end repeat

        set contactRecord to "{" & ¬
            "\\"name\\": \\"" & contactName & "\\", " & ¬
            "\\"phoneNumbers\\": [" & my listToJSON(phoneNumbers) & "], " & ¬
            "\\"emails\\": [" & my listToJSON(emails) & "]" & ¬
            "}"
        set end of resultList to contactRecord
    end repeat

    return "[" & my joinList(resultList, ", ") & "]"
end tell

on listToJSON(lst)
    set jsonList to {}
    repeat with item in lst
        set end of jsonList to "\\"" & item & "\\""
    end repeat
    return my joinList(jsonList, ", ")
end listToJSON

on joinList(lst, delimiter)
    set AppleScript's text item delimiters to delimiter
    set result to lst as string
    set AppleScript's text item delimiters to ""
    return result
end joinList
`,

  // Check application availability
  CHECK_MESSAGES_AVAILABLE: `
tell application "System Events"
    return exists application process "Messages"
end tell
`,

  CHECK_FACETIME_AVAILABLE: `
tell application "System Events"
    return exists application process "FaceTime"
end tell
`,

  // Get system information
  GET_SYSTEM_INFO: `
tell application "System Events"
    set osVersion to system version of (system info)
    set computerName to computer name of (system info)
    return "{\\"osVersion\\": \\"" & osVersion & "\\", \\"computerName\\": \\"" & computerName & "\\"}"
end tell
`,
};

/**
 * Execution timeouts for different operations (in milliseconds)
 */
export const EXECUTION_TIMEOUTS = {
  SEND_MESSAGE: 10000,
  MAKE_CALL: 5000,
  LOOKUP_CONTACT: 8000,
  GENERIC_SCRIPT: 15000,
  SYSTEM_CHECK: 3000,
};

/**
 * Supported contact search patterns
 */
export const CONTACT_PATTERNS = {
  PHONE_NUMBER: /^[\+]?[1-9][\d]{0,15}$/,
  EMAIL: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
};

/**
 * Error messages
 */
export const ERROR_MESSAGES = {
  MESSAGES_NOT_AVAILABLE: 'Messages app is not available or not running',
  FACETIME_NOT_AVAILABLE: 'FaceTime app is not available or not running',
  INVALID_RECIPIENT:
    'Invalid recipient format. Please provide a valid phone number or contact name',
  SCRIPT_EXECUTION_FAILED: 'Apple Script execution failed',
  PERMISSION_DENIED: 'Permission denied. Please grant necessary permissions in System Preferences',
  TIMEOUT: 'Operation timed out',
  INVALID_SCRIPT: 'Invalid Apple Script syntax',
};

/**
 * Required permissions for Apple Script operations
 */
export const REQUIRED_PERMISSIONS = {
  CONTACTS: 'Contacts access for contact lookup',
  MESSAGES: 'Messages app automation for sending messages',
  FACETIME: 'FaceTime app automation for making calls',
  SYSTEM_EVENTS: 'System Events access for system operations',
};
