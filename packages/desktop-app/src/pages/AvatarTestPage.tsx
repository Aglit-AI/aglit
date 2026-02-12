import { AvatarScene } from '@/components/chat/voice/AvatarScene';
import type { SceneState } from '@/components/chat/voice/useAvatarController';
import { getAssetPath } from '@/utils/assets';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

declare global {
  interface Window {
    __AGLIT_AVATAR_TEST_MODE__?: boolean;
    __AGLIT_AVATAR_GAMEPLAY_STATE__?: {
      avatar?: { x: number; y: number; z: number };
      jumpOffset?: number;
      moveTarget?: { x: number; y: number; z: number } | null;
      selectedObjectId?: string | null;
      heldObjectId?: string | null;
      spawnedObjects?: Array<{ id: string; x: number; y: number; z: number }>;
    };
    render_game_to_text?: () => string;
    advanceTime?: (ms: number) => Promise<void>;
    __avatarTestMoveTo?: (x: number, z: number) => void;
    __avatarTestSetSpeaking?: (value: boolean) => void;
  }
}

const TEST_SCENE_STATE: SceneState = {
  background: null,
  lighting: null,
  spawnedObjects: [
    {
      id: 'test-interact-crate',
      type: 'box',
      position: { x: 0.45, y: 0.22, z: -0.1 },
      rotation: { x: 0, y: 0.2, z: 0 },
      scale: { x: 0.2, y: 0.2, z: 0.2 },
      color: '#F8B26A',
    },
    {
      id: 'test-pickup-orb',
      type: 'sphere',
      position: { x: 0.2, y: 0.14, z: 0.15 },
      scale: { x: 0.14, y: 0.14, z: 0.14 },
      color: '#6CD7E0',
    },
    {
      id: 'test-model-reference',
      type: 'model',
      modelUrl: getAssetPath('models/MINI.vrm'),
      position: { x: 0.72, y: 0.02, z: 0.35 },
      rotation: { x: 0, y: -0.9, z: 0 },
      scale: { x: 0.24, y: 0.24, z: 0.24 },
    },
  ],
  materialModifications: [],
};

type DemoSpeaker = 'lucas' | 'you' | null;

type SubtitleCue = {
  atMs: number;
  speaker: DemoSpeaker;
  text: string;
};

type TerminalCue = {
  atMs: number;
  text: string;
};

const DEMO_SUBTITLE_CUES: SubtitleCue[] = [
  {
    atMs: 2200,
    speaker: 'lucas',
    text: 'This is the problem with engineers these days. They vibe code, skip tests, and ship giant unmaintainable files. Disaster timeline.',
  },
  {
    atMs: 11200,
    speaker: 'you',
    text: 'Shut up Lucas. Just finish this PR for me.',
  },
  {
    atMs: 14100,
    speaker: 'lucas',
    text: 'On it. I am splitting large modules, adding focused tests, and tightening failure handling.',
  },
  {
    atMs: 20500,
    speaker: 'lucas',
    text: 'Switching to Codex for the heavy refactor pass. Better structural edits, cleaner boundaries, faster review.',
  },
  {
    atMs: 27500,
    speaker: 'lucas',
    text: 'Done. Lint is clean, tests pass, and I exported a proof clip of the full validation run.',
  },
  {
    atMs: 33200,
    speaker: null,
    text: '',
  },
];

const DEMO_TERMINAL_CUES: TerminalCue[] = [
  { atMs: 15100, text: '$ pnpm lint' },
  { atMs: 15900, text: '✓ 212 files linted, 0 issues' },
  { atMs: 16800, text: '$ pnpm test --filter desktop-app' },
  { atMs: 17800, text: '✓ 84 passed | 0 failed | 0 skipped' },
  { atMs: 18800, text: '$ pnpm --filter @aglit-ai/desktop-app exec tsc -p tsconfig.json --noEmit' },
  { atMs: 20100, text: '✓ typecheck clean' },
  { atMs: 23100, text: 'refactor: split monolithic chat controller into focused modules' },
  { atMs: 24600, text: 'test: added regression coverage for wake-word and streamed TTS paths' },
  { atMs: 28600, text: 'video: captured verification run for PR notes' },
  { atMs: 30200, text: 'status: ready for review ✅' },
];

