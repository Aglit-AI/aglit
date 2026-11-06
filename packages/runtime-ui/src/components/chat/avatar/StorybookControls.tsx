import { useState } from 'react';
import { Settings2, X } from 'lucide-react';
import type { AvatarFormat, StorybookSettings } from './avatarPresentation';
import type { StorybookArguments, StorybookResult } from './useStorybook';
import { AvatarAssetEditor, AvatarBackgroundEditor, AvatarVoiceSelector, AvatarFilesPanel, type StorybookInvoke } from './StorybookSettingsPanels';
export function StorybookControls({ settings, run, busy, error }: { settings: StorybookSettings; run: (args: StorybookArguments) => Promise<StorybookResult>; busy: boolean; error: string | null }) {
  const [open, setOpen] = useState(false), [tab, setTab] = useState('avatar');
  const [localError, setLocalError] = useState<string | null>(null);
  const [imported, setImported] = useState<{ url: string; format: AvatarFormat }>();
  const invoke: StorybookInvoke = async args => { setLocalError(null); try { return await run(args); } catch (failure) { setLocalError(failure instanceof Error ? failure.message : 'Unable to save.'); return undefined; } };
  const props = { settings, invoke, busy };
  return <>
    <button className="storybook-customize-trigger" type="button" aria-label="Customize avatar" title="Customize avatar" onClick={() => setOpen(value => !value)}><Settings2 size={17}/></button>
    {open && <div className="storybook-customize" role="region" aria-label="Customize storybook"><header><strong>Appearance</strong><button type="button" aria-label="Close customization" onClick={() => setOpen(false)}><X size={16}/></button></header>
      <nav aria-label="Storybook settings">{['avatar','background','voice','files'].map(value => <button key={value} type="button" aria-pressed={tab === value} onClick={() => { setLocalError(null); setTab(value); }}>{value}</button>)}</nav>
      {tab === 'avatar' && <AvatarAssetEditor {...props} imported={imported}/>}
      {tab === 'background' && <AvatarBackgroundEditor {...props}/>}
      {tab === 'voice' && <AvatarVoiceSelector {...props}/>}
      {tab === 'files' && <AvatarFilesPanel {...props} onError={setLocalError} onImport={asset => { setImported(asset); setTab('avatar'); }}/>}
      {(localError || error) && <p role="alert">{localError || error}</p>}
    </div>}
  </>;
}
