export type ScreenOverlayMode = 'desktop-control' | 'wake-word-listening' | 'voice-listening';

export interface ScreenOverlayState {
  mode: ScreenOverlayMode;
  label: string;
}
