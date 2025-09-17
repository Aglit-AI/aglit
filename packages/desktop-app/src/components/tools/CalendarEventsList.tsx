import React, { useState } from 'react';
import { Calendar, Clock, MapPin, User, ChevronDown, ChevronRight, Users } from 'lucide-react';

interface CalendarEvent {
  id: string;
  summary: string;
  start: string;
  end: string;
  location?: string;
  description?: string;
}

interface CalendarEventsListProps {
  events: CalendarEvent[];
  className?: string;
}

export function CalendarEventsList({ events, className = '' }: CalendarEventsListProps) {
  const [expandedEvents, setExpandedEvents] = useState<Set<string>>(new Set());

  const toggleExpanded = (eventId: string) => {
    const newExpanded = new Set(expandedEvents);
    if (newExpanded.has(eventId)) {
      newExpanded.delete(eventId);
    } else {
      newExpanded.add(eventId);
    }
    setExpandedEvents(newExpanded);
  };

  const formatTime = (dateString: string) => {
    try {
      const date = new Date(dateString);
      
      // Check if it's an all-day event (date only, no time)
      if (dateString.length === 10) {
        return date.toLocaleDateString('en-US', { 
          weekday: 'short',
          month: 'short',
          day: 'numeric'
        });
      }
      
      return date.toLocaleString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
      });
    } catch (error) {
      return dateString;
    }
  };

  const getEventDuration = (start: string, end: string) => {
    try {
      const startDate = new Date(start);
      const endDate = new Date(end);
      const duration = endDate.getTime() - startDate.getTime();
      
      // Check if it's an all-day event
      if (start.length === 10 && end.length === 10) {
        const days = Math.ceil(duration / (1000 * 60 * 60 * 24));
        return days === 1 ? 'All day' : `${days} days`;
      }
      
      const hours = Math.floor(duration / (1000 * 60 * 60));
      const minutes = Math.floor((duration % (1000 * 60 * 60)) / (1000 * 60));
      
      if (hours === 0) {
        return `${minutes}m`;
      } else if (minutes === 0) {
        return `${hours}h`;
      } else {
        return `${hours}h ${minutes}m`;
      }
    } catch (error) {
      return '';
    }
  };

  const isEventToday = (dateString: string) => {
    try {
      const eventDate = new Date(dateString);
      const today = new Date();
      return eventDate.toDateString() === today.toDateString();
    } catch (error) {
      return false;
    }
  };

  const isEventPast = (dateString: string) => {
    try {
      const eventDate = new Date(dateString);
      return eventDate < new Date();
    } catch (error) {
      return false;
    }
  };

  if (!events || events.length === 0) {
    return (
      <div className={`p-6 text-center ${className}`}>
        <div className="bg-warm-25 dark:bg-dark-surface-75 rounded-lg p-6 border border-warm-200 dark:border-dark-surface-300">
          <Calendar className="w-12 h-12 mx-auto mb-4 text-warm-400 dark:text-dark-surface-400 opacity-60" />
          <h3 className="text-sm font-semibold text-warm-800 dark:text-dark-surface-800 mb-2">No Events Found</h3>
          <p className="text-xs text-warm-600 dark:text-dark-surface-600">
            No calendar events found for the specified time period.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={`max-w-lg space-y-4 ${className}`}>
      <div className="bg-warm-25 dark:bg-dark-surface-75 rounded-lg p-4 border border-warm-200 dark:border-dark-surface-300">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="bg-warm-100 dark:bg-dark-surface-200 p-2 rounded-lg">
              <Calendar className="w-5 h-5 text-warm-600 dark:text-dark-surface-600" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-warm-800 dark:text-dark-surface-800">
                Calendar Events
              </h3>
              <p className="text-xs text-warm-600 dark:text-dark-surface-600">
                Found <span className="font-semibold text-warm-800 dark:text-dark-surface-800">{events.length}</span> event{events.length !== 1 ? 's' : ''}
              </p>
            </div>
          </div>
          
          {/* Quick stats */}
          <div className="text-right">
            <div className="text-xs text-warm-500 dark:text-dark-surface-500">
              {events.filter(e => isEventToday(e.start)).length} today
            </div>
            <div className="text-xs text-warm-500 dark:text-dark-surface-500">
              {events.filter(e => e.location).length} with location
            </div>
          </div>
        </div>
      </div>

      <div className="space-y-3">
        {events.map((event) => {
          const isExpanded = expandedEvents.has(event.id);
          const hasDetails = event.description || event.location;
          const isPast = isEventPast(event.end);
          const isToday = isEventToday(event.start);
          
          return (
            <div
              key={event.id}
              className={`border rounded-lg bg-white dark:bg-dark-surface-50 shadow-sm hover:shadow-md transition-all duration-200 overflow-hidden ${
                isPast 
                  ? 'border-warm-200 dark:border-dark-surface-300 opacity-75' 
                  : isToday 
                    ? 'border-blue-300 dark:border-blue-700 ring-1 ring-blue-200 dark:ring-blue-800'
                    : 'border-warm-200 dark:border-dark-surface-300'
              }`}
            >
              <div className="p-4">
                <div className="flex items-start space-x-3">
                  {/* Time indicator */}
                  <div className="flex-shrink-0">
                    <div className={`w-12 h-12 rounded-lg flex flex-col items-center justify-center text-xs font-medium ${
                      isPast 
                        ? 'bg-warm-100 dark:bg-dark-surface-200 text-warm-600 dark:text-dark-surface-600'
                        : isToday 
                          ? 'bg-blue-100 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300'
                          : 'bg-warm-100 dark:bg-dark-surface-200 text-warm-700 dark:text-dark-surface-700'
                    }`}>
                      <Clock className="w-4 h-4 mb-1" />
                      <span>{new Date(event.start).toLocaleDateString('en-US', { month: 'numeric', day: 'numeric' })}</span>
                    </div>
                  </div>
                  
                  {/* Event details */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center space-x-2 mb-1">
                          <h4 className={`text-sm font-semibold truncate ${
                            isPast 
                              ? 'text-warm-600 dark:text-dark-surface-600'
                              : isToday
                                ? 'text-blue-900 dark:text-blue-100'
                                : 'text-warm-900 dark:text-dark-surface-900'
                          }`}>
                            {event.summary || 'Untitled Event'}
                          </h4>
                          {isToday && (
                            <span className="px-2 py-0.5 bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 text-xs font-medium rounded-full">
                              Today
                            </span>
                          )}
                          {isPast && (
                            <span className="px-2 py-0.5 bg-warm-100 dark:bg-dark-surface-200 text-warm-600 dark:text-dark-surface-600 text-xs font-medium rounded-full">
                              Past
                            </span>
                          )}
                        </div>
                        
                        <div className="space-y-1">
                          <div className="flex items-center space-x-2 text-sm text-warm-600 dark:text-dark-surface-600">
                            <Clock className="w-4 h-4 flex-shrink-0" />
                            <span>{formatTime(event.start)} - {formatTime(event.end)}</span>
                            <span className="text-warm-500 dark:text-dark-surface-500">
                              ({getEventDuration(event.start, event.end)})
                            </span>
                          </div>
                          
                          {event.location && (
                            <div className="flex items-center space-x-2 text-sm text-warm-600 dark:text-dark-surface-600">
                              <MapPin className="w-4 h-4 flex-shrink-0" />
                              <span className="truncate">{event.location}</span>
                            </div>
                          )}
                        </div>
                      </div>
                      
                      {/* Expand/collapse button */}
                      {hasDetails && (
                        <button
                          onClick={() => toggleExpanded(event.id)}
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
              {isExpanded && hasDetails && (
                <div className="border-t border-warm-100 dark:border-dark-surface-200 bg-warm-25 dark:bg-dark-surface-75">
                  <div className="p-4">
                    {event.description && (
                      <div className="mb-4">
                        <h5 className="text-sm font-semibold text-warm-800 dark:text-dark-surface-800 mb-2 flex items-center space-x-2">
                          <User className="w-4 h-4" />
                          <span>Description</span>
                        </h5>
                        <div className="bg-white dark:bg-dark-surface-50 rounded-lg p-3 border border-warm-100 dark:border-dark-surface-200">
                          <div className="text-sm text-warm-800 dark:text-dark-surface-800 whitespace-pre-wrap">
                            {event.description}
                          </div>
                        </div>
                      </div>
                    )}
                    
                    {event.location && (
                      <div>
                        <h5 className="text-sm font-semibold text-warm-800 dark:text-dark-surface-800 mb-2 flex items-center space-x-2">
                          <MapPin className="w-4 h-4" />
                          <span>Location</span>
                        </h5>
                        <div className="bg-white dark:bg-dark-surface-50 rounded-lg p-3 border border-warm-100 dark:border-dark-surface-200">
                          <div className="text-sm text-warm-800 dark:text-dark-surface-800">
                            {event.location}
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
      </div>
    </div>
  );
}