import { m } from 'motion/react';
import type { ComponentPropsWithRef, MouseEventHandler } from 'react';
import { isMotionDisabled, SPRING_GENTLE } from './config';

type PanelProps = Omit<ComponentPropsWithRef<'section'>, 'onDrag' | 'onDragStart' | 'onDragEnd' | 'onAnimationStart'>;

export function MotionDialog({
  onScrimMouseDown,
  scrimClassName = 'modal-scrim',
  className = 'import-dialog',
  ...props
}: PanelProps & { scrimClassName?: string; onScrimMouseDown?: MouseEventHandler<HTMLDivElement> }) {
  const scrim = { className: scrimClassName, role: 'presentation', onMouseDown: onScrimMouseDown };
  if (isMotionDisabled())
    return (
      <div {...scrim}>
        <section role="dialog" aria-modal="true" className={className} {...props} />
      </div>
    );
  return (
    <m.div {...scrim} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15 }}>
      <m.section
        role="dialog"
        aria-modal="true"
        className={className}
        initial={{ opacity: 0, y: 8, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={SPRING_GENTLE}
        {...props}
      />
    </m.div>
  );
}

export function MotionDrawer({
  className = 'motion-drawer',
  as: Tag = 'section',
  ...props
}: PanelProps & { as?: 'section' | 'aside' }) {
  if (isMotionDisabled()) return <Tag className={className} role="dialog" {...props} />;
  const Panel = Tag === 'aside' ? m.aside : m.section;
  return (
    <Panel
      className={className}
      role="dialog"
      initial={{ x: '100%' }}
      animate={{ x: 0 }}
      transition={SPRING_GENTLE}
      {...props}
    />
  );
}
