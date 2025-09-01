import React, { useState } from 'react';
import { User, Mail, Phone, Building, Search, ChevronDown, ChevronRight, Users, Copy, ExternalLink, CheckCircle } from 'lucide-react';

interface Contact {
  name: string;
  emails: string[];
  phones: string[];
  organization: string;
  source: string;
  title?: string;
  department?: string;
  photoUrl?: string;
}

interface ContactSearchResultsProps {
  data: {
    count: number;
    results: Contact[];
    query: string;
    searchMethods?: string[];
    message?: string;
    error?: string;
  };
  className?: string;
}

export function ContactSearchResults({ data, className = '' }: ContactSearchResultsProps) {
  const [expandedContacts, setExpandedContacts] = useState<Set<number>>(new Set());
  const [copiedItems, setCopiedItems] = useState<Set<string>>(new Set());

  const toggleExpanded = (index: number) => {
    const newExpanded = new Set(expandedContacts);
    if (newExpanded.has(index)) {
      newExpanded.delete(index);
    } else {
      newExpanded.add(index);
    }
    setExpandedContacts(newExpanded);
  };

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
      gmail_contacts: { label: 'Gmail', color: 'bg-red-100 text-red-800 dark:bg-red-900/20 dark:text-red-300' },
      people_directory: { label: 'Directory', color: 'bg-blue-100 text-blue-800 dark:bg-blue-900/20 dark:text-blue-300' },
      gmail_autocomplete: { label: 'Gmail Suggestions', color: 'bg-green-100 text-green-800 dark:bg-green-900/20 dark:text-green-300' },
      google_connections: { label: 'Contacts', color: 'bg-purple-100 text-purple-800 dark:bg-purple-900/20 dark:text-purple-300' },
      admin_directory: { label: 'Admin', color: 'bg-orange-100 text-orange-800 dark:bg-orange-900/20 dark:text-orange-300' }
    };
    
    const config = sourceMap[source] || { label: source, color: 'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-300' };
    
    return (
      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${config.color}`}>
        {config.label}
      </span>
    );
  };

  if (data.error) {
    return (
      <div className={`p-6 text-center ${className}`}>
        <div className="bg-red-50 dark:bg-red-900/20 rounded-lg p-6 border border-red-200 dark:border-red-800">
          <Search className="w-12 h-12 mx-auto mb-4 text-red-400 dark:text-red-500 opacity-60" />
          <h3 className="text-lg font-semibold text-red-800 dark:text-red-300 mb-2">Contact Search Failed</h3>
          <p className="text-sm text-red-700 dark:text-red-400 mb-4">{data.error}</p>
          <div className="text-xs text-red-600 dark:text-red-500 bg-red-100 dark:bg-red-900/30 rounded p-3">
            <strong>Troubleshooting tips:</strong>
            <ul className="mt-2 space-y-1 text-left list-disc list-inside">
              <li>Check your Google Workspace permissions</li>
              <li>Verify you have access to the contacts directory</li>
              <li>Try a different search term</li>
            </ul>
          </div>
        </div>
      </div>
    );
  }

  if (!data.results || data.results.length === 0) {
    return (
      <div className={`p-6 text-center ${className}`}>
        <div className="bg-warm-25 dark:bg-dark-surface-75 rounded-lg p-6 border border-warm-200 dark:border-dark-surface-300">
          <Search className="w-12 h-12 mx-auto mb-4 text-warm-400 dark:text-dark-surface-400 opacity-60" />
          <h3 className="text-lg font-semibold text-warm-800 dark:text-dark-surface-800 mb-2">No Contacts Found</h3>
          <p className="text-sm text-warm-600 dark:text-dark-surface-600 mb-4">
            No contacts found for "<span className="font-semibold text-warm-800 dark:text-dark-surface-800">{data.query}</span>"
          </p>
          {data.message && (
            <p className="text-xs text-warm-500 dark:text-dark-surface-500 mb-4">{data.message}</p>
          )}
          <div className="text-xs text-warm-600 dark:text-dark-surface-600 bg-warm-50 dark:bg-dark-surface-100 rounded p-3">
            <strong>Search suggestions:</strong>
            <ul className="mt-2 space-y-1 text-left list-disc list-inside">
              <li>Try searching by first name, last name, or email</li>
              <li>Check spelling and try variations</li>
              <li>Use partial names (e.g., "john" instead of "john smith")</li>
              {data.searchMethods && data.searchMethods.length > 0 && (
                <li>Searched in: {data.searchMethods.join(', ')}</li>
              )}
            </ul>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`space-y-4 ${className}`}>
      <div className="bg-warm-25 dark:bg-dark-surface-75 rounded-lg p-4 border border-warm-200 dark:border-dark-surface-300">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="bg-warm-100 dark:bg-dark-surface-200 p-2 rounded-lg">
              <Users className="w-5 h-5 text-warm-600 dark:text-dark-surface-600" />
            </div>
            <div>
              <h3 className="text-lg font-semibold text-warm-800 dark:text-dark-surface-800">
                Contact Search Results
              </h3>
              <p className="text-sm text-warm-600 dark:text-dark-surface-600">
                Found <span className="font-semibold text-warm-800 dark:text-dark-surface-800">{data.count}</span> contact{data.count !== 1 ? 's' : ''} for "<span className="font-medium">{data.query}</span>"
              </p>
            </div>
          </div>
          
          {/* Quick stats */}
          <div className="text-right">
            <div className="text-sm text-warm-500 dark:text-dark-surface-500">
              {data.results.filter(c => c.emails.length > 0).length} with email
            </div>
            <div className="text-sm text-warm-500 dark:text-dark-surface-500">
              {data.results.filter(c => c.phones.length > 0).length} with phone
            </div>
          </div>
        </div>
      </div>
      
      {data.results.map((contact, index) => {
        const isExpanded = expandedContacts.has(index);
        const hasDetails = contact.emails.length > 0 || contact.phones.length > 0 || contact.organization || contact.title || contact.department;
        
        return (
          <div
            key={index}
            className="border border-warm-200 dark:border-dark-surface-300 rounded-lg bg-white dark:bg-dark-surface-50 shadow-sm hover:shadow-md transition-all duration-200 overflow-hidden"
          >
            {/* Header - always visible */}
            <div className="p-4">
              <div className="flex items-start space-x-3">
                {/* Avatar */}
                <div className="flex-shrink-0">
                  {contact.photoUrl ? (
                    <img
                      src={contact.photoUrl}
                      alt={contact.name}
                      className="w-10 h-10 rounded-full object-cover"
                      onError={(e) => {
                        // Fallback to icon if image fails to load
                        (e.target as HTMLImageElement).style.display = 'none';
                        (e.target as HTMLImageElement).nextElementSibling!.classList.remove('hidden');
                      }}
                    />
                  ) : null}
                  <div className={`w-10 h-10 bg-warm-100 dark:bg-dark-surface-200 rounded-full flex items-center justify-center ${contact.photoUrl ? 'hidden' : ''}`}>
                    <User className="w-5 h-5 text-warm-600 dark:text-dark-surface-600" />
                  </div>
                </div>
                
                {/* Main Content */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-start justify-between">
                    <div className="min-w-0 flex-1">
                      {/* Name and source */}
                      <div className="flex items-center space-x-2 mb-1">
                        <h4 className="text-base font-semibold text-warm-900 dark:text-dark-surface-900 truncate">
                          {contact.name}
                        </h4>
                        {getSourceBadge(contact.source)}
                      </div>
                      
                      {/* Title and organization */}
                      {(contact.title || contact.organization) && (
                        <div className="flex items-center space-x-1 text-sm text-warm-600 dark:text-dark-surface-600 mb-2">
                          <Building className="w-4 h-4 flex-shrink-0" />
                          <span className="truncate">
                            {[contact.title, contact.organization].filter(Boolean).join(' • ')}
                          </span>
                        </div>
                      )}
                      
                      {/* Quick contact info */}
                      {!isExpanded && (
                        <div className="space-y-1">
                          {contact.emails.length > 0 && (
                            <div className="flex items-center justify-between group">
                              <div className="flex items-center space-x-2 min-w-0 flex-1">
                                <Mail className="w-3 h-3 text-warm-500 flex-shrink-0" />
                                <span className="text-sm text-warm-700 dark:text-dark-surface-700 truncate">
                                  {contact.emails[0]}
                                </span>
                                {contact.emails.length > 1 && (
                                  <span className="text-xs text-warm-500 dark:text-dark-surface-500 flex-shrink-0">
                                    +{contact.emails.length - 1}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center space-x-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    copyToClipboard(contact.emails[0], `email-${index}-0`);
                                  }}
                                  className="p-1 hover:bg-warm-100 dark:hover:bg-dark-surface-100 rounded transition-colors"
                                  title="Copy email"
                                >
                                  {copiedItems.has(`email-${index}-0`) ? (
                                    <CheckCircle className="w-3 h-3 text-green-600" />
                                  ) : (
                                    <Copy className="w-3 h-3 text-warm-500" />
                                  )}
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    composeEmail(contact.emails[0], contact.name);
                                  }}
                                  className="p-1 hover:bg-warm-100 dark:hover:bg-dark-surface-100 rounded transition-colors"
                                  title="Compose email"
                                >
                                  <ExternalLink className="w-3 h-3 text-warm-500" />
                                </button>
                              </div>
                            </div>
                          )}
                          
                          {contact.phones.length > 0 && (
                            <div className="flex items-center justify-between group">
                              <div className="flex items-center space-x-2 min-w-0 flex-1">
                                <Phone className="w-3 h-3 text-warm-500 flex-shrink-0" />
                                <span className="text-sm text-warm-700 dark:text-dark-surface-700">
                                  {contact.phones[0]}
                                </span>
                                {contact.phones.length > 1 && (
                                  <span className="text-xs text-warm-500 dark:text-dark-surface-500">
                                    +{contact.phones.length - 1}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center space-x-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    copyToClipboard(contact.phones[0], `phone-${index}-0`);
                                  }}
                                  className="p-1 hover:bg-warm-100 dark:hover:bg-dark-surface-100 rounded transition-colors"
                                  title="Copy phone"
                                >
                                  {copiedItems.has(`phone-${index}-0`) ? (
                                    <CheckCircle className="w-3 h-3 text-green-600" />
                                  ) : (
                                    <Copy className="w-3 h-3 text-warm-500" />
                                  )}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                    
                    {/* Expand/collapse button */}
                    {hasDetails && (
                      <button
                        onClick={() => toggleExpanded(index)}
                        className="p-1 hover:bg-warm-100 dark:hover:bg-dark-surface-100 rounded transition-colors ml-2"
                        title={isExpanded ? 'Collapse' : 'Expand'}
                      >
                        {isExpanded ? (
                          <ChevronDown className="w-4 h-4 text-warm-500 dark:text-dark-surface-500" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-warm-500 dark:text-dark-surface-500" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Expanded content */}
            {isExpanded && (
              <div className="border-t border-warm-100 dark:border-dark-surface-200 bg-warm-25 dark:bg-dark-surface-75">
                <div className="p-4 space-y-4">
                  {/* Email addresses */}
                  {contact.emails.length > 0 && (
                    <div>
                      <h5 className="text-sm font-semibold text-warm-800 dark:text-dark-surface-800 mb-3 flex items-center space-x-2">
                        <Mail className="w-4 h-4" />
                        <span>Email Addresses ({contact.emails.length})</span>
                      </h5>
                      <div className="space-y-2">
                        {contact.emails.map((email, emailIndex) => (
                          <div key={emailIndex} className="flex items-center justify-between group bg-white dark:bg-dark-surface-50 rounded-lg p-3 border border-warm-100 dark:border-dark-surface-200">
                            <div className="flex items-center space-x-2 min-w-0 flex-1">
                              <Mail className="w-4 h-4 text-warm-500 flex-shrink-0" />
                              <span className="text-sm text-warm-800 dark:text-dark-surface-800 font-mono truncate">
                                {email}
                              </span>
                            </div>
                            <div className="flex items-center space-x-2 opacity-0 group-hover:opacity-100 transition-opacity">
                              <button
                                onClick={() => copyToClipboard(email, `email-${index}-${emailIndex}`)}
                                className="flex items-center space-x-1 px-2 py-1 text-xs bg-warm-100 dark:bg-dark-surface-100 hover:bg-warm-200 dark:hover:bg-dark-surface-200 text-warm-700 dark:text-dark-surface-700 rounded transition-colors"
                              >
                                {copiedItems.has(`email-${index}-${emailIndex}`) ? (
                                  <CheckCircle className="w-3 h-3 text-green-600" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                                <span>{copiedItems.has(`email-${index}-${emailIndex}`) ? 'Copied' : 'Copy'}</span>
                              </button>
                              <button
                                onClick={() => composeEmail(email, contact.name)}
                                className="flex items-center space-x-1 px-2 py-1 text-xs bg-blue-100 dark:bg-blue-900/20 hover:bg-blue-200 dark:hover:bg-blue-900/30 text-blue-700 dark:text-blue-300 rounded transition-colors"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>Email</span>
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  
                  {/* Phone numbers */}
                  {contact.phones.length > 0 && (
                    <div>
                      <h5 className="text-sm font-semibold text-warm-800 dark:text-dark-surface-800 mb-3 flex items-center space-x-2">
                        <Phone className="w-4 h-4" />
                        <span>Phone Numbers ({contact.phones.length})</span>
                      </h5>
                      <div className="space-y-2">
                        {contact.phones.map((phone, phoneIndex) => (
                          <div key={phoneIndex} className="flex items-center justify-between group bg-white dark:bg-dark-surface-50 rounded-lg p-3 border border-warm-100 dark:border-dark-surface-200">
                            <div className="flex items-center space-x-2 min-w-0 flex-1">
                              <Phone className="w-4 h-4 text-warm-500 flex-shrink-0" />
                              <span className="text-sm text-warm-800 dark:text-dark-surface-800 font-mono">
                                {phone}
                              </span>
                            </div>
                            <div className="flex items-center space-x-2 opacity-0 group-hover:opacity-100 transition-opacity">
                              <button
                                onClick={() => copyToClipboard(phone, `phone-${index}-${phoneIndex}`)}
                                className="flex items-center space-x-1 px-2 py-1 text-xs bg-warm-100 dark:bg-dark-surface-100 hover:bg-warm-200 dark:hover:bg-dark-surface-200 text-warm-700 dark:text-dark-surface-700 rounded transition-colors"
                              >
                                {copiedItems.has(`phone-${index}-${phoneIndex}`) ? (
                                  <CheckCircle className="w-3 h-3 text-green-600" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                                <span>{copiedItems.has(`phone-${index}-${phoneIndex}`) ? 'Copied' : 'Copy'}</span>
                              </button>
                              <button
                                onClick={() => window.open(`tel:${phone}`, '_blank')}
                                className="flex items-center space-x-1 px-2 py-1 text-xs bg-green-100 dark:bg-green-900/20 hover:bg-green-200 dark:hover:bg-green-900/30 text-green-700 dark:text-green-300 rounded transition-colors"
                              >
                                <Phone className="w-3 h-3" />
                                <span>Call</span>
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  
                  {/* Additional info */}
                  {(contact.organization || contact.title || contact.department) && (
                    <div>
                      <h5 className="text-sm font-semibold text-warm-800 dark:text-dark-surface-800 mb-3 flex items-center space-x-2">
                        <Building className="w-4 h-4" />
                        <span>Organization</span>
                      </h5>
                      <div className="bg-white dark:bg-dark-surface-50 rounded-lg p-3 border border-warm-100 dark:border-dark-surface-200">
                        <div className="space-y-2">
                          {contact.organization && (
                            <div className="flex items-center space-x-2">
                              <span className="text-xs text-warm-500 dark:text-dark-surface-500 font-medium uppercase tracking-wide w-20 flex-shrink-0">Company</span>
                              <span className="text-sm text-warm-800 dark:text-dark-surface-800">{contact.organization}</span>
                            </div>
                          )}
                          {contact.title && (
                            <div className="flex items-center space-x-2">
                              <span className="text-xs text-warm-500 dark:text-dark-surface-500 font-medium uppercase tracking-wide w-20 flex-shrink-0">Title</span>
                              <span className="text-sm text-warm-800 dark:text-dark-surface-800">{contact.title}</span>
                            </div>
                          )}
                          {contact.department && (
                            <div className="flex items-center space-x-2">
                              <span className="text-xs text-warm-500 dark:text-dark-surface-500 font-medium uppercase tracking-wide w-20 flex-shrink-0">Department</span>
                              <span className="text-sm text-warm-800 dark:text-dark-surface-800">{contact.department}</span>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
      
      {/* Search methods info */}
      {data.searchMethods && data.searchMethods.length > 0 && (
        <div className="bg-warm-25 dark:bg-dark-surface-75 rounded-lg p-3 border border-warm-200 dark:border-dark-surface-300">
          <div className="flex items-center space-x-2 mb-2">
            <Search className="w-4 h-4 text-warm-500 dark:text-dark-surface-500" />
            <span className="text-sm font-medium text-warm-700 dark:text-dark-surface-700">Search Sources Used</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {data.searchMethods.map((method, index) => (
              <span 
                key={index}
                className="px-2 py-1 bg-warm-100 dark:bg-dark-surface-100 text-warm-700 dark:text-dark-surface-700 text-xs rounded-md border border-warm-200 dark:border-dark-surface-200"
              >
                {method}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}