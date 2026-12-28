import { formatElapsed } from '../utils/date';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { api, type SliceJobProgress, type SliceJobState, type SliceJobStatus } from '../api/client';
import { useToast } from './ToastContext';
import { useAuth } from './AuthContext';
import { AlertModal } from '../components/AlertModal';
import { PrintModal } from '../components/PrintModal';

interface TrackedJob {
  id: number;
  sourceName: string;
}

interface SliceJobTrackerContextValue {
  trackJob: (id: number, sourceName: string) => void;
}

const SliceJobTrackerContext = createContext<SliceJobTrackerContextValue | null>(null);

const POLL_INTERVAL_MS = 1500;
const TICK_INTERVAL_MS = 1000;

const toastIdFor = (jobId: number) => `slice-job-${jobId}`;

// The "Sliced X" toast carries an "Add to queue" action (#3880), so it stays up long enough to be clicked.
const COMPLETED_TOAST_MS = 10_000;

/** What the "Add to queue" action opens: the file the slice produced, in the normal print dialog. */
interface PrintTarget {
  libraryFileId?: number;
  archiveId?: number;
  name: string;
}

/** Decode percent-encoded characters in a filename so the toast doesn't
 * show `stormtrooper-helmet%20h2d.3mf` for files that came from a source
 * with URL-encoded names (MakerWorld API, S3 path tails, etc.). The
 * MakerWorld import path now decodes at persist time, but already-imported
 * rows still carry the encoded form — this is a belt-and-suspenders
 * decode at display time so old rows look right too. Wrapped in try/catch
 * because malformed encodings (`%XY` where XY isn't hex) throw URIError. */
