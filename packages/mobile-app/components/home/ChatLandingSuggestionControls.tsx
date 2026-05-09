import React from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  View,
} from 'react-native';

import { LinearGradient } from 'expo-linear-gradient';
import { RefreshCw, Sparkles } from 'lucide-react-native';
import { MobileAppModal } from '../common/MobileAppModal';

type ChatLandingSuggestionControlsProps = {
  refreshing: boolean;
  personalizationRunning: boolean;
  personalizeDialogOpen: boolean;
  onOpenPersonalizeDialog: () => void;
  onClosePersonalizeDialog: () => void;
  onShuffle: () => void;
  onPersonalize: () => void;
};

export function ChatLandingSuggestionControls({
  refreshing,
  personalizationRunning,
  personalizeDialogOpen,
  onOpenPersonalizeDialog,
  onClosePersonalizeDialog,
  onShuffle,
  onPersonalize,
}: ChatLandingSuggestionControlsProps) {
  return (
    <>
      <View style={styles.row}>
        <TouchableOpacity
          style={[styles.iconButton, refreshing && styles.iconButtonDisabled]}
          onPress={onShuffle}
          activeOpacity={0.88}
          disabled={refreshing}
          accessibilityRole="button"
          accessibilityLabel="Shuffle suggestions"
        >
          {refreshing ? (
            <ActivityIndicator size="small" color="#e0f2fe" />
          ) : (
            <RefreshCw size={16} color="#e0f2fe" strokeWidth={2.2} />
          )}
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.iconButton, refreshing && styles.iconButtonDisabled]}
          onPress={onOpenPersonalizeDialog}
          activeOpacity={0.88}
          disabled={refreshing}
          accessibilityRole="button"
          accessibilityLabel="Personalize suggestions"
        >
          <Sparkles size={16} color="#e0f2fe" strokeWidth={2.2} />
        </TouchableOpacity>
      </View>

      <MobileAppModal
        transparent
        animationType="fade"
        visible={personalizeDialogOpen}
        onRequestClose={onClosePersonalizeDialog}
      >
        <TouchableWithoutFeedback onPress={onClosePersonalizeDialog}>
          <View style={styles.overlay}>
            <TouchableWithoutFeedback>
              <View style={styles.sheet}>
                <Text style={styles.title}>Personalize suggestions</Text>
                <Text style={styles.description}>
                  Generate personalized music, backgrounds, task suggestions, and suggested meals
                  based on your browser history, chat history, and opened apps.
                </Text>
                <View style={styles.actions}>
                  <TouchableOpacity
                    style={styles.secondaryButton}
                    onPress={onClosePersonalizeDialog}
                    activeOpacity={0.88}
                  >
                    <Text style={styles.secondaryButtonText}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.primaryButton,
                      (refreshing || personalizationRunning) && styles.primaryButtonDisabled,
                    ]}
                    onPress={onPersonalize}
                    activeOpacity={0.9}
                    disabled={refreshing || personalizationRunning}
                  >
                    <LinearGradient
                      colors={['#0f766e', '#0891b2', '#38bdf8']}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 1 }}
                      style={styles.primaryButtonGradient}
                    >
                      <Text style={styles.primaryButtonText}>
                        {refreshing
                          ? 'Starting...'
                          : personalizationRunning
                            ? 'Running...'
                            : 'Personalize'}
                      </Text>
                    </LinearGradient>
                  </TouchableOpacity>
                </View>
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </MobileAppModal>
    </>
  );
}

const styles = StyleSheet.create({
  row: {
    marginTop: 8,
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
  iconButton: {
    height: 32,
    width: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(125,211,252,0.2)',
    backgroundColor: 'rgba(2,6,23,0.76)',
  },
  iconButtonDisabled: {
    opacity: 0.5,
  },
  overlay: {
    flex: 1,
    justifyContent: 'center',
    backgroundColor: 'rgba(2,6,23,0.68)',
    padding: 20,
  },
  sheet: {
    borderRadius: 24,
    borderWidth: 1,
    borderColor: 'rgba(125,211,252,0.18)',
    backgroundColor: '#020617',
    padding: 18,
  },
  title: {
    color: '#f8fafc',
    fontSize: 18,
    fontWeight: '700',
  },
  description: {
    marginTop: 10,
    color: '#cbd5e1',
    fontSize: 14,
    lineHeight: 20,
  },
  actions: {
    marginTop: 18,
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
  },
  secondaryButton: {
    justifyContent: 'center',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.22)',
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  secondaryButtonText: {
    color: '#cbd5e1',
    fontSize: 14,
    fontWeight: '600',
  },
  primaryButton: {
    overflow: 'hidden',
    borderRadius: 14,
  },
  primaryButtonDisabled: {
    opacity: 0.7,
  },
  primaryButtonGradient: {
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  primaryButtonText: {
    color: '#eff6ff',
    fontSize: 14,
    fontWeight: '700',
  },
});
