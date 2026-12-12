import { useEffect, useRef, useState } from 'react';
import { Headphones } from 'lucide-react';
import { VoiceWaveButton } from '@aglit-ai/runtime-ui/homepage-demo';
import './HomeConversationDemo.css';

export const homeConversationExamples = [
  { agent: 'Maya', device: 'MacBook Pro', prompt: 'How can I customize the robot?', response: 'Try a crown, sunglasses, or a new color. You’ll see the robot change in my browser.' },
  { agent: 'Jules', device: 'Windows PC', prompt: 'How much are three notebooks?', response: 'Three notebooks cost seventy-two dollars with free shipping. Express delivery adds eight dollars.' },
  { agent: 'Nora', device: 'Mac Studio', prompt: 'Can I rename the festival?', response: 'Yes. Tell me what to call it, then try the Ocean or Sunset colors.' },
  { agent: 'Sam', device: 'Windows laptop', prompt: 'How much would 250 tickets bring in?', response: 'At forty dollars per ticket, that would bring in ten thousand dollars.' },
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
