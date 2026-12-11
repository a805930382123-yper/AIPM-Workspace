import type { Key, ReactNode } from 'react';
import { m } from 'motion/react';
import { BLUR_SWAP, isMotionDisabled } from './config';

export function BlurSwap({ swapKey, children, block = false }: { swapKey: Key; children: ReactNode; block?: boolean }) {
  if (isMotionDisabled()) return children;
  const Tag = block ? m.div : m.span;
  return (
    <Tag key={swapKey} className={block ? undefined : 'blur-swap-inline'} {...BLUR_SWAP}>
      {children}
    </Tag>
  );
}
