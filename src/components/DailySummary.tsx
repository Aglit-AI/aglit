import React, { useState, useEffect } from 'react';
import { Calendar, Clock, Users, Target } from 'lucide-react';
import ReactMarkdown from 'react-markdown';

interface DailySummaryProps {
  events: Array<{
    id: string;
    title: string;
    start: Date;
    end: Date;
    backgroundColor: string;
    borderColor: string;
  }>;
  className?: string;
}

interface SummaryData {
  summary: string;
  meetingCount: number;
  totalDuration: number;
  nextMeeting?: string;
  busyHours: string[];
}

export function DailySummary({ events, className = "" }: DailySummaryProps) {
  const [summary, setSummary] = useState<SummaryData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    generateDailySummary();
  }, [events]);

  const generateDailySummary = async () => {
    setLoading(true);
    
    try {
      // Calculate summary data
      const today = new Date();
      const todayEvents = events.filter(event => {
        const eventDate = new Date(event.start);
        return eventDate.toDateString() === today.toDateString();
      });

      const meetingCount = todayEvents.length;
      const totalDuration = todayEvents.reduce((total, event) => {
        const start = new Date(event.start);
        const end = new Date(event.end);
        return total + (end.getTime() - start.getTime()) / (1000 * 60 * 60); // hours
      }, 0);

      const nextMeeting = todayEvents
        .filter(event => new Date(event.start) > new Date())
        .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime())[0];

      const busyHours = todayEvents.map(event => {
        const start = new Date(event.start);
        return `${start.getHours()}:${start.getMinutes().toString().padStart(2, '0')}`;
      });

      // Generate AI summary using LLM service
      const eventDescriptions = todayEvents.map(event => {
        const start = new Date(event.start);
        const end = new Date(event.end);
        const startTime = start.toLocaleTimeString('en-US', { 
          hour: 'numeric', 
          minute: '2-digit',
          hour12: true 
        });
        const endTime = end.toLocaleTimeString('en-US', { 
          hour: 'numeric', 
          minute: '2-digit',
          hour12: true 
        });
        return `${event.title} (${startTime} - ${endTime})`;
      }).join(', ');

      const prompt = `Generate a brief, friendly summary of today's schedule. Today's events: ${eventDescriptions || 'No events scheduled'}. 
      
      Please provide a concise summary (2-3 sentences) that includes:
      - A positive outlook on the day
      - Mention of key meetings or events
      - Any time management tips if there are many meetings
      
      Keep it conversational and encouraging.`;

      // Call LLM service via IPC
      if (window.electronAPI?.chat) {
        try {
          const response = await window.electronAPI.chat({
            provider: 'openai',
            messages: [
              { role: 'system', content: 'You are a helpful assistant that provides brief, friendly daily schedule summaries.' },
              { role: 'user', content: prompt }
            ],
            model: 'gpt-4o-mini'
          });

          const aiSummary = response.text || '';

          setSummary({
            summary: aiSummary,
            meetingCount,
            totalDuration,
            nextMeeting: nextMeeting ? nextMeeting.title : undefined,
            busyHours
          });
        } catch (error) {
          console.error('Failed to generate AI summary:', error);
          // Fallback to basic summary
          setSummary({
            summary: todayEvents.length > 0 
              ? `You have ${meetingCount} meeting${meetingCount > 1 ? 's' : ''} today totaling ${totalDuration.toFixed(1)} hours.`
              : 'You have a free day ahead with no scheduled meetings.',
            meetingCount,
            totalDuration,
            nextMeeting: nextMeeting ? nextMeeting.title : undefined,
            busyHours
          });
        }
      } else {
        // Fallback when LLM service is not available
        setSummary({
          summary: todayEvents.length > 0 
            ? `You have ${meetingCount} meeting${meetingCount > 1 ? 's' : ''} today totaling ${totalDuration.toFixed(1)} hours.`
            : 'You have a free day ahead with no scheduled meetings.',
          meetingCount,
          totalDuration,
          nextMeeting: nextMeeting ? nextMeeting.title : undefined,
          busyHours
        });
      }
    } catch (error) {
      console.error('Error generating daily summary:', error);
      setSummary({
        summary: 'Unable to load today\'s schedule summary.',
        meetingCount: 0,
        totalDuration: 0,
        busyHours: []
      });
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <div className={`${className}`}>
        <div className="text-sm text-zinc-400">
          Generating your daily summary...
        </div>
      </div>
    );
  }

  if (!summary) {
    return null;
  }

  return (
    <div className={`${className}`}>
      {summary.meetingCount > 0 && (
        <div className="flex items-center gap-4 text-xs">
          <div className="flex items-center gap-1 text-zinc-400">
            <Calendar size={12} className="text-[#b71c2b]" />
            <span>{summary.meetingCount} meeting{summary.meetingCount > 1 ? 's' : ''}</span>
          </div>
          <div className="flex items-center gap-1 text-zinc-400">
            <Clock size={12} className="text-[#9c1c2a]" />
            <span>{summary.totalDuration.toFixed(1)}h</span>
          </div>
          {summary.nextMeeting && (
            <div className="flex items-center gap-1 text-zinc-400">
              <Target size={12} className="text-[#e0535f]" />
              <span>Next: {summary.nextMeeting}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