function prettifyFilename(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

export function SliceJobTrackerProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { showToast, showPersistentToast, dismissToast } = useToast();
  const { hasPermission } = useAuth();
  // Read through a ref so completeJob (a dependency of the poll loop) doesn't change identity, and restart the
  // poller, whenever the auth context hands out a new hasPermission.
  const hasPermissionRef = useRef(hasPermission);
  hasPermissionRef.current = hasPermission;
  const queryClient = useQueryClient();
  // The sliced file the user chose to queue from the toast; opens the print dialog.
  const [printTarget, setPrintTarget] = useState<PrintTarget | null>(null);
  const [activeJobs, setActiveJobs] = useState<TrackedJob[]>([]);
  // A failed slice surfaces as an acknowledge-only modal, not a toast: the
  // slicer's reason (e.g. "objects over the bed boundary") is actionable and
  // a 3s toast hides it before it can be read.
  const [sliceError, setSliceError] = useState<{ name: string; detail: string } | null>(null);

  // Stable mutable ref so the polling effect can read the current list
  // without re-subscribing every time it changes.
  const activeJobsRef = useRef<TrackedJob[]>([]);
  activeJobsRef.current = activeJobs;

  // Per-job start time, latest phase, and latest progress snapshot,
  // kept in refs so the 1s tick doesn't need to re-render on every
  // update. Keyed by job id.
  const startedAtRef = useRef<Map<number, number>>(new Map());
  const phaseRef = useRef<Map<number, SliceJobStatus>>(new Map());
  const progressRef = useRef<Map<number, SliceJobProgress | null>>(new Map());

  const renderProgressToast = useCallback(
    (job: TrackedJob) => {
      const startedAt = startedAtRef.current.get(job.id);
      if (startedAt == null) return;
      const elapsedSecs = (Date.now() - startedAt) / 1000;
      const phase = phaseRef.current.get(job.id) ?? 'pending';
      const elapsedStr = formatElapsed(elapsedSecs);
      const progress = progressRef.current.get(job.id) ?? null;
      const hasUseful = progress && progress.stage && progress.total_percent > 0;
      if (phase === 'running' && hasUseful) {
        const name = prettifyFilename(job.sourceName);
        const stage = progress.stage;
        const percent = Math.min(100, Math.max(0, Math.round(progress.total_percent)));
        // Cross-class slice-all (#1493) feeds the same toast through N
        // sequential per-plate slices; the augmented snapshot tells us
        // which plate is currently running so the user sees the loop
        // progress, not just a single repeating bar.
        const isMultiPlateLoop =
          typeof progress.multi_plate_index === 'number' &&
          typeof progress.multi_plate_count === 'number' &&
          progress.multi_plate_count > 1;
        const message = isMultiPlateLoop
          ? t(
              'slice.runningWithProgressMultiPlate',
              'Plate {{plateIndex}} of {{plateCount}} • {{name}} — {{stage}} ({{percent}}%) — {{elapsed}}',
              {
                plateIndex: progress.multi_plate_index,
                plateCount: progress.multi_plate_count,
                name,
                stage,
                percent,
                elapsed: elapsedStr,
              },
            )
          : t(
              'slice.runningWithProgress',
              '{{name}} — {{stage}} ({{percent}}%) — {{elapsed}}',
              { name, stage, percent, elapsed: elapsedStr },
            );
        showPersistentToast(toastIdFor(job.id), message, 'loading');
        return;
      }
      const messageKey = phase === 'pending' ? 'slice.queuedToast' : 'slice.runningToast';
      const fallback =
        phase === 'pending'
          ? 'Queued: {{name}} — {{elapsed}}'
          : 'Slicing {{name}} — {{elapsed}}';
      showPersistentToast(
        toastIdFor(job.id),
        t(messageKey, fallback, { name: prettifyFilename(job.sourceName), elapsed: elapsedStr }),
        'loading',
      );
    },
    [showPersistentToast, t],
  );

  const trackJob = useCallback(
    (id: number, sourceName: string) => {
      setActiveJobs((prev) => (prev.some((j) => j.id === id) ? prev : [...prev, { id, sourceName }]));
      startedAtRef.current.set(id, Date.now());
      phaseRef.current.set(id, 'pending');
      progressRef.current.set(id, null);
      // Render the initial frame immediately so the user sees the toast
      // before the first tick lands (~1s delay otherwise).
      renderProgressToast({ id, sourceName });
    },
    [renderProgressToast],
  );

  const completeJob = useCallback(
    (job: TrackedJob, state: SliceJobState) => {
      // Claim completion before running any user-visible side effects.
      if (!startedAtRef.current.delete(job.id)) return;

      setActiveJobs((prev) => prev.filter((j) => j.id !== job.id));
      phaseRef.current.delete(job.id);
      progressRef.current.delete(job.id);

      dismissToast(toastIdFor(job.id));

      if (state.status === 'completed') {
        // Queueing an archive also takes the reprint permission (the Archives page's Reprint); a re-sliced archive
        // belongs to whoever sliced it, so either reprint permission covers it.
        const result = state.result;
        const can = hasPermissionRef.current;
        const target: PrintTarget | null =
          !result || !can('queue:create')
            ? null
            : state.kind === 'archive'
              ? 'archive_id' in result && result.archive_id && (can('archives:reprint_own') || can('archives:reprint_all'))
                ? { archiveId: result.archive_id, name: result.name }
                : null
              : 'library_file_id' in result && result.library_file_id
                ? { libraryFileId: result.library_file_id, name: result.name }
                : null;
        const message = t('slice.completedToast', 'Sliced {{name}}', { name: prettifyFilename(job.sourceName) });
        if (target) {
          showToast(message, 'success', {
            action: { label: t('slice.addToQueue', 'Add to queue'), onClick: () => setPrintTarget(target) },
            durationMs: COMPLETED_TOAST_MS,
          });
        } else {
          showToast(message, 'success');
        }
        // The result normally lands next to its source, including on an
        // external mount. When the mount can't take it the file is still
        // kept — in managed storage — but the user has to be told, or they
        // go looking on the share and find nothing (#2810).
        const fallback =
          state.result && 'external_write_fallback' in state.result
            ? state.result.external_write_fallback
            : null;
        if (fallback) {
          showToast(
            t(
              'slice.externalWriteFallbackToast',
              'Saved to the internal library: the external folder could not be written to',
            ),
            'warning',
          );
        }
      } else if (state.status === 'failed') {
        setSliceError({
          name: prettifyFilename(job.sourceName),
          detail: state.error_detail || t('slice.failed'),
        });
      }

      // Refresh whichever list owns the result. Both are cheap to invalidate.
      queryClient.invalidateQueries({ queryKey: ['library-files'] });
      queryClient.invalidateQueries({ queryKey: ['archives'] });
    },
    [dismissToast, queryClient, showToast, t],
  );

  // Status polling. Updates phase on each successful poll and triggers
  // completeJob on terminal states.
  useEffect(() => {
    if (activeJobs.length === 0) return;
    let cancelled = false;
    let polling = false;
    const interval = setInterval(async () => {
      if (cancelled || polling) return;
      polling = true;
      try {
        const snapshot = [...activeJobsRef.current];
        for (const job of snapshot) {
          try {
            const state = await api.getSliceJob(job.id);
            // The tracker may have been torn down while this was in flight.
            if (cancelled) return;
            phaseRef.current.set(job.id, state.status);
            // Capture the latest progress snapshot if the sidecar fed
            // one through. The 1s tick re-renders the toast off this ref.
            if (state.progress) {
              progressRef.current.set(job.id, state.progress);
            }
            if (state.status === 'completed' || state.status === 'failed') {
              completeJob(job, state);
            }
          } catch {
            // Transient poll failure — stay tracked, retry next tick.
          }
        }
      } finally {
        polling = false;
      }
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [activeJobs.length, completeJob]);

  // 1Hz tick that re-renders each persistent progress toast with the
  // current elapsed time. Independent of the status poll so the counter
  // stays smooth even while the backend is slow to respond.
  useEffect(() => {
    if (activeJobs.length === 0) return;
    const tick = setInterval(() => {
      for (const job of activeJobsRef.current) {
        renderProgressToast(job);
      }
    }, TICK_INTERVAL_MS);
    return () => clearInterval(tick);
  }, [activeJobs.length, renderProgressToast]);

  return (
    <SliceJobTrackerContext.Provider value={{ trackJob }}>
      {children}
      {printTarget && (
        <PrintModal
          key={printTarget.libraryFileId ?? `a${printTarget.archiveId}`}
          mode="create"
          libraryFileId={printTarget.libraryFileId}
          archiveId={printTarget.archiveId}
          archiveName={prettifyFilename(printTarget.name)}
          onClose={() => setPrintTarget(null)}
          onSuccess={() => setPrintTarget(null)}
        />
      )}
      {sliceError && (
        <AlertModal
          title={t('slice.failedTitle')}
          subtitle={sliceError.name}
          message={sliceError.detail}
          onClose={() => setSliceError(null)}
        />
      )}
    </SliceJobTrackerContext.Provider>
  );
}

export function useSliceJobTracker(): SliceJobTrackerContextValue {
  const ctx = useContext(SliceJobTrackerContext);
  if (!ctx) {
    throw new Error('useSliceJobTracker must be used inside SliceJobTrackerProvider');
  }
  return ctx;
}
