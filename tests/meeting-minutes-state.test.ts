import assert from 'node:assert/strict';
import test from 'node:test';
import { changeMinutesState, type MinutesState } from '../app/meetingMinutesState';
import type { MeetingMinuteItem } from '../app/api';
test('minutes state appends, replaces without renaming, and moves focus backward on delete', () => {
  const a = { item_id: 'm1', label: '第一场', current_version: { editable_minutes: 'A' } } as MeetingMinuteItem;
  const b = { item_id: 'm2', label: '第二场', current_version: { editable_minutes: 'B' } } as MeetingMinuteItem;
  let state: MinutesState = { minutes: [a], activeMinuteId: 'm1', activeOverlay: { type: 'add' } };
  state = changeMinutesState(state, { type: 'addSuccess', item: b });
  assert.equal(state.minutes.length, 2);
  assert.equal(state.activeMinuteId, 'm2');
  assert.equal(state.activeOverlay.type, 'none');
  state = changeMinutesState(state, {
    type: 'replaceSuccess',
    item: { ...b, label: '不应覆盖标签', current_version: { ...b.current_version, editable_minutes: '新 B' } },
  });
  assert.equal(state.activeMinuteId, 'm2');
  assert.equal(state.minutes[1].label, '第二场');
  assert.equal(state.minutes[1].current_version.editable_minutes, '新 B');
  state = changeMinutesState(state, { type: 'deleteSuccess', id: 'm2' });
  assert.equal(state.activeMinuteId, 'm1');
  state = changeMinutesState(state, { type: 'deleteSuccess', id: 'm1' });
  assert.equal(state.activeMinuteId, null);
  assert.deepEqual(state.minutes, []);
});
