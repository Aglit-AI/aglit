import { useMemo } from 'react';
import type { ImageSourcePropType } from 'react-native';
import { ActivityIndicator, Image, ScrollView, Text, TouchableOpacity, View } from 'react-native';

import { CalendarClock, ClipboardCheck } from 'lucide-react-native';

import { useMobileTaskRunner } from '../../hooks/useMobileTaskRunner';
import type { TypedTFunction } from '../../i18n';
import { buildProtectedAssetImageSource } from '../../lib/mobilePreviewHelpers';
import { mobileAppStyles } from '../../styles/mobileAppStyles';
import type { TaskSummary } from '../../types/mobileApp';
import { formatMobileTaskTriggerHint } from '../../utils/taskTriggerHint';

type MobileHomeTasksSectionProps = {
  styles: typeof mobileAppStyles;
  t: TypedTFunction;
  sectionMaxWidth: number;
  themeStyles: {
    gradientColors: [string, string, string];
  };
  homeTasks: TaskSummary[];
  homeTasksLoading: boolean;
  taskCardWidth: number | `${number}%`;
  taskIconRequestHeaders: Record<string, string>;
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
  themeStyles,
  homeTasks,
  homeTasksLoading,
  taskCardWidth,
  taskIconRequestHeaders,
}: MobileHomeTasksSectionProps) {
  const { runTask, runningTaskId, isRestoringSession, tasksLoading } = useMobileTaskRunner();
  const taskIconHeaders = useMemo(
    () => (Object.keys(taskIconRequestHeaders).length > 0 ? taskIconRequestHeaders : undefined),
    [taskIconRequestHeaders]
  );
  const showLoadingSkeleton = homeTasksLoading && homeTasks.length === 0;
  if (homeTasks.length === 0 && !showLoadingSkeleton) {
    return null;
  }

  return (
    <View style={[styles.section, styles.homeTasksSection, { maxWidth: sectionMaxWidth }]}>
      <View style={styles.sectionHeader}>
        <CalendarClock size={16} color={themeStyles.gradientColors[0]} strokeWidth={2.2} />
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
          {showLoadingSkeleton
            ? ['mobile-task-skeleton-1', 'mobile-task-skeleton-2', 'mobile-task-skeleton-3'].map(
                id => (
                  <View
                    key={id}
                    style={[
                      styles.homeTaskCard,
                      {
                        width: taskCardWidth,
                        borderColor: `${themeStyles.gradientColors[0]}22`,
                        backgroundColor: 'rgba(7,18,34,0.42)',
                      },
                    ]}
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                  >
                    <View style={[styles.homeTaskTextWrap, { gap: 7 }]}>
                      <View
                        style={{
                          width: '62%',
                          height: 10,
                          borderRadius: 999,
                          backgroundColor: 'rgba(226,232,240,0.12)',
                        }}
                      />
                      <View
                        style={{
                          width: '82%',
                          height: 8,
                          borderRadius: 999,
                          backgroundColor: 'rgba(125,211,252,0.1)',
                        }}
                      />
                    </View>
                    <View
                      style={[
                        styles.homeTaskRunButton,
                        {
                          borderColor: `${themeStyles.gradientColors[0]}2e`,
                          backgroundColor: `${themeStyles.gradientColors[0]}14`,
                        },
                      ]}
                    />
                  </View>
                )
              )
            : homeTasks.map(task => {
                const taskName =
                  typeof task.name === 'string' && task.name.trim().length > 0
                    ? task.name
                    : t('mobileApp.tasks.untitledTask');
                const isRunning = runningTaskId === task.id;
                const disableLaunch =
                  isRestoringSession || tasksLoading || Boolean(runningTaskId) || !runTask;
                const taskLogoUri = resolveTaskLogoUri(task);
                const taskLogoSource: ImageSourcePropType | undefined = taskLogoUri
                  ? buildProtectedAssetImageSource(taskLogoUri, taskIconHeaders)
                  : undefined;
                const triggerHint = formatMobileTaskTriggerHint(task);
                return (
                  <View
                    key={task.id}
                    style={[
                      styles.homeTaskCard,
                      {
                        width: taskCardWidth,
                        borderColor: `${themeStyles.gradientColors[0]}2e`,
                      },
                    ]}
                  >
                    <View style={styles.homeTaskTextWrap}>
                      <Text style={styles.homeTaskTitle} numberOfLines={1} ellipsizeMode="tail">
                        {taskName}
                      </Text>
                      <Text
                        style={styles.homeTaskTriggerHint}
                        numberOfLines={1}
                        ellipsizeMode="tail"
                      >
                        {triggerHint}
                      </Text>
                    </View>
                    <TouchableOpacity
                      style={[
                        styles.homeTaskRunButton,
                        {
                          borderColor: `${themeStyles.gradientColors[0]}61`,
                          backgroundColor: `${themeStyles.gradientColors[0]}1f`,
                        },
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
                      ) : taskLogoSource ? (
                        <Image source={taskLogoSource} style={styles.homeTaskRunButtonLogo} />
                      ) : (
                        <ClipboardCheck
                          size={14}
                          color={themeStyles.gradientColors[2]}
                          strokeWidth={2.3}
                        />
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
