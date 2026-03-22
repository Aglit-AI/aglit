import { useTypedTranslation } from '../../i18n';
import { useMobileLoginPageStore } from '../../stores/mobile-login-page-store';
import { mobileAppStyles as styles } from '../../styles/mobileAppStyles';
import { LogoBadge } from '../common/LogoBadge';
import { MobileUnauthenticatedHero } from '../home/MobileUnauthenticatedHero';

export function MobileLoginPage() {
  const { t } = useTypedTranslation();
  const state = useMobileLoginPageStore(store => store.pageState);
  if (!state) {
    return null;
  }

  return (
    <MobileUnauthenticatedHero
      styles={styles}
      titlePrefix={t('webApp.marketing.hero.titlePrefix')}
      computerLabel={t('mobileApp.hero.computer')}
      workForYouLabel={t('mobileApp.hero.workForYou')}
      withLucasLabel={t('mobileApp.hero.withLucas')}
      subtitle={t('mobileApp.hero.anythingAnywhereAnytime')}
      termsLabel={t('settings.terms')}
      privacyLabel={t('settings.privacy')}
      googleLabel={t('common.auth.signInWithGoogle')}
      xLabel="Continue with X"
      facebookLabel="Continue with Facebook"
      appleLabel={t('common.auth.signInWithApple')}
      copyrightLabel={t('webApp.footer.copyright', {
        year: new Date().getFullYear(),
      })}
      logoBadge={<LogoBadge variant="hero" />}
      {...state}
    />
  );
}
