import { openCodexSignIn, completeCodexSignIn } from './provider';
import { useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, Text, TextInput, View } from 'react-native';
import type { OnDeviceComputer } from './runtime';
import { InputPressable as Pressable } from './DesktopInputSurface';
import { InputTextField } from './InputTextField';
import { useComputerStyles } from './styles';

export function ComputerSetup({ computer, onDone, onClose }: { computer: OnDeviceComputer; onDone: () => void; onClose: () => void }) {
  const s = useComputerStyles();
  const initial = computer.state();
  const [step, setStep] = useState(0);
  const [name, setName] = useState(initial.name);
  const [assistant, setAssistant] = useState(initial.assistant_name);
  const [model, setModel] = useState(initial.model || 'gpt-6-luna');
  const [connected, setConnected] = useState(initial.provider_connected);
  const [otherBrowser, setOtherBrowser] = useState(false);
  const [redirectURL, setRedirectURL] = useState('');
  const [challenge, setChallenge] = useState<import('./provider').LoginChallenge | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; controller.current?.abort(); }; }, []);
  useEffect(() => { if (!challenge) { setRedirectURL(''); setOtherBrowser(false); } }, [challenge]);
  const headings = ['Choose your computer', 'Connect your model account', 'Set up your assistant'];

  const connect = async () => {
    if (busy) return;
    setBusy(true); setError('');
    const operation = new AbortController(); controller.current = operation;
    try {
      await computer.connectChatGPT(model, operation.signal, value => { if (mounted.current) setChallenge(value); });
      if (mounted.current) setConnected(true);
    }
    catch (failure) { if (mounted.current) setError((failure as Error).message); }
    finally { if (mounted.current) setBusy(false); controller.current = null; }
  };
  const save = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await computer.client.execute('configureOnDeviceComputer', { name, assistant_name: assistant, model });
      if (mounted.current) onDone();
    } catch (failure) { if (mounted.current) { setError((failure as Error).message); setBusy(false); } }
  };
  return <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
    <View style={[s.row, s.spread]}>
      <Text style={s.small}>Computer setup · {step + 1} of 3</Text>
      <Pressable accessibilityRole="button" style={s.link} onPress={() => { controller.current?.abort(); onClose(); }}><Text style={s.linkText}>Close</Text></Pressable>
    </View>
    <Text style={s.title}>{headings[step]}</Text>
    {step === 0 && <>
      <Text style={s.body}>Give your assistant a small workspace on this device, or connect to your existing computers.</Text>
      <View style={[s.panel, s.selected]}><Text style={s.heading}>This {Platform.OS === 'ios' ? 'iPhone' : Platform.OS === 'android' ? 'phone' : 'device'}</Text>
        <Text style={s.body}>On-device computer</Text>
        <Text style={s.small}>{computer.browserHome ? 'Files, Linux tools and a browser. Runs locally while Aglit is open.' : 'Files, terminal and a browser. Runs while Aglit is open. No desktop or VM download needed.'}</Text>
      </View>
      <View><Text style={s.label}>Computer name</Text><InputTextField key="computer-name" accessibilityLabel="Computer name" style={s.input} value={name} onChangeText={setName} maxLength={80} secureTextEntry={false} /></View>
      <Pressable accessibilityRole="button" style={s.link} onPress={onClose}><Text style={s.linkText}>Connect to an existing computer instead</Text></Pressable>
    </>}
    {step === 1 && <>
      <Text style={s.body}>Connect your own provider account, then choose the model your assistant will use.</Text>
      <View style={s.panel}>
        <Text style={s.heading}>OpenAI / Codex</Text>
        <Text style={s.body}>Codex keeps your OAuth session in this app’s protected native storage.</Text>
        {!computer.supportsChatGPT && <Text style={s.small}>ChatGPT sign-in requires the native Codex development build. You can explore the mini computer before signing in.</Text>}
        <Text style={s.label}>Model</Text>
        <InputTextField key="model" accessibilityLabel="Model" style={s.input} value={model} onChangeText={value => { setModel(value); setConnected(false); }} autoCapitalize="none" autoCorrect={false} maxLength={120} editable={!busy} secureTextEntry={false} />
        {!connected && computer.supportsChatGPT && <>
          <Text style={s.small}>Sign in with your ChatGPT account using Codex’s browser OAuth flow.</Text>
          <Pressable accessibilityRole="button" disabled={busy} style={[s.button, busy && s.disabled]} onPress={() => void connect()}><Text style={s.buttonText}>{busy ? 'Connecting…' : 'Continue with ChatGPT'}</Text></Pressable>
        </>}
        {challenge && <View style={s.panel}><Text style={s.label}>Sign in to ChatGPT</Text><Text style={s.small}>Complete sign-in in the secure browser sheet.</Text><Pressable accessibilityRole="button" style={s.button} onPress={() => void openCodexSignIn(challenge.url).catch(failure => setError(failure.message))}><Text style={s.buttonText}>Open ChatGPT sign-in</Text></Pressable><Pressable accessibilityRole="button" style={s.link} onPress={() => setOtherBrowser(value => !value)}><Text style={s.linkText}>Use another browser</Text></Pressable>{otherBrowser && <>
          <Text style={s.small}>Open this link in your other browser. Paste its final localhost redirect URL here to finish.</Text>
          <TextInput accessibilityLabel="ChatGPT sign-in link" style={s.input} value={challenge.url} editable={false} selectTextOnFocus />
          <TextInput accessibilityLabel="ChatGPT redirect URL" style={s.input} value={redirectURL} onChangeText={setRedirectURL} autoCapitalize="none" autoCorrect={false} secureTextEntry maxLength={8192} placeholder="Paste redirect URL" />
          <Pressable accessibilityRole="button" style={s.button} onPress={() => void completeCodexSignIn(redirectURL).then(() => setRedirectURL('')).catch(failure => setError(failure.message))}><Text style={s.buttonText}>Finish sign-in</Text></Pressable>
        </>}<Pressable accessibilityRole="button" style={s.link} onPress={() => controller.current?.abort()}><Text style={s.linkText}>Cancel sign-in</Text></Pressable></View>}
        {connected && <Text style={s.success}>Account connected</Text>}
        {connected && <Pressable accessibilityRole="button" style={s.link} onPress={() => {
          void computer.disconnect().then(() => setConnected(false)).catch(failure => setError(failure.message));
        }}><Text style={s.linkText}>Disconnect account</Text></Pressable>}
      </View>
      <Text style={s.small}>You can try files, terminal and browsing before connecting a provider.</Text>
    </>}
    {step === 2 && <>
      <View><Text style={s.label}>Assistant name</Text><InputTextField key="assistant-name" accessibilityLabel="Assistant name" style={s.input} value={assistant} onChangeText={setAssistant} maxLength={80} secureTextEntry={false} /></View>
      <View style={s.panel}>
        <Text style={s.heading}>{name || 'This phone'}</Text>
        <Text style={s.body}>On-device computer</Text>
        <Text style={s.body}>{connected ? `OpenAI · ${model}` : 'Provider can be connected later'}</Text>
        <Text style={s.small}>{computer.browserHome ? 'Your Linux files persist on this phone. Browser opens your local web server in this workspace.' : 'Your files persist on this phone. Browser actions stay in this workspace; “Open in browser” opens the page in your system browser. This workspace does not install or boot another operating system.'}</Text>
      </View>
    </>}
    {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
    <View style={s.row}>
      {step > 0 && <Pressable accessibilityRole="button" disabled={busy} style={[s.button, s.secondary]} onPress={() => { setStep(step - 1); setError(''); }}><Text style={s.secondaryText}>Back</Text></Pressable>}
      <Pressable accessibilityRole="button" disabled={busy || (step === 0 && !name.trim()) || (step === 2 && !assistant.trim())}
        style={[s.button, s.flex, busy && s.disabled]} onPress={() => { if (step < 2) { setStep(step + 1); setError(''); } else void save(); }}>
        <Text style={s.buttonText}>{step === 2 ? 'Open computer' : step === 1 && !connected ? 'Connect later' : 'Continue'}</Text>
      </Pressable>
    </View>
  </ScrollView>;
}
