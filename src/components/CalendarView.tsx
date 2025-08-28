import React, { useState, useCallback } from 'react';
import { ChevronLeft, ChevronRight, Grid3X3, Clock, Calendar as CalendarIcon } from 'lucide-react';
import moment from 'moment';

interface CalendarViewProps {
  className?: string;
  events?: Array<{
    id: string;
    title: string;
    start: Date;
    end: Date;
    backgroundColor: string;
    borderColor: string;
  }>;
}

type ViewType = 'week' | 'day' | 'month';

export function CalendarView({ className = "", events = [] }: CalendarViewProps) {
  const [view, setView] = useState<ViewType>('week');
  const [currentDate, setCurrentDate] = useState(new Date());

  // Default events if none provided
  const defaultEvents = [
    {
      id: '1',
      title: 'Team Standup',
      start: new Date(new Date().setHours(9, 0, 0, 0)),
      end: new Date(new Date().setHours(9, 30, 0, 0)),
      backgroundColor: '#b71c2b',
      borderColor: '#b71c2b',
    },
    {
      id: '2',
      title: 'Product Review',
      start: new Date(new Date().setHours(14, 0, 0, 0)),
      end: new Date(new Date().setHours(15, 0, 0, 0)),
      backgroundColor: '#9c1c2a',
      borderColor: '#9c1c2a',
    },
    {
      id: '3',
      title: 'Client Meeting',
      start: new Date(new Date().setHours(16, 30, 0, 0)),
      end: new Date(new Date().setHours(17, 30, 0, 0)),
      backgroundColor: '#e0535f',
      borderColor: '#e0535f',
    },
  ];

  const calendarEvents = events.length > 0 ? events : defaultEvents;

  const navigateToToday = useCallback(() => {
    setCurrentDate(new Date());
  }, []);

  const navigatePrevious = useCallback(() => {
    setCurrentDate(prevDate => {
      const newDate = new Date(prevDate);
      if (view === 'month') {
        newDate.setMonth(newDate.getMonth() - 1);
      } else {
        newDate.setDate(newDate.getDate() - 7);
      }
      return newDate;
    });
  }, [view]);

  const navigateNext = useCallback(() => {
    setCurrentDate(prevDate => {
      const newDate = new Date(prevDate);
      if (view === 'month') {
        newDate.setMonth(newDate.getMonth() + 1);
      } else {
        newDate.setDate(newDate.getDate() + 7);
      }
      return newDate;
    });
  }, [view]);

  const formatDateRange = () => {
    if (view === 'month') {
      return moment(currentDate).format('MMMM YYYY');
    } else if (view === 'week') {
      const weekStart = moment(currentDate).startOf('week');
      const weekEnd = moment(currentDate).endOf('week');
      return `${weekStart.format('MMM D')} - ${weekEnd.format('MMM D, YYYY')}`;
    } else {
      return moment(currentDate).format('dddd, MMMM D, YYYY');
    }
  };

  const getWeekDays = () => {
    const weekStart = moment(currentDate).startOf('week');
    const days = [];
    for (let i = 0; i < 7; i++) {
      days.push(moment(weekStart).add(i, 'days'));
    }
    return days;
  };

  const getTimeSlots = () => {
    const slots = [];
    for (let hour = 0; hour <= 23; hour++) {
      slots.push(hour);
    }
    return slots;
  };

  const getEventsForTimeSlot = (day: moment.Moment, hour: number) => {
    return calendarEvents.filter(event => {
      const eventDate = moment(event.start);
      const eventHour = eventDate.hour();
      return eventDate.isSame(day, 'day') && eventHour === hour;
    });
  };

  const isToday = (date: moment.Moment) => {
    return date.isSame(moment(), 'day');
  };

  const getCurrentTime = () => {
    const now = moment();
    return now.hours() + now.minutes() / 60;
  };

  const renderWeekView = () => {
    const weekDays = getWeekDays();
    const timeSlots = getTimeSlots();

    return (
      <div className="h-full flex flex-col">
        {/* Date headers */}
        <div className="flex border-b border-[#2b2b2e]">
          <div className="w-20 bg-[#141418] flex items-center justify-center text-xs text-[#71717a] font-medium uppercase tracking-wide">
            All day
          </div>
          <div className="flex-1 grid grid-cols-7">
            {weekDays.map((day, index) => (
              <div key={index} className="border-r border-[#2b2b2e] last:border-r-0 bg-[#141418] min-h-[48px] flex flex-col items-center justify-center p-2">
                <div className="text-xs text-[#71717a] font-medium uppercase tracking-wide">
                  {day.format('ddd')}
                </div>
                <div className={`text-sm font-semibold ${isToday(day) ? 'text-[#b71c2b]' : 'text-white'}`}>
                  {day.format('MMM D')}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Time grid */}
        <div className="flex-1 flex overflow-y-auto">
          {/* Time column */}
          <div className="w-20 bg-[#0a0a0c] border-r border-[#2b2b2e] flex-shrink-0">
            {timeSlots.map(hour => (
              <div key={hour} className="h-10 border-b border-[#1a1a1c] flex items-center justify-center text-xs text-[#71717a]">
                {hour === 0 ? '12 AM' : hour === 12 ? '12 PM' : hour > 12 ? `${hour - 12} PM` : `${hour} AM`}
              </div>
            ))}
          </div>

          {/* Day columns */}
          <div className="flex-1 grid grid-cols-7">
            {weekDays.map((day, dayIndex) => (
              <div key={dayIndex} className="border-r border-[#1a1a1c] last:border-r-0 bg-[#0a0a0c]">
                {timeSlots.map(hour => {
                  const events = getEventsForTimeSlot(day, hour);
                  const currentTime = getCurrentTime();
                  const isCurrentHour = isToday(day) && Math.floor(currentTime) === hour;
                  
                  return (
                    <div 
                      key={hour} 
                      className={`h-10 border-b border-[#1a1a1c] relative bg-[#0a0a0c] hover:bg-[#141418] transition-colors ${
                        isCurrentHour ? 'bg-[#b71c2b]/5' : ''
                      }`}
                    >
                      {isCurrentHour && (
                        <div className="absolute left-0 right-0 top-0 h-0.5 bg-[#b71c2b] z-10"></div>
                      )}
                      {events.map((event, eventIndex) => {
                        const startTime = moment(event.start);
                        const endTime = moment(event.end);
                        const duration = endTime.diff(startTime, 'minutes');
                        const startMinutes = startTime.minutes();
                        const height = Math.max(16, (duration / 60) * 40); // Scale height based on duration
                        const top = (startMinutes / 60) * 40; // Position based on start time
                        
                        return (
                          <div
                            key={event.id}
                            className="absolute left-0 right-0 rounded px-2 py-1 text-xs text-white font-medium overflow-hidden shadow-sm hover:shadow-md transition-shadow cursor-pointer flex items-center"
                            style={{
                              backgroundColor: event.backgroundColor,
                              borderColor: event.borderColor,
                              border: `1px solid ${event.borderColor}`,
                              top: `${top}px`,
                              height: `${height}px`,
                              zIndex: eventIndex + 1,
                            }}
                          >
                            <div className="truncate w-full text-center">{event.title}</div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  };

  const renderDayView = () => {
    const timeSlots = getTimeSlots();
    const dayEvents = calendarEvents.filter(event => 
      moment(event.start).isSame(currentDate, 'day')
    );

    return (
      <div className="h-full flex flex-col">
        {/* Date header */}
        <div className="flex border-b border-[#2b2b2e]">
          <div className="w-20 bg-[#141418] flex items-center justify-center text-xs text-[#71717a] font-medium uppercase tracking-wide">
            All day
          </div>
          <div className="flex-1 bg-[#141418] min-h-[48px] flex flex-col items-center justify-center p-2">
            <div className="text-xs text-[#71717a] font-medium uppercase tracking-wide">
              {moment(currentDate).format('ddd')}
            </div>
            <div className="text-sm font-semibold text-white">
              {moment(currentDate).format('MMM D, YYYY')}
            </div>
          </div>
        </div>

        {/* All day section */}
        <div className="flex border-b border-[#2b2b2e]">
          <div className="w-20 bg-[#141418] flex items-center justify-center text-xs text-[#71717a] font-medium uppercase tracking-wide">
            All day
          </div>
          <div className="flex-1 bg-[#141418] min-h-[32px] flex items-center px-4">
            {/* All day events would go here */}
          </div>
        </div>

        {/* Time grid */}
        <div className="flex-1 flex overflow-hidden">
          {/* Time column */}
          <div className="w-20 bg-[#0a0a0c] border-r border-[#2b2b2e]">
            {timeSlots.map(hour => (
              <div key={hour} className="h-10 border-b border-[#1a1a1c] flex items-center justify-center text-xs text-[#71717a]">
                {hour === 0 ? '12 AM' : hour === 12 ? '12 PM' : hour > 12 ? `${hour - 12} PM` : `${hour} AM`}
              </div>
            ))}
          </div>

          {/* Events column */}
          <div className="flex-1 overflow-y-auto">
            {timeSlots.map(hour => {
              const events = getEventsForTimeSlot(moment(currentDate), hour);
              const currentTime = getCurrentTime();
              const isCurrentHour = Math.floor(currentTime) === hour;
              
              return (
                <div 
                  key={hour} 
                  className={`h-10 border-b border-[#1a1a1c] relative bg-[#0a0a0c] hover:bg-[#141418] transition-colors ${
                    isCurrentHour ? 'bg-[#b71c2b]/5' : ''
                  }`}
                >
                  {isCurrentHour && (
                    <div className="absolute left-0 right-0 top-0 h-0.5 bg-[#b71c2b] z-10"></div>
                  )}
                  <div className="flex gap-2 p-1 h-full">
                    {events.map((event, eventIndex) => {
                      const startTime = moment(event.start);
                      const endTime = moment(event.end);
                      const duration = endTime.diff(startTime, 'minutes');
                      const startMinutes = startTime.minutes();
                      const height = Math.max(16, (duration / 60) * 40); // Scale height based on duration
                      const top = (startMinutes / 60) * 40; // Position based on start time
                      
                      return (
                        <div
                          key={event.id}
                          className="flex-1 rounded px-2 py-1 text-xs text-white font-medium shadow-sm hover:shadow-md transition-shadow cursor-pointer flex flex-col justify-center"
                          style={{
                            backgroundColor: event.backgroundColor,
                            borderColor: event.borderColor,
                            border: `1px solid ${event.borderColor}`,
                            minHeight: `${height}px`,
                          }}
                        >
                          <div className="font-semibold text-center">{event.title}</div>
                          <div className="text-xs opacity-90 text-center">
                            {moment(event.start).format('h:mm A')} - {moment(event.end).format('h:mm A')}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  };

  const renderMonthView = () => {
    return (
      <div className="h-full flex items-center justify-center text-[#71717a]">
        <div className="text-center">
          <CalendarIcon size={48} className="mx-auto mb-4 text-[#71717a]" />
          <div className="text-lg font-medium">Month view coming soon...</div>
          <div className="text-sm mt-2">Switch to Week or Day view to see your schedule</div>
        </div>
      </div>
    );
  };

  return (
    <div className={`${className} p-2 flex flex-col h-full`}>
      {/* Header */}
      <div className="flex items-center justify-between mb-4 flex-shrink-0">
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1">
            <button
              onClick={() => setView('month')}
              className={`flex items-center gap-1 px-4 py-2 rounded-md text-sm font-medium transition-colors ${
                view === 'month'
                  ? 'bg-[#b71c2b] text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-[#2b2b2e]'
              }`}
            >
              <Grid3X3 size={16} />
              Month
            </button>
            <button
              onClick={() => setView('week')}
              className={`flex items-center gap-1 px-4 py-2 rounded-md text-sm font-medium transition-colors ${
                view === 'week'
                  ? 'bg-[#b71c2b] text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-[#2b2b2e]'
              }`}
            >
              <CalendarIcon className="w-4 h-4" />
              Week
            </button>
            <button
              onClick={() => setView('day')}
              className={`flex items-center gap-1 px-4 py-2 rounded-md text-sm font-medium transition-colors ${
                view === 'day'
                  ? 'bg-[#b71c2b] text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-[#2b2b2e]'
              }`}
            >
              <Clock size={16} />
              Day
            </button>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1">
            <button
              onClick={navigatePrevious}
              className="p-2 rounded-md text-zinc-400 hover:text-zinc-200 hover:bg-[#2b2b2e] transition-colors"
            >
              <ChevronLeft size={18} />
            </button>
            <button
              onClick={navigateToToday}
              className="px-4 py-2 rounded-md bg-[#b71c2b] text-white text-sm font-medium hover:bg-[#9c1c2a] transition-colors shadow-sm"
            >
              Today
            </button>
            <button
              onClick={navigateNext}
              className="p-2 rounded-md text-zinc-400 hover:text-zinc-200 hover:bg-[#2b2b2e] transition-colors"
            >
              <ChevronRight size={18} />
            </button>
          </div>
          <div className="text-white font-semibold text-xl">
            {formatDateRange()}
          </div>
        </div>
      </div>

      {/* Calendar */}
      <div className="bg-[#0a0a0c] rounded-xl border border-[#2b2b2e] overflow-hidden shadow-sm flex-1 min-h-0">
        <div className="h-full overflow-y-auto">
          {view === 'week' && renderWeekView()}
          {view === 'day' && renderDayView()}
          {view === 'month' && renderMonthView()}
        </div>
      </div>
    </div>
  );
}

