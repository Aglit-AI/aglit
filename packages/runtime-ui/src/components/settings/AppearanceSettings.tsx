import { Monitor, Moon, Sun } from 'lucide-react';
import { useThemeStore, type ThemePreference } from '../../stores/themeStore';

const options = [
  { value: 'system', label: 'System', Icon: Monitor },
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
] as const;

export function AppearanceSettings() {
  const preference = useThemeStore(state => state.preference);
  const setPreference = useThemeStore(state => state.setPreference);
  return (
    <section className="space-y-4" aria-label="Appearance settings">
      <p className="settings-appearance-hint text-sm">Choose a theme. System follows this device’s appearance.</p>
      <div role="radiogroup" aria-label="Appearance" className="settings-appearance-options grid grid-cols-3 gap-3"
        onKeyDown={event => {
          const choices = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
          const current = choices.findIndex(choice => choice === event.target);
          if (current < 0) return;
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1
            : ['ArrowRight', 'ArrowDown'].includes(event.key) ? (current + 1) % choices.length
            : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? (current + choices.length - 1) % choices.length : -1;
          if (next < 0) return;
          event.preventDefault();
          choices[next].focus();
          choices[next].click();
        }}>
        {options.map(({ value, label, Icon }) => (
          <button key={value} type="button" role="radio" aria-checked={preference === value}
            tabIndex={preference === value ? 0 : -1}
            onClick={() => setPreference(value as ThemePreference)}
            className="settings-appearance-choice flex min-h-24 flex-col items-center justify-center gap-3 rounded-xl border px-3 py-4 text-sm font-medium transition-colors">
            <Icon className="h-5 w-5" aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
    </section>
  );
}
