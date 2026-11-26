import { useCallback, useEffect, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { MobileAppModal } from '../common/MobileAppModal';
import type { MobileSignInChallenge } from '../../notifications/mobileSignInChallenge';
import { useDevicePalette } from '../../styles/devicePalette';

export function MobileSignInCodeDialog({ challenge, onClose }: {
  challenge: MobileSignInChallenge; onClose(challengeId: string): void;
}) {
  // Colors come from the shared appearance palette so the dialog follows the system light/dark setting.
  const palette = useDevicePalette();
  const [approved, setApproved] = useState(false);
  const [active, setActive] = useState(AppState.currentState === 'active');
  const expiresAt = Date.parse(challenge.expiresAt);
  const close = useCallback(() => onClose(challenge.challengeId), [challenge.challengeId, onClose]);
  useEffect(() => {
    const listener = AppState.addEventListener('change', state => {
      setActive(state === 'active');
      if (state !== 'active') setApproved(false);
    });
    return () => listener.remove();
  }, []);
  useEffect(() => {
    const timer = setTimeout(close, Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [close, expiresAt]);
  return <MobileAppModal visible={active && Date.now() < expiresAt} transparent animationType="fade" onRequestClose={close}>
    <View style={styles.backdrop}>
      <View style={[styles.dialog, { backgroundColor: palette.surface, borderColor: palette.border }]} accessibilityViewIsModal>
        <Text accessibilityRole="header" style={[styles.title, { color: palette.text }]}>Approve sign-in</Text>
        <Text style={[styles.body, { color: palette.secondary }]}>{approved
          ? `Enter this code on ${challenge.deviceLabel}.`
          : `Allow ${challenge.deviceLabel} to sign in? Approve to reveal its security code.`}</Text>
        <Text style={[styles.account, { color: palette.secondary }]}>{challenge.userEmail}</Text>
        {approved && <Text selectable accessibilityLabel={`Security code ${challenge.code.split('').join(' ')}`} style={[styles.code, { color: palette.text, backgroundColor: palette.raised }]}>{challenge.code}</Text>}
        <View style={styles.actions}>
          <Pressable accessibilityRole="button" onPress={close} style={[styles.button, { borderColor: palette.border }]}>
            <Text style={[styles.buttonText, { color: palette.text }]}>Close</Text>
          </Pressable>
          {!approved && <Pressable accessibilityRole="button" style={[styles.button, { backgroundColor: palette.action, borderColor: palette.action }]} onPress={() => {
            if (AppState.currentState === 'active' && Date.now() < expiresAt) setApproved(true);
          }}>
            <Text style={[styles.buttonText, { color: palette.onAction }]}>Approve sign-in</Text>
          </Pressable>}
        </View>
      </View>
    </View>
  </MobileAppModal>;
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'center', padding: 24, backgroundColor: 'rgba(0,0,0,0.45)' },
  dialog: { width: '100%', maxWidth: 440, alignSelf: 'center', borderRadius: 24, padding: 24, gap: 18, borderWidth: StyleSheet.hairlineWidth },
  title: { fontSize: 22, fontWeight: '600' },
  body: { fontSize: 15, lineHeight: 22 },
  account: { fontSize: 13 },
  code: { fontSize: 36, fontWeight: '600', letterSpacing: 8, textAlign: 'center', paddingVertical: 18, borderRadius: 16 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 12, marginTop: 6 },
  button: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 18, borderRadius: 24, borderWidth: 1 },
  buttonText: { fontSize: 13, fontWeight: '600' },
});
