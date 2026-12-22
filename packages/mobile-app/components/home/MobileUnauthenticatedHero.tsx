import {useDevicePalette} from '../../styles/devicePalette';
import {Fragment, useEffect, useRef, useState, type ReactNode} from 'react';
import {useLoginProviders} from '../../../host-setup-shared/src/account-server/useLoginProviders';
import {API_BASE_URL} from '../../config/mobileRuntimeConfig';
import {readMobileAccountServer} from '../../config/accountServerSelection';
import {mobileAccountServerController} from '../../on-device-computer/accountServer';
import { ActivityIndicator, AppState, Platform, Text, TouchableOpacity, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

type MobileUnauthenticatedHeroProps = {
  styles: Record<string, any>;
  titleFirstAccent: string;
  titleFirstRest: string;
  titleSecondAccent: string;
  titleSecondRest: string;
  titleThirdAccent: string;
  titleThirdRest: string;
  subtitle: string;
  requirementNote?: string;
  onViewPlans?: () => void;
  authError: string | null;
  isSigningIn: boolean;
  isAppleAuthAvailable: boolean;
  onSignIn: () => void;
  onShowEmailLogin: () => void;
  onAppleSignIn: () => void;
  onOpenTerms: () => void;
  onOpenPrivacy: () => void;
  termsLabel: string;
  privacyLabel: string;
  googleLabel: string;
  emailLabel: string;
  appleLabel: string;
  copyrightLabel: string;
  logoBadge: ReactNode;
  showSocialButtons?: boolean;
};

export function MobileUnauthenticatedHero({
  styles,
  titleFirstAccent,
  titleFirstRest,
  titleSecondAccent,
  titleSecondRest,
  titleThirdAccent,
  titleThirdRest,
  subtitle,
  requirementNote,
  onViewPlans,
  authError,
  isSigningIn,
  isAppleAuthAvailable,
  onSignIn,
  onShowEmailLogin,
  onAppleSignIn,
  onOpenTerms,
  onOpenPrivacy,
  termsLabel,
  privacyLabel,
  googleLabel,
  emailLabel,
  appleLabel,
  copyrightLabel,
  logoBadge,
  showSocialButtons = true,
}: MobileUnauthenticatedHeroProps) {
  const palette = useDevicePalette();
  const origin = new URL(API_BASE_URL).origin;
  const options = useLoginProviders(origin);
  const recoveryDelay = useRef(2000);
  useEffect(() => {
    if (options.discovery) recoveryDelay.current = 2000;
    if (!options.temporaryError) return;

    // While the sign-in screen is visible, recheck the selected server as soon
    // as the app returns, or after a bounded delay if the network comes back.
    const reloadIfActive = () => {
      if (AppState.currentState === 'active' || AppState.currentState === null) options.reload();
    };
    const timer = setTimeout(reloadIfActive, recoveryDelay.current);
    recoveryDelay.current = Math.min(30000, recoveryDelay.current * 2);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') options.reload();
    });
    return () => { clearTimeout(timer); subscription.remove(); };
  }, [options.discovery, options.temporaryError, options.reload]);
  const companyServer = Boolean(readMobileAccountServer().origin);
  const [companyPending, setCompanyPending] = useState(false);
  const [companyStarting, setCompanyStarting] = useState(false);
  const [companyError, setCompanyError] = useState<string | null>(null);
  const [companyCode, setCompanyCode] = useState<string | null>(null);
  useEffect(() => {
    if (!companyPending || companyStarting) return;
    let live = true;
    const timer = setInterval(() => {
      void mobileAccountServerController.run({action: 'get_account_server'}).then(result => {
        const value = result as {pending?: boolean; error?: string | null; userCode?: string};
        if (!live) return;
        setCompanyCode(value.pending ? value.userCode ?? null : null);
        if (!value.pending) {setCompanyPending(false); setCompanyError(value.error ?? null);}
      }).catch(() => {if (live) {setCompanyPending(false); setCompanyError('Could not complete sign-in. Try again.');}});
    }, 1500);
    return () => {live = false; clearInterval(timer);};
  }, [companyPending, companyStarting]);
  const signInWithCompany = async (id: string) => {
    if (isSigningIn || companyPending) return;
    setCompanyError(null);
    setCompanyPending(true);
    setCompanyStarting(true);
    try {
      const selected = await mobileAccountServerController.run({action: 'get_account_server'}) as {custom?: boolean; origin?: string};
      if (!selected.custom || selected.origin !== origin) await mobileAccountServerController.run({action: 'set_account_server', server_url: origin});
      await mobileAccountServerController.run({action: 'sign_in_account_server', provider_id: id});
    } catch (error) {setCompanyPending(false); setCompanyError(error instanceof Error ? error.message : 'Could not start sign-in.');}
    finally {setCompanyStarting(false);}
  };
  const titleSegments = [
    { accent: titleFirstAccent, rest: titleFirstRest },
    { accent: titleSecondAccent, rest: titleSecondRest },
    { accent: titleThirdAccent, rest: titleThirdRest },
  ].filter(segment => segment.accent.trim().length > 0 || segment.rest.trim().length > 0);
  const hasTitle = titleSegments.length > 0;

  return (
    <View style={styles.heroCard} accessible={false} collapsable={false}>
      <View style={styles.heroCardGradient} pointerEvents="none" accessible={false} />
      <View style={styles.heroCardAccent} pointerEvents="none" accessible={false} />
      <View style={styles.heroContent} accessible={false} collapsable={false}>
        {logoBadge}
        {hasTitle ? (
          <Text style={styles.heroTitle}>
            {titleSegments.map((segment, index) => (
              <Text key={`${segment.accent}-${segment.rest}-${index}`}>
                {index > 0 ? ' ' : null}
                {segment.accent.trim().length > 0 ? (
                  <Text style={styles.heroTitleAccent}>{segment.accent}</Text>
                ) : null}
                {segment.accent.trim().length > 0 && segment.rest.trim().length > 0 ? ' ' : null}
                {segment.rest}
              </Text>
            ))}
          </Text>
        ) : null}
        <Text style={styles.heroSubtitle}>{subtitle}</Text>
        {requirementNote ? <Text style={styles.requirementNote}>{requirementNote}</Text> : null}
        {onViewPlans ? <TouchableOpacity accessibilityRole="button" onPress={onViewPlans} style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' }}><Text style={styles.legalLink}>View Anywhere Access plans</Text></TouchableOpacity> : null}

        {authError ? <Text style={styles.errorText}>{authError}</Text> : null}

        <View style={styles.unauthenticatedSection}>
          <View style={styles.signInButtonsContainer}>
            {options.loading ? <Text accessibilityRole="text" style={{color: palette.secondary}}>Loading sign-in options…</Text> : null}
            {options.error ? (
              <TouchableOpacity accessibilityRole="button" onPress={options.reload}>
                <Text style={{color: palette.text}}>{options.error} <Text style={{color: palette.link}}>Retry</Text></Text>
              </TouchableOpacity>
            ) : null}
            {companyError ? <Text accessibilityRole="alert" style={styles.errorText}>{companyError}</Text> : null}
            {companyPending && companyCode ? <Text accessibilityRole="text" style={{color: palette.text, textAlign: 'center'}}>Code for the sign-in page: {companyCode}</Text> : null}
            {options.providers.map(provider => <Fragment key={provider.id}>
            {provider.protocol === 'oidc' || (companyServer && ['google', 'apple'].includes(provider.id)) ? <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Continue with ${provider.displayName}`} disabled={isSigningIn || companyPending} onPress={() => void signInWithCompany(provider.id)} style={styles.googleButton}><View style={[styles.googleButtonContent, {gap: 8}]}>{provider.id === 'tailscale' ? <Svg width={20} height={20} viewBox="0 0 24 24">{[5, 12, 19].flatMap((cy, row) => [5, 12, 19].map((cx, column) => <Circle key={`${row}-${column}`} cx={cx} cy={cy} r={2.6} fill={palette.text} opacity={row === 1 || column === 1 ? 1 : 0.35}/>))}</Svg> : null}<Text style={styles.googleButtonLabel}>{companyPending ? 'Complete sign-in in your browser…' : `Continue with ${provider.displayName}`}</Text></View></TouchableOpacity> : null}
            {!companyServer && provider.protocol === 'native' && provider.id === 'email' ? (
            <TouchableOpacity
              style={styles.emailButton}
              onPress={onShowEmailLogin}
              disabled={isSigningIn || companyPending}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel={emailLabel}
              testID="mobile-login-email-button"
            >
              <View style={styles.emailButtonContent}>
                <Text style={styles.emailButtonLabel}>{emailLabel}</Text>
              </View>
            </TouchableOpacity>
            ) : null}

            {!companyServer && showSocialButtons && provider.protocol === 'native' && provider.id === 'google' ? (
              <TouchableOpacity
                style={[styles.googleButton, (isSigningIn || companyPending) && styles.googleButtonDisabled]}
                disabled={isSigningIn || companyPending}
                onPress={onSignIn}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel={googleLabel}
                testID="mobile-login-google-button"
              >
                <View style={styles.googleButtonContent}>
                  {isSigningIn ? (
                    <ActivityIndicator color="#4285F4" />
                  ) : (
                    <>
                      <Svg width={20} height={20} viewBox="0 0 24 24">
                        <Path
                          fill="#4285F4"
                          d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                        />
                        <Path
                          fill="#34A853"
                          d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                        />
                        <Path
                          fill="#FBBC05"
                          d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                        />
                        <Path
                          fill="#EA4335"
                          d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                        />
                      </Svg>
                      <Text style={styles.googleButtonLabel}>{googleLabel}</Text>
                    </>
                  )}
                </View>
              </TouchableOpacity>
            ) : null}

            {!companyServer && showSocialButtons && provider.protocol === 'native' && provider.id === 'apple' && Platform.OS === 'ios' ? (
              <TouchableOpacity
                style={[
                  styles.appleButton,
                  (isSigningIn || companyPending || !isAppleAuthAvailable) && styles.appleButtonDisabled,
                ]}
                disabled={isSigningIn || companyPending || !isAppleAuthAvailable}
                onPress={onAppleSignIn}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel={appleLabel}
                testID="mobile-login-apple-button"
              >
                <View style={styles.appleButtonContent}>
                  {isSigningIn ? (
                    <ActivityIndicator color="#ffffff" />
                  ) : (
                    <>
                      <Svg width={18} height={18} viewBox="0 0 24 24">
                        <Path
                          fill="#ffffff"
                          d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"
                        />
                      </Svg>
                      <Text style={styles.appleButtonLabel}>{appleLabel}</Text>
                    </>
                  )}
                </View>
              </TouchableOpacity>
            ) : null}
            </Fragment>)}
          </View>

          <Text style={[styles.footerCopyright, { textAlign: 'center', marginBottom: 8 }]} testID="mobile-login-terms-notice">
            By continuing, you agree to the Terms of Service and acknowledge the Privacy Policy, including product usage analytics. You must be 13 or older.
          </Text>
          <View style={styles.legalRow}>
            <TouchableOpacity
              onPress={onOpenTerms}
              accessibilityRole="link"
              accessibilityLabel={termsLabel}
              testID="mobile-login-terms-link"
            >
              <Text style={styles.legalLink}>{termsLabel}</Text>
            </TouchableOpacity>
            <Text style={styles.legalSeparator}>•</Text>
            <TouchableOpacity
              onPress={onOpenPrivacy}
              accessibilityRole="link"
              accessibilityLabel={privacyLabel}
              testID="mobile-login-privacy-link"
            >
              <Text style={styles.legalLink}>{privacyLabel}</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.footerCopyrightContainer}>
            <Text style={styles.footerCopyright}>{copyrightLabel}</Text>
          </View>
        </View>
      </View>
    </View>
  );
}