export function AvatarTestPage() {
  const [moveTarget, setMoveTarget] = useState<{ x: number; y: number; z: number } | null>(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0.12);
  const [subtitle, setSubtitle] = useState('');
  const [subtitleSpeaker, setSubtitleSpeaker] = useState<DemoSpeaker>(null);
  const [terminalLines, setTerminalLines] = useState<string[]>([]);
  const [showTerminal, setShowTerminal] = useState(false);
  const [showIntro, setShowIntro] = useState(false);
  const [showOutro, setShowOutro] = useState(false);
  const [showFlash, setShowFlash] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);
  const [moveCompletions, setMoveCompletions] = useState(0);
  const lastMoveTargetRef = useRef<{ x: number; y: number; z: number } | null>(null);

  const modelFile = useMemo(() => {
    const requested = new URLSearchParams(window.location.search).get('model');
    if (!requested) {
      return 'aglit-original.vrm';
    }
    const safe = requested.replace(/[^a-zA-Z0-9_.-]/g, '');
    return safe || 'aglit-original.vrm';
  }, []);
  const modelPath = useMemo(() => getAssetPath(`models/${modelFile}`), [modelFile]);
  const logoIconPath = useMemo(() => getAssetPath('logo-icon.png'), []);
  const demoMode = useMemo(
    () => new URLSearchParams(window.location.search).get('demo') === '1',
    []
  );

  const handleRequestMoveTo = useCallback((target: { x: number; y: number; z: number }) => {
    lastMoveTargetRef.current = target;
    setMoveTarget(target);
  }, []);

  const handleMoveComplete = useCallback(() => {
    setMoveTarget(null);
    setMoveCompletions(prev => prev + 1);
  }, []);

  useEffect(() => {
    window.__AGLIT_AVATAR_TEST_MODE__ = true;

    window.__avatarTestMoveTo = (x: number, z: number) => {
      const target = { x, y: 0, z };
      lastMoveTargetRef.current = target;
      setMoveTarget(target);
    };

    window.__avatarTestSetSpeaking = (value: boolean) => {
      const next = Boolean(value);
      setIsSpeaking(next);
      setAudioLevel(next ? 0.6 : 0.12);
    };

    window.render_game_to_text = () => {
      const gameplay = window.__AGLIT_AVATAR_GAMEPLAY_STATE__ ?? {};
      const testObjectIds = new Set([
        'test-interact-crate',
        'test-pickup-orb',
        'test-model-reference',
      ]);
      const testObjects = (gameplay.spawnedObjects ?? []).filter(obj => testObjectIds.has(obj.id));

      const payload = {
        mode: 'avatar_test',
        loaded: isLoaded,
        coordinateSystem: 'Three.js world coordinates (+x right, +y up, -z forward)',
        speaking: isSpeaking,
        subtitle,
        subtitleSpeaker,
        avatar: gameplay.avatar ?? null,
        jumpOffset: gameplay.jumpOffset ?? 0,
        selectedObjectId: gameplay.selectedObjectId ?? null,
        heldObjectId: gameplay.heldObjectId ?? null,
        moveTarget: gameplay.moveTarget ?? moveTarget ?? null,
        moveCompletions,
        lastRequestedMoveTarget: lastMoveTargetRef.current,
        testObjects,
      };
      return JSON.stringify(payload);
    };

    window.advanceTime = async (ms: number) => {
      const frameMs = 1000 / 60;
      const frames = Math.max(1, Math.round(ms / frameMs));
      for (let i = 0; i < frames; i++) {
        await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
      }
    };

    return () => {
      delete window.__AGLIT_AVATAR_TEST_MODE__;
      delete window.__avatarTestMoveTo;
      delete window.__avatarTestSetSpeaking;
      delete window.render_game_to_text;
      delete window.advanceTime;
    };
  }, [isLoaded, isSpeaking, moveCompletions, moveTarget, subtitle, subtitleSpeaker]);

  useEffect(() => {
    if (!demoMode) {
      return;
    }

    const timers: number[] = [];
    const schedule = (atMs: number, callback: () => void) => {
      timers.push(window.setTimeout(callback, atMs));
    };

    setShowIntro(true);
    setShowOutro(false);
    setShowFlash(false);
    setShowTerminal(false);
    setTerminalLines([]);
    setSubtitle('');
    setSubtitleSpeaker(null);
    setIsSpeaking(false);
    setAudioLevel(0.12);

    schedule(300, () => setMoveTarget({ x: -0.12, y: 0, z: -0.28 }));
    schedule(2600, () => setMoveTarget({ x: 0.92, y: 0, z: -0.08 }));
    schedule(13800, () => setMoveTarget({ x: 0.88, y: 0, z: -0.02 }));
    schedule(20800, () => setMoveTarget({ x: 0.8, y: 0, z: -0.04 }));
    schedule(28600, () => setMoveTarget({ x: 0.72, y: 0, z: 0.02 }));
    schedule(1800, () => setShowIntro(false));
    schedule(13500, () => {
      setShowFlash(true);
      window.setTimeout(() => setShowFlash(false), 420);
    });
    schedule(14500, () => setShowTerminal(true));
    schedule(32900, () => setShowOutro(true));

    for (const cue of DEMO_SUBTITLE_CUES) {
      schedule(cue.atMs, () => {
        setSubtitle(cue.text);
        setSubtitleSpeaker(cue.speaker);
        const isLucas = cue.speaker === 'lucas';
        setIsSpeaking(isLucas);
        setAudioLevel(isLucas ? 0.68 : 0.12);
      });
    }

    for (const cue of DEMO_TERMINAL_CUES) {
      schedule(cue.atMs, () => {
        setTerminalLines(prev => [...prev.slice(-8), cue.text]);
      });
    }

    return () => {
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
    };
  }, [demoMode]);

  return (
    <div className="w-screen h-screen relative bg-[#f5f0ed] overflow-hidden">
      <AvatarScene
        modelPath={modelPath}
        animation="idle"
        isSpeaking={isSpeaking}
        audioLevel={audioLevel}
        sceneId="office-anime"
        sceneState={TEST_SCENE_STATE}
        moveTarget={moveTarget}
        onRequestMoveTo={handleRequestMoveTo}
        onMoveComplete={handleMoveComplete}
        onLoad={() => setIsLoaded(true)}
      />
      <div className="pointer-events-none absolute top-3 left-3 flex items-center gap-2 rounded-md bg-slate-950/70 px-3 py-2 text-xs text-white shadow-lg">
        <img src={logoIconPath} alt="Aglit AI" className="h-5 w-5 rounded-sm" />
        <span className="font-semibold tracking-wide">Aglit AI</span>
        <span className="text-slate-300">Lucas Marketing Demo</span>
      </div>

      {showTerminal ? (
        <div className="pointer-events-none absolute right-4 bottom-28 w-[510px] rounded-xl border border-slate-700/80 bg-[#0A1320]/90 p-3 shadow-2xl backdrop-blur-sm">
          <div className="mb-2 flex items-center gap-2 text-[11px] text-slate-300">
            <span className="h-2.5 w-2.5 rounded-full bg-rose-400/90" />
            <span className="h-2.5 w-2.5 rounded-full bg-amber-300/90" />
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/90" />
            <span className="ml-2 font-semibold tracking-wide text-slate-200">
              Terminal · PR Finish
            </span>
          </div>
          <div className="space-y-1 font-mono text-[12px] leading-relaxed text-emerald-300/95">
            {terminalLines.map((line, index) => (
              <div key={`${line}-${index}`} className="truncate">
                {line}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {subtitle ? (
        <div className="pointer-events-none absolute bottom-7 left-1/2 w-[min(92vw,980px)] -translate-x-1/2 rounded-xl border border-white/20 bg-black/66 px-6 py-4 text-center text-2xl font-semibold leading-snug text-white shadow-2xl">
          <span className={subtitleSpeaker === 'you' ? 'text-amber-200' : 'text-white'}>
            {subtitle}
          </span>
        </div>
      ) : null}

      {showIntro ? (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-br from-[#071327] via-[#102848] to-[#173C6A] text-white">
          <img src={logoIconPath} alt="Aglit AI" className="mb-6 h-16 w-16 rounded-lg shadow-2xl" />
          <div className="text-4xl font-bold tracking-tight">Aglit AI</div>
          <div className="mt-3 text-lg text-blue-100/90">Lucas PR Takeover</div>
          <div className="mt-2 text-sm text-blue-200/80">
            From chaos to clean review-ready code.
          </div>
        </div>
      ) : null}

      {showFlash ? <div className="pointer-events-none absolute inset-0 bg-white/30" /> : null}

      {showOutro ? (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-t from-[#071327]/95 via-[#0F294B]/95 to-[#1E4F83]/95 text-white">
          <img src={logoIconPath} alt="Aglit AI" className="mb-5 h-14 w-14 rounded-lg shadow-2xl" />
          <div className="text-3xl font-bold">Aglit AI</div>
          <div className="mt-3 text-base text-blue-100">Ship faster. Keep quality high.</div>
          <div className="mt-1 text-sm text-blue-200/85">
            Automate the boring. Review what matters.
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default AvatarTestPage;
