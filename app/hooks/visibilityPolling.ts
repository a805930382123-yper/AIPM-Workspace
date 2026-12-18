export function startVisibilityPolling(load: (signal: AbortSignal) => Promise<void>, intervalMs: number) {
  let paused = document.visibilityState === 'hidden';
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;

  const read = async () => {
    timer = undefined;
    const current = generation;
    controller ??= new AbortController();
    try {
      await load(controller.signal);
    } finally {
      if (generation === current) timer = setTimeout(() => void read(), intervalMs);
    }
  };
  const cancel = () => {
    generation++;
    clearTimeout(timer);
    timer = undefined;
    controller?.abort();
    controller = undefined;
  };
  const visibilityChanged = () => {
    const hidden = document.visibilityState === 'hidden';
    if (hidden === paused) return;
    paused = hidden;
    cancel();
    if (!paused) void read();
  };
  document.addEventListener('visibilitychange', visibilityChanged);
  if (!paused) void read();
  return () => {
    document.removeEventListener('visibilitychange', visibilityChanged);
    cancel();
  };
}
