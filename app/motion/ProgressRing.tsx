export function ProgressRing({ done, total }: { done: number; total: number }) {
  const count = Math.min(total, 12),
    step = 100 / (count || 12);
  return (
    <svg
      className="weekly-progress-ring"
      width="34"
      height="34"
      viewBox="0 0 36 36"
      fill="none"
      strokeWidth="3"
      aria-hidden="true"
    >
      {count === 0 ? (
        <circle cx="18" cy="18" r="15" pathLength="100" stroke="var(--line)" strokeDasharray="4 4" />
      ) : (
        Array.from({ length: count }, (_, i) => (
          <circle
            key={i}
            cx="18"
            cy="18"
            r="15"
            pathLength="100"
            transform="rotate(-90 18 18)"
            stroke={i < Math.round((done / total) * count) ? 'var(--ok)' : 'var(--line)'}
            strokeDasharray={`${step * 0.8} ${100 - step * 0.8}`}
            strokeDashoffset={-i * step}
          />
        ))
      )}
    </svg>
  );
}
