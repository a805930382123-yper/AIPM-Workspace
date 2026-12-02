import type { ActiveOverlay, MeetingMinuteItem } from './api';

export type MinutesState = {
  minutes: MeetingMinuteItem[];
  activeMinuteId: string | null;
  activeOverlay: ActiveOverlay;
};
export type MinutesChange =
  | { type: 'addSuccess'; item: MeetingMinuteItem }
  | { type: 'replaceSuccess' | 'renameSuccess'; item: MeetingMinuteItem }
  | { type: 'deleteSuccess'; id: string };

export function changeMinutesState(state: MinutesState, change: MinutesChange): MinutesState {
  const activeOverlay: ActiveOverlay = { type: 'none' };
  if (change.type === 'addSuccess')
    return { minutes: [...state.minutes, change.item], activeMinuteId: change.item.item_id, activeOverlay };
  if (change.type === 'deleteSuccess') {
    const index = state.minutes.findIndex((item) => item.item_id === change.id);
    const minutes = state.minutes.filter((item) => item.item_id !== change.id);
    return {
      minutes,
      activeMinuteId:
        state.activeMinuteId === change.id ? (minutes[Math.max(0, index - 1)]?.item_id ?? null) : state.activeMinuteId,
      activeOverlay,
    };
  }
  return {
    ...state,
    minutes: state.minutes.map((item) =>
      item.item_id === change.item.item_id
        ? { ...change.item, ...(change.type === 'replaceSuccess' ? { label: item.label } : {}) }
        : item,
    ),
    activeOverlay,
  };
}
