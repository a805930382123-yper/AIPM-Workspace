import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { m } from 'motion/react';
import { isMotionDisabled, SPRING_SNAPPY } from './config';

type Toast = {
  message: string;
  tone?: 'default' | 'success' | 'danger';
  action?: { label: string; onClick: () => void };
};
const ShowToast = createContext<(toast: Toast) => void>(() => {});
const CurrentToast = createContext<{ item: Toast; id: number; dismiss: () => void } | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<{ item: Toast; id: number } | null>(null);
  return (
    <ShowToast.Provider
      value={(toast) => {
        setCurrent((previous) => ({ item: toast, id: (previous?.id ?? 0) + 1 }));
      }}
    >
      <CurrentToast.Provider value={current && { ...current, dismiss: () => setCurrent(null) }}>
        {children}
      </CurrentToast.Provider>
    </ShowToast.Provider>
  );
}

export function useToast() {
  return useContext(ShowToast);
}

function FloatingToast({ item, dismiss }: { item: Toast; dismiss: () => void }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const remaining = useRef(5000);
  useEffect(() => {
    if (hovered || focused) return;
    const started = Date.now();
    const timer = setTimeout(dismiss, remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current -= Date.now() - started;
    };
  }, [dismiss, hovered, focused]);

  const props = {
    className: 'floating-toast',
    'data-tone': item.tone ?? 'default',
    onMouseEnter: () => setHovered(true),
    onMouseLeave: () => setHovered(false),
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
    children: (
      <>
        <span>{item.message}</span>
        {item.action && (
          <button
            type="button"
            onClick={() => {
              dismiss();
              item.action?.onClick();
            }}
          >
            {item.action.label}
          </button>
        )}
        <button type="button" aria-label="关闭通知" onClick={dismiss}>
          ×
        </button>
      </>
    ),
  };
  return isMotionDisabled() ? (
    <div {...props} />
  ) : (
    <m.div {...props} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={SPRING_SNAPPY} />
  );
}

export function FloatingToastViewport() {
  const current = useContext(CurrentToast);
  return (
    <div className="floating-toast-viewport" role="status" aria-live="polite">
      {current && <FloatingToast key={current.id} {...current} />}
    </div>
  );
}
