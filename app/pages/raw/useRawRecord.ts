import { useEffect, useState } from 'react';
import { api, type Raw, type RawListItem } from '../../api';

// A refreshed summary has a new identity, including after an edit or removal.
const details = new WeakMap<RawListItem, Raw>();

export function useRawRecord(item: RawListItem | null) {
  const [result, setResult] = useState<{ item: RawListItem; raw?: Raw; error?: string }>();
  const available = item && ('body' in item ? item : details.get(item));
  useEffect(() => {
    if (!item || available) return;
    const controller = new AbortController();
    void api<Raw>(`/api/raw/${encodeURIComponent(item.id)}`, { signal: controller.signal })
      .then((raw) => {
        if (controller.signal.aborted) return;
        details.set(item, raw);
        setResult({ item, raw });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setResult({ item, error: error instanceof Error ? error.message : '无法读取原文。' });
      });
    return () => controller.abort();
  }, [available, item]);
  // Keep the mounted editor across list refreshes of the same revision. A different
  // selection or a failed revalidation must never receive this retained body.
  const prior = result?.raw;
  const retained =
    item &&
    prior &&
    prior.id === item.id &&
    prior.bodyRevision === item.bodyRevision &&
    prior.bodyEditedAt === item.bodyEditedAt &&
    prior.origin?.processing_policy === item.origin?.processing_policy
      ? prior
      : null;
  return {
    raw: available ?? retained,
    error: result?.item === item ? result?.error : undefined,
  };
}
