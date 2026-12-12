import { useCallback, useEffect, useRef, useState } from 'react';
import { getCurrentUser } from './api';

const SAVE_DELAY_MS = 600;

export function useAutosave<T extends object>(
  draft: T | null,
  persist: (draft: T) => Promise<unknown>,
  { paused = false, hasUnappliedChanges = false } = {},
) {
  const [saved, setSaved] = useState<T>();
  const [saving, setSaving] = useState(false);
  const [failedDraft, setFailedDraft] = useState<T>();
  const inFlight = useRef<{ draft: T; finished: Promise<void> }>();
  const mounted = useRef(false);
  const pending = draft !== null && draft !== saved;
  const failed = pending && failedDraft === draft;
  const queued = useRef<T | null>(null);

  const saveNow = useCallback((snapshot: T) => {
    if (inFlight.current) return;
    if (mounted.current) {
      setSaving(true);
      setFailedDraft(undefined);
    }
    const finished = persist(snapshot).then(() => {
      if (mounted.current) setSaved(snapshot);
    }, () => {
      if (mounted.current) setFailedDraft(snapshot);
    }).finally(() => {
      inFlight.current = undefined;
      if (mounted.current) setSaving(false);
    });
    inFlight.current = { draft: snapshot, finished };
  }, [persist]);

  useEffect(() => {
    queued.current = pending && !failed && !paused ? draft : null;
    if (!queued.current || saving) return;
    const snapshot = queued.current;
    const timer = window.setTimeout(() => saveNow(snapshot), SAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [draft, pending, failed, paused, saving, saveNow]);

  useEffect(() => {
    mounted.current = true;
    const userId = getCurrentUser()?.id;
    return () => {
      mounted.current = false;
      const snapshot = queued.current;
      const active = inFlight.current;
      if (!snapshot || snapshot === active?.draft) return;
      // Let the pending edit finish across in-app navigation, in write order and under the same account.
      const flush = () => {
        if (userId && getCurrentUser()?.id === userId) saveNow(snapshot);
      };
      if (active) void active.finished.then(flush);
      else flush();
    };
  }, [saveNow]);

  useEffect(() => {
    if (!pending && !saving && !hasUnappliedChanges) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, [pending, saving, hasUnappliedChanges]);

  return {
    pending,
    saving,
    saved: draft !== null && saved === draft,
    failed,
    saveNow: () => {
      if (pending) saveNow(draft);
    },
  };
}
