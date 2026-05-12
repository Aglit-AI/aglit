import type { ImageSourcePropType } from 'react-native';
import { ActivityIndicator, Image, ScrollView, Text, TouchableOpacity, View } from 'react-native';

import { CalendarClock, ClipboardCheck } from 'lucide-react-native';

import { useMobileTaskRunner } from '../../hooks/useMobileTaskRunner';
import type { TypedTFunction } from '../../i18n';
import { buildProtectedAssetImageSource } from '../../lib/mobilePreviewHelpers';
import { mobileAppStyles } from '../../styles/mobileAppStyles';
import type { TaskSummary } from '../../types/mobileApp';

type MobileHomeTasksSectionProps = {
  styles: typeof mobileAppStyles;
  t: TypedTFunction;
  sectionMaxWidth: number;
  homeTasks: TaskSummary[];
  taskCardWidth: number | `${number}%`;
  resolveRenderableAssetUrl: (value?: string | null) => string | undefined;
  imageRequestHeaders?: Record<string, string>;
  workspaceLogoUrl?: string | null;
};

const buildImageSource = (
  uri?: string | null,
  imageRequestHeaders?: Record<string, string>
): ImageSourcePropType | undefined =>
  buildProtectedAssetImageSource(uri, imageRequestHeaders);

const readPreviewString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const resolveTaskIconUrl = (task: TaskSummary): string | null => {
  const record = task as unknown as Record<string, unknown>;
  const topLevelPreview =
    record.preview && typeof record.preview === 'object'
      ? (record.preview as Record<string, unknown>)
      : null;
  const directIcon = readPreviewString(record.icon);
  if (directIcon) {
    return directIcon;
  }
  const directImage = readPreviewString(record.imageUrl);
  if (directImage) {
    return directImage;
  }
  const sequence =
    record.sequence && typeof record.sequence === 'object'
      ? (record.sequence as Record<string, unknown>)
      : null;
  const tool =
    sequence?.tool && typeof sequence.tool === 'object'
      ? (sequence.tool as Record<string, unknown>)
      : null;
  const config =
    tool?.config && typeof tool.config === 'object'
      ? (tool.config as Record<string, unknown>)
      : null;
  const metadata =
    config?.metadata && typeof config.metadata === 'object'
      ? (config.metadata as Record<string, unknown>)
      : null;
  const preview =
    topLevelPreview ??
    (metadata?.uiPreview && typeof metadata.uiPreview === 'object'
      ? (metadata.uiPreview as Record<string, unknown>)
      : null);

  return readPreviewString(preview?.iconUrl) ?? readPreviewString(preview?.imageUrl) ?? null;
};

export function MobileHomeTasksSection({
  styles,
  t,
  sectionMaxWidth,
  homeTasks,
  taskCardWidth,
  resolveRenderableAssetUrl,
  imageRequestHeaders,
  workspaceLogoUrl,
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
            const rawTaskIconUrl = resolveTaskIconUrl(task) ?? workspaceLogoUrl;
            const taskIconUrl = resolveRenderableAssetUrl(rawTaskIconUrl) ?? rawTaskIconUrl;
            const taskIconSource = buildImageSource(taskIconUrl, imageRequestHeaders);
            const isRunning = runningTaskId === task.id;
            const disableLaunch =
              isRestoringSession || tasksLoading || Boolean(runningTaskId) || !runTask;
            return (
              <View key={task.id} style={[styles.homeTaskCard, { width: taskCardWidth }]}>
                <Text style={styles.homeTaskTitle} numberOfLines={1} ellipsizeMode="tail">
                  {taskName}
                </Text>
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
                  ) : taskIconSource ? (
                    <Image
                      source={taskIconSource}
                      style={{ width: 16, height: 16, borderRadius: 4 }}
                      resizeMode="contain"
                    />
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
