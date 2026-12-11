import React, { createContext, useContext, type ReactNode } from 'react';
import { LazyMotion, MotionConfig, domMax } from 'motion/react';

export const SPRING_SNAPPY = { type: 'spring', stiffness: 484, damping: 44 } as const;
export const SPRING_GENTLE = { type: 'spring', stiffness: 289, damping: 34 } as const;
export const EASE_OUT = [0.22, 1, 0.36, 1] as const;
export const BLUR_SWAP = {
  initial: { opacity: 0, filter: 'blur(4px)', y: 4 },
  animate: { opacity: 1, filter: 'blur(0px)', y: 0 },
  transition: { duration: 0.18, ease: EASE_OUT },
};

export function isMotionDisabled() {
  return (
    typeof window === 'undefined' ||
    !window.matchMedia ||
    /jsdom/i.test(window.navigator.userAgent) ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

const Installed = createContext(false);

export function WorkspaceMotionProvider({ children }: { children: ReactNode }) {
  if (useContext(Installed)) return children;
  return React.createElement(
    Installed.Provider,
    { value: true },
    React.createElement(LazyMotion, {
      features: domMax,
      strict: true,
      children: React.createElement(MotionConfig, { reducedMotion: isMotionDisabled() ? 'always' : 'user' }, children),
    }),
  );
}
