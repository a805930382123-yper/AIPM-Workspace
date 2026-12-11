import { SmoothCollapse } from '../../motion';
import { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { getBlueprintSnapshot, listBlueprintSnapshots, saveBlueprintSnapshot } from '../../api/blueprint-snapshots';
import { dateText } from '../../api/client';
import {
  blueprintStageLabels,
  MAX_BLUEPRINT_REVIEW_LENGTH,
  type BlueprintSnapshot,
  type BlueprintSnapshotSummary,
} from '../../../services/product-blueprints/snapshot-types';
import type { Blueprint } from '../../../services/product-blueprints/types';

function snapshotLabel(snapshot: BlueprintSnapshotSummary) {
  return `${blueprintStageLabels[snapshot.stage]} · 修订 ${snapshot.blueprintRevision} · ${dateText(snapshot.createdAt)}`;
}

export function BlueprintSnapshotsPanel({
  blueprint,
  dirty,
  review,
  onReviewChange,
  onBusyChange,
}: {
  blueprint: Blueprint;
  dirty: boolean;
  review: string | null;
  onReviewChange: (review: string | null) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const { id, revision, status } = blueprint;
  const [items, setItems] = useState<BlueprintSnapshotSummary[]>([]);
  const [selected, setSelected] = useState<BlueprintSnapshot | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void listBlueprintSnapshots(id, controller.signal)
      .then(({ items }) => setItems(items))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setHistoryError(error instanceof Error ? error.message : '无法读取历史快照。');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [id]);

  async function open(snapshotId: string) {
    setSelected(null);
    setSelectedId(snapshotId);
    setHistoryError('');
    if (!snapshotId) return;
    setLoading(true);
    try {
      setSelected(await getBlueprintSnapshot(id, snapshotId));
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : '无法读取该快照。');
      setSelectedId('');
    } finally {
      setLoading(false);
    }
  }

  async function save() {
    if (review === null || !review.trim() || dirty || saving) return;
    setSaving(true);
    onBusyChange(true);
    setSaveError('');
    try {
      const snapshot = await saveBlueprintSnapshot(id, revision, review);
      setItems((current) => [snapshot, ...current]);
      onReviewChange(null);
      await open(snapshot.id);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '无法保存快照。');
    } finally {
      setSaving(false);
      onBusyChange(false);
    }
  }

  return (
    <section className="pb-panel">
      <h2>阶段评审</h2>
      {dirty && <p>保存当前构想的修改后，即可创建评审快照。</p>}
      {review === null ? (
        <button type="button" disabled={dirty || loading || saving} onClick={() => onReviewChange('')}>
          新建阶段评审
        </button>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <p>
            当前阶段 {blueprintStageLabels[status]} · 修订 {revision}
          </p>
          <label className="pb-field">
            <span>评审意见</span>
            <textarea
              value={review}
              onChange={(event) => onReviewChange(event.target.value)}
              disabled={saving}
              rows={4}
              maxLength={MAX_BLUEPRINT_REVIEW_LENGTH}
              required
            />
          </label>
          <div className="pb-presets">
            <button type="submit" className="primary-button" disabled={dirty || loading || saving || !review.trim()}>
              {saving ? '正在保存…' : '保存评审快照'}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                onReviewChange(null);
                setSaveError('');
              }}
            >
              取消评审
            </button>
          </div>
          {saveError && <p role="alert">{saveError}</p>}
        </form>
      )}

      <h3>历史快照</h3>
      {historyError && <p role="alert">{historyError}</p>}
      {items.length > 0 ? (
        <label className="pb-field">
          <span>选择历史版本</span>
          <select disabled={loading || saving} value={selectedId} onChange={(event) => void open(event.target.value)}>
            <option value="">请选择历史版本</option>
            {items.map((snapshot) => (
              <option key={snapshot.id} value={snapshot.id}>
                {snapshotLabel(snapshot)}
              </option>
            ))}
          </select>
        </label>
      ) : !loading && !historyError ? (
        <p>还没有阶段评审快照。</p>
      ) : null}
      {loading && <p role="status">正在读取历史快照…</p>}
      <SmoothCollapse open={!!selected}>
        {selected && (
          <article className="pb-card" aria-label="阶段评审快照">
            <p>{snapshotLabel(selected)}</p>
            {selected.available ? (
              <>
                <h3>评审意见</h3>
                <p style={{ whiteSpace: 'pre-wrap' }}>{selected.review}</p>
                <h3>当时的构想</h3>
                <ReactMarkdown skipHtml disallowedElements={['a', 'img']} unwrapDisallowed>
                  {selected.markdown}
                </ReactMarkdown>
              </>
            ) : (
              <p>历史来源已不可用，本次评审内容已隐藏。</p>
            )}
          </article>
        )}
      </SmoothCollapse>
    </section>
  );
}
