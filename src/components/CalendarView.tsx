import React, { useState } from 'react';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import interactionPlugin from '@fullcalendar/interaction';
import { ChevronLeft, ChevronRight, Calendar, Clock, Grid3X3 } from 'lucide-react';
import './CalendarView.css';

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

type ViewType = 'dayGridMonth' | 'timeGridWeek' | 'timeGridDay';

export function CalendarView({ className = "", events = [] }: CalendarViewProps) {
  const [currentView, setCurrentView] = useState<ViewType>('timeGridWeek');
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

  // Use provided events or default events
  const calendarEvents = events.length > 0 ? events : defaultEvents;

  const handleDateSet = (dateInfo: { start: Date; end: Date; startStr: string; endStr: string; timeZone: string }) => {
    setCurrentDate(dateInfo.start);
  };

  const handleEventClick = (clickInfo: { event: { title: string; id: string } }) => {
    console.log('Event clicked:', clickInfo.event.title);
  };

  const handleDateClick = (clickInfo: { dateStr: string; date: Date }) => {
    console.log('Date clicked:', clickInfo.dateStr);
  };

  const navigateToToday = () => {
    setCurrentDate(new Date());
  };

  const navigatePrevious = () => {
    const newDate = new Date(currentDate);
    if (currentView === 'dayGridMonth') {
      newDate.setMonth(newDate.getMonth() - 1);
    } else {
      newDate.setDate(newDate.getDate() - 7);
    }
    setCurrentDate(newDate);
  };

  const navigateNext = () => {
    const newDate = new Date(currentDate);
    if (currentView === 'dayGridMonth') {
      newDate.setMonth(newDate.getMonth() + 1);
    } else {
      newDate.setDate(newDate.getDate() + 7);
    }
    setCurrentDate(newDate);
  };

  const formatDateRange = () => {
    const start = new Date(currentDate);
    const end = new Date(currentDate);
    
    if (currentView === 'dayGridMonth') {
      end.setMonth(end.getMonth() + 1);
      end.setDate(0);
      return `${start.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}`;
    } else if (currentView === 'timeGridWeek') {
      const weekStart = new Date(start);
      weekStart.setDate(start.getDate() - start.getDay());
      const weekEnd = new Date(weekStart);
      weekEnd.setDate(weekStart.getDate() + 6);
      return `${weekStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} - ${weekEnd.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
    } else {
      return start.toLocaleDateString('en-US', { 
        weekday: 'long', 
        year: 'numeric', 
        month: 'long', 
        day: 'numeric' 
      });
    }
  };

    return (
    <div className={`${className}`}>
      {/* Header */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-white">This Week's Schedule</h2>
          <div className="flex items-center gap-1">
            <button
              onClick={() => setCurrentView('dayGridMonth')}
              className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition-colors ${
                currentView === 'dayGridMonth'
                  ? 'bg-[#b71c2b] text-white'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-[#2b2b2e]'
              }`}
            >
              <Grid3X3 size={16} />
              Month
            </button>
            <button
              onClick={() => setCurrentView('timeGridWeek')}
              className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition-colors ${
                currentView === 'timeGridWeek'
                  ? 'bg-[#b71c2b] text-white'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-[#2b2b2e]'
              }`}
            >
              <Calendar size={16} />
              Week
            </button>
            <button
              onClick={() => setCurrentView('timeGridDay')}
              className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition-colors ${
                currentView === 'timeGridDay'
                  ? 'bg-[#b71c2b] text-white'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-[#2b2b2e]'
              }`}
            >
              <Clock size={16} />
              Day
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1">
            <button
              onClick={navigatePrevious}
              className="p-1 rounded-md text-zinc-400 hover:text-zinc-200 hover:bg-[#2b2b2e] transition-colors"
            >
              <ChevronLeft size={14} />
            </button>
            <button
              onClick={navigateToToday}
              className="px-2 py-1 rounded-md bg-[#b71c2b] text-white text-xs font-medium hover:bg-[#9c1c2a] transition-colors"
            >
              Today
            </button>
            <button
              onClick={navigateNext}
              className="p-1 rounded-md text-zinc-400 hover:text-zinc-200 hover:bg-[#2b2b2e] transition-colors"
            >
              <ChevronRight size={14} />
            </button>
          </div>
          <div className="text-white font-medium text-xs">
            {formatDateRange()}
          </div>
        </div>
      </div>

      {/* Calendar */}
      <div className="bg-[#0a0a0c] rounded-lg overflow-hidden h-full">
        <FullCalendar
          plugins={[dayGridPlugin, timeGridPlugin, interactionPlugin]}
          headerToolbar={false}
          initialView={currentView}
          initialDate={currentDate}
          events={calendarEvents}
          height="100%"
          aspectRatio={1.5}
          dayMaxEvents={1}
          moreLinkClick="popover"
          eventClick={handleEventClick}
          dateClick={handleDateClick}
          datesSet={handleDateSet}
          editable={true}
          selectable={true}
          selectMirror={true}
          weekends={true}
          firstDay={1}
          slotMinTime="07:00:00"
          slotMaxTime="20:00:00"
          allDaySlot={true}
          slotDuration="00:30:00"
          slotLabelInterval="01:00:00"
          expandRows={true}
          contentHeight="auto"
          eventDisplay="block"
          eventTimeFormat={{
            hour: 'numeric',
            minute: '2-digit',
            meridiem: 'short'
          }}
          views={{
            dayGridMonth: {
              dayMaxEvents: 2,
              moreLinkClick: 'popover'
            },
            timeGridWeek: {
              dayMaxEvents: 2,
              moreLinkClick: 'popover'
            },
            timeGridDay: {
              dayMaxEvents: 2,
              moreLinkClick: 'popover'
            }
          }}
          eventClassNames="cursor-pointer"
          dayCellClassNames="hover:bg-[#1a1a1c] transition-colors"
          slotLaneClassNames="border-[#2b2b2e]"
          dayHeaderClassNames="bg-[#1a1a1c] text-zinc-300 font-medium"
          nowIndicator={true}
          nowIndicatorClassNames="bg-red-500"
          businessHours={{
            daysOfWeek: [1, 2, 3, 4, 5],
            startTime: '09:00',
            endTime: '17:00',
          }}
        />
      </div>

      {/* Legend */}
      <div className="flex items-center gap-3 mt-2 text-xs text-zinc-400">
        <div className="flex items-center gap-1">
          <div className="w-2 h-2 rounded bg-[#b71c2b]"></div>
          <span>Meetings</span>
        </div>
        <div className="flex items-center gap-1">
          <div className="w-2 h-2 rounded bg-[#9c1c2a]"></div>
          <span>Reviews</span>
        </div>
        <div className="flex items-center gap-1">
          <div className="w-2 h-2 rounded bg-[#e0535f]"></div>
          <span>Client Calls</span>
        </div>
      </div>
    </div>
  );
}
