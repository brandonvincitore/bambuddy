import { useId, useState, type FormEvent } from 'react';
import { Key, Loader2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import { useToast } from '../contexts/ToastContext';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { checkPasswordComplexity, passwordIssueLabels } from '../utils/password';
import { Button } from './Button';
import { Card, CardContent, CardHeader } from './Card';
import { ScrollableModalOverlay } from './ScrollableModalOverlay';

const field = 'block w-full mt-2 px-3 py-3 bg-bambu-dark border border-bambu-dark-tertiary rounded-lg text-white placeholder-bambu-gray focus:outline-none focus:ring-2 focus:ring-bambu-green/50';

// The account menu and Settings both change the signed-in user's own password.
// Keep their drafts local to the open dialog and use the same rules as user setup.
export function ChangePasswordDialog({ username, onClose }: { username: string; onClose: () => void }) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [pending, setPending] = useState(false);
  const id = useId();
  const dialog = useDialogFocus(true, pending, onClose);
  const issue = checkPasswordComplexity(next);
  const mismatch = !!confirmation && next !== confirmation;
  const ready = !pending && !!current && !issue && next === confirmation;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setPending(true);
    try {
      await api.changePassword(current, next);
      showToast(t('changePassword.success'), 'success');
      onClose();
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('changePassword.failed'), 'error');
      setPending(false);
    }
  };

  return <ScrollableModalOverlay className="bg-black/70" onClick={pending ? undefined : onClose}>
    <Card ref={dialog} role="dialog" aria-modal="true" tabIndex={-1} aria-labelledby={id}
      className="ws-change-password w-full max-w-md" onClick={e => e.stopPropagation()}>
      <CardHeader>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Key className="w-5 h-5 text-bambu-green" />
            <h2 id={id} className="text-lg font-semibold text-white">{t('changePassword.title')}</h2>
          </div>
          <Button variant="ghost" size="sm" aria-label={t('common.close')} onClick={onClose} disabled={pending}>
            <X className="w-5 h-5" />
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-4">
          <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
          <label className="block text-sm font-medium text-white">
            {t('changePassword.currentPassword')}
            <input type="password" className={field} autoComplete="current-password" required readOnly={pending}
              placeholder={t('changePassword.currentPasswordPlaceholder')} value={current} onChange={e => setCurrent(e.target.value)} />
          </label>
          <div>
            <label className="block text-sm font-medium text-white">
              {t('changePassword.newPassword')}
              <input type="password" className={field} autoComplete="new-password" minLength={8} required readOnly={pending}
                placeholder={t('login.resetPassword.newPasswordPlaceholder')} aria-describedby={id + '-rules'}
                value={next} onChange={e => setNext(e.target.value)} />
            </label>
            <p id={id + '-rules'} className="text-bambu-gray text-xs mt-2" aria-live="polite">
              {t(next && issue && issue !== 'tooShort' ? passwordIssueLabels[issue] : 'settings.passwordRequirements')}
            </p>
          </div>
          <div>
            <label className="block text-sm font-medium text-white">
              {t('changePassword.confirmPassword')}
              <input type="password" className={field} autoComplete="new-password" minLength={8} required readOnly={pending}
                placeholder={t('changePassword.confirmPasswordPlaceholder')} value={confirmation}
                aria-invalid={mismatch} aria-describedby={mismatch ? id + '-mismatch' : undefined}
                onChange={e => setConfirmation(e.target.value)} />
            </label>
            {mismatch && <p id={id + '-mismatch'} className="text-red-700 dark:text-red-400 text-xs mt-1" role="status">
              {t('changePassword.passwordsDoNotMatch')}
            </p>}
          </div>
          <div className="flex flex-wrap justify-end gap-3">
            <Button type="button" variant="secondary" onClick={onClose} disabled={pending}>{t('common.cancel')}</Button>
            <Button type="submit" disabled={!ready}>
              {pending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Key className="w-4 h-4" />}
              {t(pending ? 'changePassword.changing' : 'changePassword.title')}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  </ScrollableModalOverlay>;
}
