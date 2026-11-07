import { lazy, Suspense, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { ImageAvatar } from './ImageAvatar';
import { useAvatarSpeech } from './useAvatarSpeech';
import { SecureImage } from '../../shared/SecureMedia';
import { avatarAssetSource as source } from './avatarAssets';
import { useAvatarState, actionAvatarState } from './useAvatarState';
import type { StorybookSettings } from './avatarPresentation';
import './storybook.css';
const SpriteAvatar = lazy(() => import('./SpriteAvatar').then(module => ({ default: module.SpriteAvatar })));
const VrmAvatar = lazy(() => import('./VrmAvatar').then(module => ({ default: module.VrmAvatar })));
export function StorybookStage({ settings, speaking, audioLevel = null, listening, processing = false, inputActivityAt, children }: { settings: StorybookSettings; speaking: boolean; audioLevel?: number | null; listening: boolean; processing?: boolean; inputActivityAt?: number; children?: ReactNode }) {
  const speech = useAvatarSpeech(speaking, audioLevel);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => { const media = matchMedia('(prefers-reduced-motion: reduce)'); const update = () => setReducedMotion(media.matches); update(); media.addEventListener('change', update); return () => media.removeEventListener('change', update); }, []);
  const action = settings.actions.find(a => a.name === settings.activeAction?.name);
  useEffect(() => {
    const remaining = (settings.activeAction?.at ?? 0) + (action?.durationMs ?? 0) - Date.now();
    if (!action || remaining <= 0) { setActive(null); return; }
    setActive(action.name); const timer = setTimeout(() => setActive(null), remaining); return () => clearTimeout(timer);
  }, [settings.activeAction?.at, action]);
  const automaticState = useAvatarState({ speaking, listening, processing, inputActivityAt, reducedMotion });
  const state = actionAvatarState(active) ?? automaticState;
  const stateAsset = speaking ? undefined : settings.avatar.states?.[state];
  const expressionAvatar = stateAsset ? { ...settings.avatar, format: 'gif' as const, url: stateAsset.url, mouth: stateAsset.mouth ?? settings.avatar.mouth, spriteSheet: undefined } : settings.avatar;
  const avatar = active && action?.url ? { ...settings.avatar, format: 'gif' as const, url: action.url, talkingUrl: undefined, mouth: undefined, spriteSheet: undefined } : expressionAvatar;
  const background = settings.background;
  return <section className="storybook-stage" aria-label="Avatar scene" data-avatar-state={state} data-processing={processing || undefined} data-speaking={speaking || undefined} data-listening={listening || undefined} style={{ backgroundColor: background.color }}>
    {background.url && <SecureImage className="storybook-background" src={source(background.url)} alt="" />}
    <div className="storybook-character" data-motion={reducedMotion ? 'none' : active ? action?.motion : 'none'} style={{ animationDuration: `${action?.durationMs ?? 1200}ms` }}>
      {avatar.format === 'vrm' ? <Suspense fallback={<p role="status">Opening avatar…</p>}><VrmAvatar url={source(avatar.url)} speech={speech} reducedMotion={reducedMotion} /></Suspense> : avatar.spriteSheet ? <Suspense fallback={<p role="status">Opening avatar…</p>}><SpriteAvatar asset={{ ...avatar, url: source(avatar.url) }} speech={speech} reducedMotion={reducedMotion} /></Suspense> : <ImageAvatar asset={{ ...avatar, url: source(avatar.url), talkingUrl: avatar.talkingUrl ? source(avatar.talkingUrl) : undefined, states: Object.fromEntries(Object.entries(avatar.states ?? {}).map(([name, state]) => [name, { ...state, url: source(state!.url) }])) }} speech={speech} reducedMotion={reducedMotion} />}
    </div>
    {children}
  </section>;
}
