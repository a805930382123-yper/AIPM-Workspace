import type { ReactNode } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { isMotionDisabled, SPRING_GENTLE } from './config';

export function SmoothCollapse({ open, children }: { open: boolean; children: ReactNode }) {
  if (isMotionDisabled()) return open ? children : null;
  return (
    <AnimatePresence initial={false}>
      {open && (
        <m.div
          className="smooth-collapse"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={SPRING_GENTLE}
        >
          {children}
        </m.div>
      )}
    </AnimatePresence>
  );
}
