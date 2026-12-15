import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import {
  getMobileAnalyticsConsent,
  setMobileAnalyticsConsent,
  type MobileAnalyticsConsent,
} from '../../analytics';
import { useDevicePalette } from '../../styles/devicePalette';

export function MobileAnalyticsChoice({ disabled, onSavingChange }: {
  disabled: boolean;
  onSavingChange: (saving: boolean) => void;
}) {
  const palette = useDevicePalette();
  const [choice, setChoice] = useState<MobileAnalyticsConsent | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void getMobileAnalyticsConsent().then(value => {
      if (active) setChoice(value);
    });
    return () => { active = false; };
  }, []);

  const blocked = disabled || saving || choice === null;
  const choose = async (allow: boolean) => {
    if (blocked) return;
    setSaving(true);
    onSavingChange(true);
    setFailed(false);
    try {
      await setMobileAnalyticsConsent(allow);
      setChoice(allow ? 'granted' : 'denied');
    } catch {
      setFailed(true);
      setChoice('pending');
    } finally {
      setSaving(false);
      onSavingChange(false);
    }
  };

  const button = (allow: boolean, label: string) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: blocked, busy: saving }}
      disabled={blocked}
      onPress={() => void choose(allow)}
      style={{
        minHeight: 48, justifyContent: 'center', alignItems: 'center',
        paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12,
        borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surface,
      }}
    >
      <Text style={{ fontSize: 16, fontWeight: '600', color: palette.link }}>{label}</Text>
    </Pressable>
  );

  const status = saving ? 'Saving…' : choice === null ? 'Loading…'
    : choice === 'granted' ? 'On' : choice === 'denied' ? 'Off' : 'Off by default';

  return (
    <View style={{ gap: 12, paddingTop: 18, borderTopColor: palette.border, borderTopWidth: 1 }}>
      <Text accessibilityRole="header" style={{ fontSize: 17, fontWeight: '700', color: palette.text }}>
        App analytics
      </Text>
      <Text style={{ color: palette.secondary, fontSize: 15 }}>
        Help improve Aglit by sharing app usage and error categories with Google Firebase on this device.
        This is optional. You can change your choice here at any time. Changes apply immediately.
      </Text>
      {failed ? (
        <Text accessibilityRole="alert" style={{ color: palette.danger }}>
          Couldn’t confirm your analytics choice. Please try again.
        </Text>
      ) : (
        <Text accessibilityLiveRegion="polite" style={{ color: palette.text, fontWeight: '600' }}>
          App analytics · {status}
        </Text>
      )}
      {choice !== 'granted' && button(true, 'Allow app analytics')}
      {choice !== 'denied' && button(false, choice === 'granted' ? 'Turn off app analytics' : 'Keep analytics off')}
    </View>
  );
}
