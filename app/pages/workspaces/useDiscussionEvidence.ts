import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { EvidenceRequest, EvidenceResult } from '../../../services/workspaces/evidence-types';
import { ApiError } from '../../api/client';
import { findSpaceEvidence } from '../../api/workspaces';

type Step = EvidenceRequest['step'];
type Entry = {
  context: string;
  anchor: string;
  result: EvidenceResult;
  engaged: boolean;
  following?: boolean;
  reading?: string;
  omitted?: string[];
};
type SavedDiscussion = { turnId: string; resumeKey: string };

const reminded = new Set<string>();
function reminderSeen(key: string, remember = false) {
  const storageKey = `aipm.workspace.evidence.${key}`;
  if (remember) reminded.add(key);
  try {
    if (remember) window.localStorage.setItem(storageKey, '1');
    return reminded.has(key) || window.localStorage.getItem(storageKey) === '1';
  } catch {
    return reminded.has(key);
  }
}

export function useDiscussionEvidence(
  spaceId: string,
  revision: string | undefined,
  turnId: string | undefined,
  sourcesSignature: string,
  savedDiscussion: SavedDiscussion | undefined,
) {
  const anchor = JSON.stringify([spaceId, turnId]);
  const context = JSON.stringify([anchor, revision, sourcesSignature]);
  const [entry, setEntry] = useState<Entry>();
  const [lastContext, setLastContext] = useState(context);
  const [pending, setPending] = useState<{ context: string; step: Step; hide: boolean }>();
  const [suspended, setSuspended] = useState(() => document.visibilityState === 'hidden');
  const working = useRef<AbortController | undefined>(undefined);
  const attempted = useRef<string | undefined>(undefined);
  const resumed = useRef<string | undefined>(undefined);
  const current = revision && turnId && entry?.context === context ? entry : undefined;
  const activeRequest = pending?.context === context ? pending : undefined;

  if (context !== lastContext) {
    setLastContext(context);
    setPending(undefined);
    setEntry(
      revision && turnId && entry?.anchor === anchor && entry.engaged
        ? { context, anchor, result: { kind: 'changed' }, engaged: true }
        : undefined,
    );
  }

  useLayoutEffect(() => {
    return () => {
      working.current?.abort();
      working.current = undefined;
    };
  }, [context]);

  const lookup = useCallback(
    async (step: Step, token = '', previous?: Entry, action?: 'foreground' | 'follow' | { read: string }) => {
      if (!revision || !turnId || document.visibilityState === 'hidden') return;
      const verify = action === 'foreground';
      working.current?.abort();
      const controller = new AbortController();
      working.current = controller;
      const { signal } = controller;
      if (verify || (step !== 'hint' && step !== 'resume')) setPending({ context, step, hide: verify });
      const request: EvidenceRequest =
        step === 'resume'
          ? { revision, turnId, step, key: token }
          : step === 'open' || step === 'follow'
            ? { revision, turnId, step, proof: token }
            : { revision, turnId, step };
      const result = await findSpaceEvidence(spaceId, request, signal).catch((error: unknown): EvidenceResult => ({
        kind: error instanceof ApiError && [403, 404, 409].includes(error.status) ? 'changed' : 'failed',
      }));
      if (signal.aborted) return;
      working.current = undefined;
      setPending(undefined);
      const automatic = step === 'hint' || step === 'resume';
      if (automatic && result?.kind === 'hint') {
        const refreshing = verify && previous?.result.kind === 'hint' && previous.result.key === result.key;
        if (result.hint && (refreshing || !reminderSeen(result.key))) {
          setEntry({ context, anchor, result, engaged: false });
        } else if (verify) {
          setEntry(undefined);
        }
      } else if (result?.kind === 'details' && (step !== 'resume' || result.key === token) && step !== 'hint') {
        const following = step === 'resume' || action === 'follow' || previous?.following;
        setEntry({
          context,
          anchor,
          result,
          engaged: true,
          following: Boolean(following && result.guide?.question),
          reading: typeof action === 'object' ? action.read : previous?.reading,
          omitted: previous?.omitted,
        });
      } else if (verify && automatic) {
        setEntry(undefined);
      } else if (!automatic) {
        const failure = result?.kind === 'failed' || !result ? 'failed' : 'changed';
        setEntry({ context, anchor, result: step === 'manual' && result ? result : { kind: failure }, engaged: true });
      }
      return true;
    },
    [anchor, context, revision, spaceId, turnId],
  );

  useEffect(() => {
    if (!revision || !turnId || suspended) return;
    const key = JSON.stringify([anchor, sourcesSignature]);
    let disposed = false;
    queueMicrotask(() => {
      if (disposed || attempted.current === key || working.current || document.visibilityState === 'hidden') return;
      attempted.current = key;
      if (savedDiscussion?.turnId === turnId && resumed.current !== turnId) {
        resumed.current = turnId;
        void lookup('resume', savedDiscussion.resumeKey);
      } else {
        void lookup('hint');
      }
    });
    return () => {
      disposed = true;
    };
  }, [anchor, lookup, revision, savedDiscussion, sourcesSignature, suspended, turnId]);

  useEffect(() => {
    const proof = current?.result;
    const foreground = () => {
      if (document.visibilityState === 'hidden') {
        working.current?.abort();
        working.current = undefined;
        setPending(undefined);
        setSuspended(true);
        return;
      }
      if (proof?.kind === 'hint') void lookup('hint', '', current, 'foreground');
      if (proof?.kind === 'details') void lookup('open', proof.proof, current, 'foreground');
      setSuspended(false);
    };
    window.addEventListener('focus', foreground);
    window.addEventListener('workspace-source-revoked', foreground);
    document.addEventListener('visibilitychange', foreground);
    return () => {
      window.removeEventListener('focus', foreground);
      window.removeEventListener('workspace-source-revoked', foreground);
      document.removeEventListener('visibilitychange', foreground);
    };
  }, [current, lookup]);

  const result = suspended || activeRequest?.hide ? undefined : current?.result;
  const hintKey = result?.kind === 'hint' ? result.key : undefined;
  useEffect(() => {
    if (hintKey) reminderSeen(hintKey, true);
  }, [hintKey]);

  function dismiss() {
    if (result?.kind === 'hint' || result?.kind === 'details') reminderSeen(result.key, true);
    working.current?.abort();
    working.current = undefined;
    setPending(undefined);
    setEntry(undefined);
  }

  function open() {
    if (result?.kind === 'hint') return lookup('open', result.proof);
  }

  async function follow() {
    if (result?.kind === 'details' && result.guide?.question && !current?.omitted?.length) {
      reminderSeen(result.key, true);
      return lookup('follow', result.proof, current, 'follow');
    }
  }

  function read(key: string) {
    if (result?.kind !== 'details' || !current) return;
    if (current.reading !== key) return lookup('open', result.proof, current, { read: key });
    working.current?.abort();
    working.current = undefined;
    setPending(undefined);
    setEntry({ ...current, reading: undefined });
  }

  function omit(key: string) {
    if (result?.kind !== 'details' || !current) return;
    reminderSeen(result.key, true);
    working.current?.abort();
    working.current = undefined;
    setPending(undefined);
    if ((current.omitted?.length ?? 0) + 1 >= result.items.length) {
      setEntry(undefined);
    } else {
      setEntry({
        ...current,
        following: false,
        reading: current.reading === key ? undefined : current.reading,
        omitted: [...(current.omitted ?? []), key],
      });
    }
  }

  return {
    available: Boolean(revision && turnId),
    result,
    pending: activeRequest?.step === 'hint' ? undefined : activeRequest?.step,
    following: result?.kind === 'details' && current?.following ? result.guide : undefined,
    resumeKey: result?.kind === 'details' && current?.following ? result.key : undefined,
    reading: current?.reading,
    omitted: current?.omitted,
    manual: () => lookup('manual'),
    open,
    follow,
    read,
    omit,
    dismiss,
  };
}
