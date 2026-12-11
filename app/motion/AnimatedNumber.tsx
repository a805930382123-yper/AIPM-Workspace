import { m } from 'motion/react';
import { isMotionDisabled, SPRING_SNAPPY } from './config';

export function AnimatedNumber({ value }: { value: number }) {
  return isMotionDisabled() ? (
    <span className="animated-number">{value}</span>
  ) : (
    <m.span
      key={value}
      className="animated-number"
      initial={{ opacity: 0, y: 3 }}
      animate={{ opacity: 1, y: 0 }}
      transition={SPRING_SNAPPY}
    >
      {value}
    </m.span>
  );
}
