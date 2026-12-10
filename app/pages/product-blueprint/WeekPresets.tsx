import { currentWeek } from '../../../services/weekly-plans/week';

export function WeekPresets({ onSelect }: { onSelect: (week: string) => void }) {
  return (
    <div className="pb-presets">
      {['本周', '下周', '下下周'].map((label, index) => (
        <button
          type="button"
          key={label}
          onClick={() => onSelect(currentWeek(new Date(Date.now() + index * 7 * 86400000)))}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
