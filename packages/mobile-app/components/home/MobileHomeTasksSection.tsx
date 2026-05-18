import { ActivityIndicator, Image, ScrollView, Text, TouchableOpacity, View } from 'react-native';

import { CalendarClock, ClipboardCheck } from 'lucide-react-native';

import { useMobileTaskRunner } from '../../hooks/useMobileTaskRunner';
import type { TypedTFunction } from '../../i18n';
import { mobileAppStyles } from '../../styles/mobileAppStyles';
import type { TaskSummary } from '../../types/mobileApp';
import { formatMobileTaskTriggerHint } from '../../utils/taskTriggerHint';

type MobileHomeTasksSectionProps = {
  styles: typeof mobileAppStyles;
  t: TypedTFunction;
  sectionMaxWidth: number;
  homeTasks: TaskSummary[];
  taskCardWidth: number | `${number}%`;
};

const resolveTaskLogoUri = (task: TaskSummary): string | null => {
  const record = task as Record<string, any>;
  const preview = record.preview && typeof record.preview === 'object' ? record.preview : null;
  const candidates = [record.imageUrl, record.iconUrl, preview?.imageUrl, preview?.iconUrl];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return null;
};

export function MobileHomeTasksSection({
  styles,
  t,
  sectionMaxWidth,
  homeTasks,
  taskCardWidth,
}: MobileHomeTasksSectionProps) {
  const { runTask, runningTaskId, isRestoringSession, tasksLoading } = useMobileTaskRunner();
  if (homeTasks.length === 0) {
    return null;
  }

  return (
    <View style={[styles.section, styles.homeTasksSection, { maxWidth: sectionMaxWidth }]}>
      <View style={styles.sectionHeader}>
        <CalendarClock size={16} color="#38bdf8" strokeWidth={2.2} />
        <View>
          <Text style={styles.sectionTitle}>{t('mobileApp.tasks.title')}</Text>
          <Text style={styles.sectionSubtitle}>{t('mobileApp.tasks.subtitle')}</Text>
        </View>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.homeTasksScroller}
        style={styles.homeTasksScrollView}
        accessibilityRole="scrollbar"
        accessibilityLabel={t('mobileApp.tasks.accessibilityLabel')}
      >
        <View style={styles.homeTasksRow}>
          {homeTasks.map(task => {
            const taskName =
              typeof task.name === 'string' && task.name.trim().length > 0
                ? task.name
                : t('mobileApp.tasks.untitledTask');
            const isRunning = runningTaskId === task.id;
            const disableLaunch =
              isRestoringSession || tasksLoading || Boolean(runningTaskId) || !runTask;
            const taskLogoUri = resolveTaskLogoUri(task);
            const triggerHint = formatMobileTaskTriggerHint(task);
            return (
              <View key={task.id} style={[styles.homeTaskCard, { width: taskCardWidth }]}>
                <View style={styles.homeTaskTextWrap}>
                  <Text style={styles.homeTaskTitle} numberOfLines={1} ellipsizeMode="tail">
                    {taskName}
                  </Text>
                  <Text style={styles.homeTaskTriggerHint} numberOfLines={1} ellipsizeMode="tail">
                    {triggerHint}
                  </Text>
                </View>
                <TouchableOpacity
                  style={[
                    styles.homeTaskRunButton,
                    disableLaunch && styles.homeTaskRunButtonDisabled,
                  ]}
                  disabled={disableLaunch}
                  onPress={() => {
                    if (!runTask) {
                      return;
                    }
                    void runTask(task);
                  }}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityLabel={t('mobileApp.tasks.launchTask', { name: taskName })}
                  accessibilityHint={t('mobileApp.tasks.runNowHint')}
                >
                  {isRunning ? (
                    <ActivityIndicator size="small" color="#bae6fd" />
                  ) : taskLogoUri ? (
                    <Image source={{ uri: taskLogoUri }} style={styles.homeTaskRunButtonLogo} />
                  ) : (
                    <ClipboardCheck size={14} color="#bae6fd" strokeWidth={2.3} />
                  )}
                </TouchableOpacity>
              </View>
            );
          })}
        </View>
      </ScrollView>
    </View>
  );
}
