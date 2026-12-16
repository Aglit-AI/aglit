import { reloadAppAsync } from 'expo';
import * as SecureStore from 'expo-secure-store';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { accountServerOrigin } from '../../../host-setup-shared/src/account-server/controller';
import { MOBILE_ACCOUNT_SERVER_RETURN_TO_LOGIN_KEY, mobileAccountServerAllowsLoopback, readMobileAccountServer } from '../../config/accountServerSelection';
import { DEFAULT_ACCOUNT_SERVER_ORIGIN } from '../../config/mobileRuntimeConfig';
import { MOBILE_PINNED_APP_ORIGIN } from '../../config/mobileAppIdentity';
import { mobileAccountServerController } from '../../on-device-computer/accountServer';
import { MobileAnalyticsChoice } from './MobileAnalyticsChoice';
import { useDevicePalette } from '../../styles/devicePalette';

export function MobileAccountServerSetup({ onSaved, onDismiss, signOut, deleteAccount }: {
  onSaved: () => void;
  onDismiss?: () => void;
  signOut?: () => Promise<boolean>;
  deleteAccount?: () => Promise<boolean>;
}) {
  const palette = useDevicePalette();
  const [open, setOpen] = useState(Boolean(onDismiss));
  const [draft, setDraft] = useState(() => readMobileAccountServer().origin ?? DEFAULT_ACCOUNT_SERVER_ORIGIN);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const show = () => {
    setDraft(readMobileAccountServer().origin ?? DEFAULT_ACCOUNT_SERVER_ORIGIN);
    setError('');
    setOpen(true);
  };

  const close = () => {
    if (!busy) { setOpen(false); onDismiss?.(); }
  };

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const origin = draft.trim() ? accountServerOrigin(draft, mobileAccountServerAllowsLoopback) : '';
      if (MOBILE_PINNED_APP_ORIGIN && origin && origin !== MOBILE_PINNED_APP_ORIGIN) throw Error('This development app is pinned to its development server.');
      if ((origin || DEFAULT_ACCOUNT_SERVER_ORIGIN) === (readMobileAccountServer().origin ?? DEFAULT_ACCOUNT_SERVER_ORIGIN)) {
        close();
        return;
      }
      if (signOut) {
        if (origin && origin !== DEFAULT_ACCOUNT_SERVER_ORIGIN) {
          await mobileAccountServerController.run({ action: 'inspect_account_server', server_url: origin });
        }
        if (!await signOut()) return;
      }
      const result = await mobileAccountServerController.run({
        action: 'set_account_server',
        server_url: origin === DEFAULT_ACCOUNT_SERVER_ORIGIN ? '' : origin,
      });
      if (result.restartRequired) {
        try {
          // API origins and storage keys are initialized from the saved selection.
          await SecureStore.setItemAsync(MOBILE_ACCOUNT_SERVER_RETURN_TO_LOGIN_KEY, '1');
          await reloadAppAsync('Apply account server');
        } catch {
          setError('Server saved. Reopen Aglit to apply it.');
          return;
        }
      }
      setOpen(false);
      onSaved();
      onDismiss?.();
    } catch (failure) {
      setError(failure instanceof SyntaxError
        ? 'This address did not return Aglit sign-in options. Enter your company’s account server URL, not its website.'
        : failure instanceof Error ? failure.message : 'Could not save the account server.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {!onDismiss && <Pressable accessibilityRole="button" onPress={show} style={{ padding: 14, alignSelf: 'center' }}>
        <Text style={{ fontSize: 13, fontWeight: '600', color: palette.link }}>Account server and privacy</Text>
      </Pressable>}
      <Modal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={close}>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          style={{ backgroundColor: palette.canvas }}
          contentContainerStyle={{ padding: 24, paddingTop: 48, gap: 22 }}
        >
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Pressable accessibilityRole="button" disabled={busy} onPress={close} style={{ minHeight: 44, justifyContent: 'center' }}>
              <Text style={{ color: palette.link }}>Close</Text>
            </Pressable>
            <Text accessibilityRole="header" style={{ flexShrink: 1, textAlign: 'center', fontSize: 17, fontWeight: '700', color: palette.text }}>
              Account settings
            </Text>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => void save()} style={{ minHeight: 44, justifyContent: 'center' }}>
              <Text style={{ color: palette.link, opacity: busy ? 0.5 : 1 }}>{busy ? 'Saving…' : signOut ? 'Sign out and switch' : 'Save'}</Text>
            </Pressable>
          </View>
          <TextInput
            accessibilityLabel="Account server URL"
            value={draft}
            onChangeText={text => { setDraft(text); setError(''); }}
            onSubmitEditing={() => void save()}
            editable={!busy}
            placeholder="https://aglit.company.com"
            placeholderTextColor={palette.secondary}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="done"
            style={{
              borderWidth: 1, borderColor: palette.border, borderRadius: 12, padding: 14,
              backgroundColor: palette.surface, color: palette.text, fontSize: 15,
            }}
          />
          {error ? <Text accessibilityRole="alert" style={{ color: palette.danger }}>{error}</Text> : null}
          <Text style={{ color: palette.secondary, fontSize: 12 }}>Leave blank to use the app’s default server: {DEFAULT_ACCOUNT_SERVER_ORIGIN}.</Text>
          {open && <MobileAnalyticsChoice disabled={busy} onSavingChange={setBusy} />}
          {deleteAccount && <Pressable accessibilityRole="button" disabled={busy} onPress={async () => {
            setBusy(true);
            setError('');
            try {
              if (await deleteAccount()) onDismiss?.();
            } catch {
              setError('Deletion could not be confirmed. Check your account and billing before retrying.');
            } finally { setBusy(false); }
          }} style={{ paddingVertical: 14 }}>
            <Text style={{ color: palette.danger }}>Delete account</Text>
          </Pressable>}
          {signOut && <Pressable accessibilityRole="button" disabled={busy} onPress={async () => {
            setBusy(true);
            try { if (await signOut()) onDismiss?.(); } finally { setBusy(false); }
          }} style={{ paddingVertical: 12 }}>
            <Text style={{ color: palette.link }}>Sign out without changing server</Text>
          </Pressable>}
        </ScrollView>
      </Modal>
    </>
  );
}
