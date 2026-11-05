import { useEffect, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { MobileAppModal } from '../common/MobileAppModal';
import type { MobileSignInChallenge } from '../../notifications/mobileSignInChallenge';

export function MobileSignInCodeDialog({ challenge, onClose }: {
  challenge: MobileSignInChallenge; onClose(): void;
}) {
  const [approved, setApproved] = useState(false);
  const [active, setActive] = useState(AppState.currentState === 'active');
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    const listener = AppState.addEventListener('change', state => {
      setActive(state === 'active');
      setApproved(false);
      setNow(Date.now());
    });
    return () => { clearInterval(timer); listener.remove(); };
  }, []);
  useEffect(() => {
    const timer = setTimeout(onClose, Math.max(0, Date.parse(challenge.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [challenge.expiresAt, onClose]);
  const valid = now < Date.parse(challenge.expiresAt);
  return <MobileAppModal visible={active && valid} transparent animationType="fade" onRequestClose={onClose}>
    <View style={styles.backdrop}>
      <View style={styles.dialog} accessibilityViewIsModal>
        <Text accessibilityRole="header" style={styles.title}>Approve sign-in</Text>
        <Text style={styles.body}>{approved
          ? `Enter this code on ${challenge.deviceLabel}.`
          : `Allow ${challenge.deviceLabel} to sign in? Approve to reveal its security code.`}</Text>
        <Text style={styles.account}>{challenge.userEmail}</Text>
        {approved && <Text selectable accessibilityLabel={`Security code ${challenge.code.split('').join(' ')}`} style={styles.code}>{challenge.code}</Text>}
        <View style={styles.actions}>
          <Pressable accessibilityRole="button" onPress={onClose} style={styles.button}>
            <Text style={styles.buttonText}>Close</Text>
          </Pressable>
          {!approved && <Pressable accessibilityRole="button" style={[styles.button, styles.primary]} onPress={() => {
            if (AppState.currentState === 'active' && Date.now() < Date.parse(challenge.expiresAt)) setApproved(true);
          }}>
            <Text style={[styles.buttonText, styles.primaryText]}>Approve sign-in</Text>
          </Pressable>}
        </View>
      </View>
    </View>
  </MobileAppModal>;
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'center', padding: 24, backgroundColor: 'rgba(0,0,0,0.45)' },
  dialog: { width: '100%', maxWidth: 440, alignSelf: 'center', borderRadius: 24, padding: 24, gap: 18, backgroundColor: '#fff' },
  title: { fontSize: 22, fontWeight: '600', color: '#171717' },
  body: { fontSize: 15, lineHeight: 22, color: '#525252' },
  account: { fontSize: 13, color: '#737373' },
  code: { fontSize: 36, fontWeight: '600', letterSpacing: 8, textAlign: 'center', color: '#171717', paddingVertical: 18, backgroundColor: '#fafafa', borderRadius: 16 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 12, marginTop: 6 },
  button: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 18, borderRadius: 24, borderWidth: 1, borderColor: '#e5e5e5' },
  buttonText: { fontSize: 13, fontWeight: '600', color: '#404040' },
  primary: { backgroundColor: '#171717', borderColor: '#171717' },
  primaryText: { color: '#fff' },
});
