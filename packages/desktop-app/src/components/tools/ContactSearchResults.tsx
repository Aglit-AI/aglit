import React, { useState } from 'react';

import {
  Building,
  CheckCircle,
  Copy,
  ExternalLink,
  Mail,
  Phone,
  RefreshCcw,
  Search,
  User,
  Users,
} from 'lucide-react';

import { ContactSearchResult, hasResults, isIntegrationError } from '../../types/toolResult';
import { ToolButton, ToolCard, ToolIconButton } from './ui';

interface ContactSearchResultsProps {
  data: ContactSearchResult;
  className?: string;
  onReauth?: () => void;
}

export function ContactSearchResults({
  data,
  className = '',
  onReauth,
}: ContactSearchResultsProps) {
  console.log('ContactSearchResults received data:', data);
  const [copiedItems, setCopiedItems] = useState<Set<string>>(new Set());

  const copyToClipboard = async (text: string, itemId: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedItems(prev => new Set([...prev, itemId]));
      // Clear the copied state after 2 seconds
      setTimeout(() => {
        setCopiedItems(prev => {
          const newSet = new Set(prev);
          newSet.delete(itemId);
          return newSet;
        });
      }, 2000);
    } catch (err) {
      console.error('Failed to copy:', err);
    }
  };

  const composeEmail = (email: string, name: string) => {
    const subject = encodeURIComponent('');
    const body = encodeURIComponent(`Hi ${name.split(' ')[0]},\n\n`);
    window.open(`mailto:${email}?subject=${subject}&body=${body}`, '_blank');
  };

  const getSourceBadge = (source: string) => {
    const sourceMap: Record<string, { label: string; color: string }> = {
      google_contacts: {
        label: 'Google Contacts',
        color: 'bg-blue-100 text-blue-800 dark:bg-blue-900/20 dark:text-blue-300',
      },
      people_directory: {
        label: 'Directory',
        color: 'bg-purple-100 text-purple-800 dark:bg-purple-900/20 dark:text-purple-300',
      },
      gmail_autocomplete: {
        label: 'Gmail History',
        color: 'bg-green-100 text-green-800 dark:bg-green-900/20 dark:text-green-300',
      },
      gmail_contacts: {
        label: 'Gmail',
        color: 'bg-red-100 text-red-800 dark:bg-red-900/20 dark:text-red-300',
      },
      google_connections: {
        label: 'Connections',
        color: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/20 dark:text-indigo-300',
      },
      admin_directory: {
        label: 'Admin',
        color: 'bg-orange-100 text-orange-800 dark:bg-orange-900/20 dark:text-orange-300',
      },
    };

    const config = sourceMap[source] || {
      label: source,
      color: 'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-300',
    };

    return (
      <span
        className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${config.color}`}
      >
        {config.label}
      </span>
    );
  };

  if (data.error) {
    // Check if it's an OAuth/authentication error
    const isAuthError =
      data.error.includes('authentication') ||
      data.error.includes('SCOPE_REQUIRED') ||
      data.error.includes('unauthorized') ||
      data.error.includes('invalid_grant') ||
      data.error.includes('401') ||
      data.error.includes('403');

    return (
      <div className={`p-6 text-center ${className}`}>
        <div className="bg-orange-50 dark:bg-orange-900/20 rounded-lg p-6 border border-orange-200 dark:border-orange-800">
          <Search className="w-12 h-12 mx-auto mb-4 text-orange-400 dark:text-orange-500 opacity-60" />
          <h3 className="text-xs font-semibold text-orange-800 dark:text-orange-300 mb-2">
            Contact Search Failed
          </h3>
          <p className="text-xs text-orange-700 dark:text-orange-400 mb-4">{data.error}</p>

          {/* Re-auth button for OAuth errors */}
          {isAuthError && onReauth && (
            <div className="mb-4">
              <ToolButton onClick={onReauth} icon={RefreshCcw} variant="primary" size="sm">
                Re-authenticate with Google
              </ToolButton>
            </div>
          )}

          <div className="text-xs text-orange-600 dark:text-orange-500 bg-orange-100 dark:bg-orange-900/30 rounded p-3">
            <strong>Troubleshooting tips:</strong>
            <ul className="mt-2 space-y-1 text-left list-disc list-inside">
              {isAuthError ? (
                <>
                  <li>Click "Re-authenticate with Google" above to refresh permissions</li>
                  <li>Ensure you've granted the required Gmail access scopes</li>
                  <li>Check if your Google account has the necessary permissions</li>
                </>
              ) : (
                <>
                  <li>Check your Google Workspace permissions</li>
                  <li>Verify you have access to the contacts directory</li>
                  <li>Try a different search term</li>
                </>
              )}
            </ul>
          </div>
        </div>
      </div>
    );
  }

  if (!hasResults(data)) {
    // Check if this is an auth/integration error vs. genuinely no results
    const hasIntegrationError = isIntegrationError(data);

    if (hasIntegrationError) {
      return (
        <div className={`p-6 text-center ${className}`}>
          <div className="bg-red-50 dark:bg-red-900/20 rounded-lg p-6 border border-red-200 dark:border-red-800">
            <Search className="w-12 h-12 mx-auto mb-4 text-red-400 dark:text-red-500 opacity-60" />
            <h3 className="text-xs font-semibold text-red-800 dark:text-red-300 mb-2">
              Integration Error
            </h3>
            <p className="text-xs text-red-700 dark:text-red-400 mb-4">
              {(data as ContactSearchResult).error || 'The Google integration is not working properly.'}
            </p>
            <div className="text-xs text-red-600 dark:text-red-500 bg-red-100 dark:bg-red-900/30 rounded p-3">
              <strong>What happened:</strong>
              <ul className="mt-2 space-y-1 text-left list-disc list-inside">
                <li>The connection to Google services failed</li>
                <li>Authentication may have expired</li>
                <li>Required permissions may be missing</li>
              </ul>
            </div>
          </div>
        </div>
      );
    }

    // Genuinely no results found
    return (
      <div className={`p-6 text-center ${className}`}>
        <div className="bg-warm-25 dark:bg-dark-surface-75 rounded-lg p-6 border border-warm-200 dark:border-dark-surface-300">
          <Search className="w-12 h-12 mx-auto mb-4 text-warm-400 dark:text-dark-surface-400 opacity-60" />
          <h3 className="text-xs font-semibold text-warm-800 dark:text-dark-surface-800 mb-2">
            No Contacts Found
          </h3>
          <p className="text-xs text-warm-600 dark:text-dark-surface-600 mb-4">
            No contacts found for "
            <span className="font-semibold text-warm-800 dark:text-dark-surface-800">
              {(data as ContactSearchResult).query}
            </span>
            "
          </p>
          {(data as ContactSearchResult).message && (
            <p className="text-xs text-warm-500 dark:text-dark-surface-500 mb-4">{(data as ContactSearchResult).message}</p>
          )}
          <div className="text-xs text-warm-600 dark:text-dark-surface-600 bg-warm-50 dark:bg-dark-surface-100 rounded p-3">
            <strong>Search suggestions:</strong>
            <ul className="mt-2 space-y-1 text-left list-disc list-inside">
              <li>Try searching by first name, last name, or email</li>
              <li>Check spelling and try variations</li>
              <li>Use partial names (e.g., "john" instead of "john smith")</li>
              {(data as ContactSearchResult).searchMethods && (data as ContactSearchResult).searchMethods!.length > 0 && (
                <li>Searched in: {(data as ContactSearchResult).searchMethods!.join(', ')}</li>
              )}
            </ul>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`space-y-3 ${className}`}>
      {data.results.map((contact, index) => (
        <ToolCard
          key={index}
          clickable={false}
          className="flex items-center space-x-3 p-3 bg-white dark:bg-dark-surface-50"
        >
          {/* Avatar */}
          <div className="flex-shrink-0">
            {contact.photoUrl ? (
              <img
                src={contact.photoUrl}
                alt={contact.name}
                className="w-8 h-8 rounded-full object-cover"
                onError={e => {
                  // Fallback to icon if image fails to load
                  (e.target as HTMLImageElement).style.display = 'none';
                  (e.target as HTMLImageElement).nextElementSibling!.classList.remove('hidden');
                }}
              />
            ) : null}
            <div
              className={`w-8 h-8 bg-warm-100 dark:bg-dark-surface-200 rounded-full flex items-center justify-center ${contact.photoUrl ? 'hidden' : ''}`}
            >
              <User className="w-4 h-4 text-warm-600 dark:text-dark-surface-600" />
            </div>
          </div>

          {/* Contact Info - Middle section that grows */}
          <div className="flex-1 min-w-0">
            {/* Name and title */}
            <div className="flex items-center space-x-2 mb-1">
              <h4 className="text-xs font-medium text-warm-800 dark:text-dark-surface-200 truncate">
                {contact.name}
              </h4>
              {getSourceBadge(contact.source)}
            </div>

            {/* Contact details - More compact */}
            <div className="flex items-center space-x-3 text-xs text-warm-500 dark:text-dark-surface-500">
              {(contact.title || contact.organization) && (
                <div className="flex items-center space-x-1">
                  <Building className="w-3 h-3 flex-shrink-0" />
                  <span className="truncate">
                    {[contact.title, contact.organization].filter(Boolean).join(' • ')}
                  </span>
                </div>
              )}

              {contact.emails.length > 0 && (
                <div className="flex items-center space-x-1">
                  <Mail className="w-3 h-3 flex-shrink-0" />
                  <span className="truncate max-w-[140px]">{contact.emails[0]}</span>
                </div>
              )}

              {contact.phones.length > 0 && (
                <div className="flex items-center space-x-1">
                  <Phone className="w-3 h-3 flex-shrink-0" />
                  <span>{contact.phones[0]}</span>
                </div>
              )}
            </div>
          </div>

          {/* Actions - Right side */}
          <div className="flex items-center space-x-1">
            {contact.emails.length > 0 && (
              <>
                <ToolIconButton
                  onClick={e => {
                    e.stopPropagation();
                    copyToClipboard(contact.emails[0], `email-${index}-0`);
                  }}
                  icon={copiedItems.has(`email-${index}-0`) ? CheckCircle : Copy}
                  title="Copy email"
                  isActive={copiedItems.has(`email-${index}-0`)}
                />
                <ToolIconButton
                  onClick={e => {
                    e.stopPropagation();
                    composeEmail(contact.emails[0], contact.name);
                  }}
                  icon={ExternalLink}
                  title="Compose email"
                />
              </>
            )}

            {contact.phones.length > 0 && (
              <ToolIconButton
                onClick={e => {
                  e.stopPropagation();
                  copyToClipboard(contact.phones[0], `phone-${index}-0`);
                }}
                icon={copiedItems.has(`phone-${index}-0`) ? CheckCircle : Copy}
                title="Copy phone"
                isActive={copiedItems.has(`phone-${index}-0`)}
              />
            )}
          </div>
        </ToolCard>
      ))}
    </div>
  );
}
