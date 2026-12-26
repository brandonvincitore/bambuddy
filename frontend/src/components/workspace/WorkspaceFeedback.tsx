import { useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useTheme, type DarkBackground, type LightBackground } from '../../contexts/ThemeContext';
import { copyTextToClipboard } from '../../utils/clipboard';
import { WorkspaceDialog } from './WorkspaceDialog';
import type { WorkspaceStyle } from './useWorkspaceStyle';

const backgroundLabels: Record<DarkBackground | LightBackground, string> = {
  graphite: 'settings.bgGraphite', neutral: 'settings.bgNeutral', warm: 'settings.bgWarm',
  cool: 'settings.bgCool', oled: 'settings.bgOled', slate: 'settings.bgSlate', forest: 'settings.bgForest',
};

// Only a built-in page label is passed in. Don't include the URL, account,
// search, machine names, filenames, sensor values or diagnostic logs.
export function WorkspaceFeedback({ page, style, version, close }: {
  page: string; style: WorkspaceStyle; version?: string; close: () => void;
}) {
  const { t } = useTranslation();
  const { resolvedMode, lightBackground, darkBackground } = useTheme();
  // Capture the viewport before the phone keyboard opens.
  const [summary] = useState(() => {
    const background = resolvedMode === 'dark' ? darkBackground : lightBackground;
    const mode = t(resolvedMode === 'dark' ? 'settings.themeDark' : 'settings.themeLight');
    const palette = Object.hasOwn(backgroundLabels, background) ? mode + ' / ' + t(backgroundLabels[background]) : mode;
    return [
      version ? 'Bambuddy ' + version : 'Bambuddy', page, t('workspace.' + style),
      palette, window.innerWidth + '\u00a0×\u00a0' + window.innerHeight,
    ].join(' · ');
  });
  const [note, setNote] = useState('');
  const [copied, setCopied] = useState<string>();
  const [manual, setManual] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const message = [summary, note.trim()].filter(Boolean).join('\n');
  const copy = async () => {
    if (await copyTextToClipboard(message)) {
      setCopied(message);
    } else if (field.current) {
      // Keep the whole note selectable if the browser denies clipboard access.
      setNote(message);
      setManual(true);
      requestAnimationFrame(() => field.current?.select());
    }
  };
  return <WorkspaceDialog title={t('workspace.feedback')} close={close} className="ws-feedback">
    <p>{manual ? t('connectedApps.toast.copyFailed') : t('workspace.feedbackHelp')}</p>
    {!manual && <div className="ws-note-context">{summary}</div>}
    <textarea ref={field} rows={4} autoComplete="off" aria-label={t('workspace.feedbackPrompt')}
      placeholder={t('workspace.feedbackPrompt')} value={note} readOnly={manual}
      onChange={event => setNote(event.target.value)} />
    <button type="button" className="ws-action ws-primary" onClick={manual ? close : copy} aria-live="polite">
      {manual ? t('common.close') : copied === message ? <><Check />{t('common.copied')}</> : <><Copy />{t('common.copy')}</>}
    </button>
  </WorkspaceDialog>;
}
