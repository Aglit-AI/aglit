import { SessionHistoryTab as SharedSessionHistoryTab } from '../../../../components/shared/SessionHistoryTab';

interface BrowserProfile {
  id: string;
  name: string;
  isActive: boolean;
  lastUsed?: string;
  createdAt: string;
  usageStats?: {
    totalSessions?: number;
    completedSessions?: number;
    activeSessions?: number;
  };
}

interface SessionHistoryTabProps {
  item: BrowserProfile;
  onProfileStateChange?: () => void | Promise<void>;
}

export function SessionHistoryTab({ item, onProfileStateChange }: SessionHistoryTabProps) {
  return (
    <SharedSessionHistoryTab
      sessionType="browser"
      profileId={item.id}
      onProfileStateChange={onProfileStateChange}
      isActive={item.isActive}
      lastUsed={item.lastUsed}
      usageStats={item.usageStats}
    />
  );
}
