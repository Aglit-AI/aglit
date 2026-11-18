import { useEffect, useRef, useState } from 'react';
import { Headphones } from 'lucide-react';
import { VoiceWaveButton } from '@aglit-ai/runtime-ui/homepage-demo';
import './HomeConversationDemo.css';

export const homeConversationExamples = [
  { agent: 'Maya', device: 'MacBook Pro', prompt: 'Check the release preview.', response: 'The total updates as expected. I saved a screenshot.' },
  { agent: 'Jules', device: 'Windows PC', prompt: 'Run the release checks.', response: 'Both checks passed. The browser preview is ready to review.' },
] as const;

export function HomeVoiceDemo({ selected }: { selected: number }) {
  const [playing, setPlaying] = useState(false);
  const [status, setStatus] = useState('');
  const speech = useRef<SpeechSynthesisUtterance | null>(null);
  const example = homeConversationExamples[selected];

  function stop() {
    if (speech.current) {
      speech.current = null;
      window.speechSynthesis.cancel();
    }
  }
  useEffect(() => () => { if (speech.current) { speech.current = null; window.speechSynthesis.cancel(); } }, []);

  function toggle() {
    if (playing) { stop(); setPlaying(false); setStatus('Sample stopped.'); return; }
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      setStatus('Audio is unavailable in this browser. The transcript is below.');
      return;
    }
    const clip = new SpeechSynthesisUtterance(example.response);
    clip.lang = 'en-US';
    clip.rate = 0.94;
    const local = window.speechSynthesis.getVoices().find(voice => voice.localService && voice.lang.startsWith('en'));
    if (local) clip.voice = local;
    function finish(message: string) {
      if (speech.current !== clip) return;
      speech.current = null;
      setPlaying(false);
      setStatus(message);
    }
    clip.onend = () => finish('Sample finished.');
    clip.onerror = () => finish('Audio is unavailable. The transcript is below.');
    speech.current = clip;
    setPlaying(true);
    setStatus('Playing sample response.');
    try { window.speechSynthesis.speak(clip); }
    catch { finish('Audio is unavailable. The transcript is below.'); }
  }

  return (
    <div className="tour-voice">
      <div className="tour-voice-header"><Headphones size={17} aria-hidden="true" /><strong>Voice mode</strong><span>{example.agent} · {example.device}</span></div>
      <div className="tour-voice-stage" data-playing={playing}>
        <VoiceWaveButton size={63} label={playing ? 'Stop sample voice' : 'Play sample voice'} iconOnly recordingState="idle" isVoiceMode={playing} audioLevel={playing ? 0.55 : 0} onClick={toggle} />
        <p role="status">{status || 'Play a sample response'}</p>
      </div>
      <div className="tour-voice-transcript"><p><strong>You</strong> {example.prompt}</p><p><strong>{example.agent}</strong> {example.response}</p></div>
    </div>
  );
}
