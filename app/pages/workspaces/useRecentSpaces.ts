import { useEffect, useState } from 'react';
import { listSpaces } from '../../api/workspaces';

export function useRecentSpaces() {
  const [recent, setRecent] = useState<Awaited<ReturnType<typeof listSpaces>> | null>(null);
  const [listError, setListError] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let active: AbortController | undefined;
    const read = () => {
      active?.abort();
      const controller = new AbortController();
      active = controller;
      void listSpaces(controller.signal).then(
        (result) => {
          if (!controller.signal.aborted) {
            setRecent(result);
            setListError(false);
          }
        },
        () => {
          if (!controller.signal.aborted) setListError(true);
        },
      );
    };
    const verify = () => {
      if (document.visibilityState === 'hidden') return;
      setRecent(null);
      read();
    };
    read();
    window.addEventListener('focus', verify);
    return () => {
      active?.abort();
      window.removeEventListener('focus', verify);
    };
  }, [version]);

  return { recent, listError, retry: () => setVersion((number) => number + 1) };
}
