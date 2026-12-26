import { useTheme } from '../../contexts/ThemeContext';
import { Check, Moon, Sun, Monitor } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { styles, type WorkspaceStyle } from './useWorkspaceStyle';

export function WorkspaceStylePicker({ style, setStyle }: {
  style: WorkspaceStyle;
  setStyle: (value: WorkspaceStyle) => void;
}) {
  const { t } = useTranslation();
  return <fieldset className="ws-styles">
    <legend>{t('workspace.style')}</legend>
    {styles.map(id => <button type="button" key={id} data-look={id}
      aria-pressed={id === style} onClick={() => setStyle(id)}>
      <span className="ws-style-preview" aria-hidden>
        <span /><span /><span /><span />
      </span>
      <span>{t('workspace.' + id)}{id === style && <Check size={16} />}</span>
    </button>)}
  </fieldset>;
}

export function WorkspaceThemePicker() {
  const { t } = useTranslation();
  const { mode, setMode } = useTheme();
  return <div role="group" aria-label={t('settings.theme')} className="ws-theme-picker">
    {([
      { id: 'dark', icon: Moon, label: t('settings.themeDark') },
      { id: 'light', icon: Sun, label: t('settings.themeLight') },
      { id: 'system', icon: Monitor, label: t('settings.themeSystem') },
    ] as const).map(({ id, icon: Icon, label }) =>
      <button key={id} type="button" aria-pressed={mode === id} onClick={() => setMode(id)}>
        <Icon size={22} aria-hidden />{label}
      </button>)}
  </div>;
}
