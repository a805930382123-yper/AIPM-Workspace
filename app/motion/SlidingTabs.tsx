import { useId } from 'react';
import { m } from 'motion/react';
import { isMotionDisabled, SPRING_SNAPPY } from './config';

export function SlidingIndicator({
  layoutId,
  className = 'sliding-indicator',
}: {
  layoutId: string;
  className?: string;
}) {
  return isMotionDisabled() ? (
    <span className={className} aria-hidden="true" />
  ) : (
    <m.span layoutId={layoutId} className={className} aria-hidden="true" transition={SPRING_SNAPPY} />
  );
}

type TabsProps<T extends string> = {
  tabs: readonly { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
  label: string;
  idPrefix?: string;
  controls?: string;
  disabled?: boolean;
  layoutId?: string;
  className?: string;
};

export function SlidingTabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
  idPrefix,
  controls,
  disabled,
  layoutId,
  className = 'sliding-tabs',
}: TabsProps<T>) {
  const uniqueId = useId();
  return (
    <div className={className} role="tablist" aria-label={label}>
      {tabs.map(({ id, label: text }, index) => (
        <button
          key={id}
          type="button"
          role="tab"
          id={idPrefix && idPrefix + '-' + id}
          aria-controls={controls}
          aria-selected={id === value}
          tabIndex={id === value ? 0 : -1}
          disabled={disabled}
          onClick={() => onChange(id)}
          onKeyDown={(event) => {
            let next;
            switch (event.key) {
              case 'ArrowLeft':
                next = (index + tabs.length - 1) % tabs.length;
                break;
              case 'ArrowRight':
                next = (index + 1) % tabs.length;
                break;
              case 'Home':
                next = 0;
                break;
              case 'End':
                next = tabs.length - 1;
                break;
              default:
                return;
            }
            event.preventDefault();
            onChange(tabs[next].id);
            event.currentTarget.parentElement?.querySelectorAll('button')[next].focus();
          }}
        >
          {id === value && <SlidingIndicator layoutId={layoutId ?? uniqueId} />}
          <span className="tab-label">{text}</span>
        </button>
      ))}
    </div>
  );
}
