// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { type PublicApiSchema, isTeamRole, teamRoleLabel, teamRoleDescription } from '@aglit-ai/types';
import { PublicApiClientError } from '@aglit-ai/public-api-client';
import { useDevicePalette } from '../../../../packages/mobile-app/styles/devicePalette';
import type { createMobilePublicApiClient } from '../../../../packages/mobile-app/lib/publicApiClient';

type Invitation = PublicApiSchema.components['schemas']['PublicApiTeamInvitation'];
type Props = {
  teamId: string;
  email: string | null;
  client: ReturnType<typeof createMobilePublicApiClient>;
  onSignIn: () => void;
  onDecline: () => void;
  onContinue: (invitation: Invitation) => Promise<void>;
};

/** User-global API only: invitees need no employee/device session to join. */
export function MobileTeamInvitationPage({ teamId, email, client, onSignIn, onDecline, onContinue }: Props) {
  const palette = useDevicePalette();
  const styles = useMemo(() => createStyles(palette), [palette]);
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [busy, setBusy] = useState(true);
  const [rejected, setRejected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setInvitation(null);
    setError(null);
    void client.invoke('/companies/teams/:teamId/invitation', { teamId }, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        setInvitation(result);
      })
      .catch(failure => {
        if (controller.signal.aborted) return;
        if (failure instanceof PublicApiClientError && failure.status === 401) onSignIn();
        else if (failure instanceof PublicApiClientError && failure.status === 403)
          setError('This team invitation is unavailable for your account. Try a different email.');
        else setError('Unable to load your invitation. Please open the invitation again.');
      })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [client, email, onSignIn, teamId]);
  const accept = async () => {
    if (busy || !invitation || !isTeamRole(invitation.role)) return;
    setBusy(true);
    setError(null);
    try {
      setInvitation(await client.invoke('/companies/teams/:teamId/accept', { teamId, expectedRevision: invitation.revision }));
    } catch (failure) {
      if (failure instanceof PublicApiClientError && failure.status === 401) onSignIn();
      else if (failure instanceof PublicApiClientError && failure.status === 409) {
        try {
          setInvitation(await client.invoke('/companies/teams/:teamId/invitation', { teamId }));
          setError('The invitation changed. Review the role before accepting.');
        } catch {
          setInvitation(null);
          setError('Unable to refresh this invitation. Open it again to check your role.');
        }
      } else setError('Unable to accept your invitation. Please try accepting again.');
    } finally { setBusy(false); }
  };
  const reject = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await client.invoke('/companies/teams/:teamId/reject', { teamId });
      setInvitation(null);
      setRejected(true);
    } catch { setError('Unable to reject your invitation. Please try again.'); }
    finally { setBusy(false); }
  };
  const continueWithTeam = async () => {
    if (!invitation) return;
    setBusy(true);
    setError(null);
    try { await onContinue(invitation); }
    catch { setError('You have joined the team. Please try opening it again.'); }
    finally { setBusy(false); }
  };
  return (
    <SafeAreaView style={styles.page}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.brand}>Aglit</Text>
        {email ? <Text style={styles.secondary}>Signed in as {email}</Text> : null}
        {invitation ? <>
          <Text accessibilityRole="header" style={styles.title}>{invitation.status === 'accepted'
            ? 'You’re on the team' : 'Join ' + invitation.teamName}</Text>
          {invitation.administratorName && <Text style={styles.secondary}>Team admin · {invitation.administratorName}</Text>}
          {isTeamRole(invitation.role) ? <View style={styles.role}>
            <Text style={styles.roleTitle}>Your role · {teamRoleLabel[invitation.role]}</Text>
            <Text style={styles.description}>{teamRoleDescription[invitation.role]}</Text>
          </View> : <Text style={styles.description}>Role unavailable. Reopen the invitation to check your role.</Text>}
          <Text style={styles.secondary}>If asked for an access code, get it from someone at a team computer.</Text>
          <TouchableOpacity accessibilityRole="button" disabled={busy || (invitation.status !== 'accepted' && !isTeamRole(invitation.role))} style={styles.button}
            onPress={() => void (invitation.status === 'accepted' ? continueWithTeam() : accept())}>
            <Text style={styles.buttonText}>{busy ? 'Please wait…' : invitation.status === 'accepted'
              ? `Continue with ${invitation.managerName}` : isTeamRole(invitation.role) ? 'Join as ' + teamRoleLabel[invitation.role] : 'Role unavailable'}</Text>
          </TouchableOpacity>
          {invitation.canDecline ? <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={() => void reject()}><Text style={styles.link}>Reject invitation</Text></TouchableOpacity> : null}
        </> : rejected ? <Text style={styles.description}>Invitation rejected.</Text> : busy ? <ActivityIndicator accessibilityLabel="Loading invitation" /> : null}
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={onSignIn}>
          <Text style={styles.link}>Switch account</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}
const createStyles = (palette: ReturnType<typeof useDevicePalette>) => StyleSheet.create({
  page: { flex: 1, backgroundColor: palette.canvas },
  content: { flexGrow: 1, justifyContent: 'center', padding: 28, gap: 20 },
  brand: { fontSize: 20, fontWeight: '700', color: palette.text },
  title: { fontSize: 28, fontWeight: '600', color: palette.text },
  role: { gap: 4 },
  roleTitle: { fontSize: 17, fontWeight: '600', color: palette.text },
  description: { fontSize: 16, lineHeight: 24, color: palette.secondary },
  secondary: { fontSize: 14, color: palette.secondary },
  button: { backgroundColor: palette.action, padding: 16, borderRadius: 12 },
  buttonText: { color: palette.onAction, textAlign: 'center', fontSize: 16 },
  error: { color: palette.danger, fontSize: 14 },
  link: { textDecorationLine: 'underline', color: palette.text },
});
