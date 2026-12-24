import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { ApiError } from '../../api/client';
import {
  metricCompareReadRaw,
  metricCompareReadWiki,
  metricCompareVisibleRaws,
  metricCompareVisibleWikis,
  type MetricCompareRawEntry,
  type MetricCompareWikiEntry,
} from '../../api/metric-compare';
import { inspectSource } from '../../components/InspectorDrawer';
import { emitSourceRevoked } from './wikiShared';
import {
  DENOMINATOR_DIFFERS_WARNING,
  EMPTY_METRIC_HINT,
  METRIC_COMPARE_NOTICE,
  METRIC_EVIDENCE_LABEL,
  METRIC_FIELD_KEYS,
  METRIC_FIELD_LABELS,
  METRIC_MISSING_LABEL,
  RATIO_HINT_DIFFERS_WARNING,
  RECHECKING_MESSAGE,
  REVOKED_MESSAGE,
  SAME_SOURCE_NOTICE,
  MetricManualSelectionError,
  applyManualField,
  clearManualField,
  compareMetricSides,
  metricSideIsBlank,
  parseMetricSide,
  restoreManualSide,
  splitMetricSentences,
  type MetricFieldKey,
  type MetricManualTarget,
  type MetricOrigin,
  type MetricReadableRaw,
  type MetricSide,
  type MetricSpan,
} from '../../../services/wiki/metric-compare';

type SideKey = 'A' | 'B';
type SideStatus = 'empty' | 'loading' | 'ready' | 'rechecking' | 'revoked' | 'failed';
type Suspended = { body: string; auto: MetricSide; current: MetricSide };
type SideState = {
  selection: MetricOrigin | null;
  status: SideStatus;
  gen: number;
  body: string;
  auto: MetricSide | null;
  current: MetricSide | null;
  linkedRaws: MetricReadableRaw[];
  message: string;
  suspended: Suspended | null;
  selectionRange: MetricSpan | null;
  expanded: boolean;
};
type State = {
  catalogStatus: 'loading' | 'rechecking' | 'ready' | 'failed';
  catalogGen: number;
  rawCatalog: MetricCompareRawEntry[];
  wikiCatalog: MetricCompareWikiEntry[];
  sides: Record<SideKey, SideState>;
};
type Hit = { kind: 'raw' | 'wiki'; id: string };
type Action =
  | { type: 'catalog/ready'; gen: number; raws: MetricCompareRawEntry[]; wikis: MetricCompareWikiEntry[] }
  | { type: 'catalog/failed'; gen: number }
  | { type: 'catalog/retry' }
  | { type: 'side/select'; side: SideKey; origin: MetricOrigin }
  | { type: 'side/clear'; side: SideKey }
  | {
      type: 'side/ready';
      side: SideKey;
      gen: number;
      body: string;
      auto: MetricSide;
      linkedRaws: MetricReadableRaw[];
      recheck?: number;
    }
  | { type: 'side/failed'; side: SideKey; gen: number; message: string; recheck?: number }
  | { type: 'revoked'; hit: Hit; relatedHit?: Hit; catalogGen: number }
  | { type: 'manual'; side: SideKey; target: MetricManualTarget; range: MetricSpan }
  | { type: 'manual/clear'; side: SideKey; target: MetricManualTarget; range: MetricSpan }
  | { type: 'side/reset'; side: SideKey }
  | { type: 'side/selection'; side: SideKey; range: MetricSpan | null }
  | { type: 'side/expand'; side: SideKey; expanded: boolean }
  | { type: 'swap' };

const SIDE_KEYS: SideKey[] = ['A', 'B'];
const emptySide = (): SideState => ({
  selection: null,
  status: 'empty',
  gen: 0,
  body: '',
  auto: null,
  current: null,
  linkedRaws: [],
  message: '',
  suspended: null,
  selectionRange: null,
  expanded: false,
});
const sameSource = (a: MetricOrigin | null, b: MetricOrigin | null) => !!a && !!b && a.kind === b.kind && a.id === b.id;
const isRevokedError = (error: unknown) =>
  error instanceof ApiError &&
  ((error.status === 403 && error.code === 'MEETING_SOURCE_RESTRICTED') ||
    error.status === 404 ||
    (error.status === 409 &&
      (error.code === 'KNOWLEDGE_SOURCE_MISSING' || error.code === 'MEETING_SOURCE_RESTRICTED')));
const update = (state: State, side: SideKey, patch: Partial<SideState>): State => ({
  ...state,
  sides: { ...state.sides, [side]: { ...state.sides[side], ...patch } },
});

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'catalog/ready':
      if (action.gen !== state.catalogGen) return state;
      return { ...state, catalogStatus: 'ready', rawCatalog: action.raws, wikiCatalog: action.wikis };
    case 'catalog/failed':
      return action.gen !== state.catalogGen ? state : { ...state, catalogStatus: 'failed' };
    case 'catalog/retry':
      return { ...state, catalogStatus: 'loading' };
    case 'side/select':
      return update(state, action.side, {
        ...emptySide(),
        selection: action.origin,
        status: 'loading',
        // The generation only grows, so every late response from an older selection is ignored.
        gen: state.sides[action.side].gen + 1,
      });
    case 'side/clear':
      return update(state, action.side, { ...emptySide(), gen: state.sides[action.side].gen + 1 });
    case 'side/ready': {
      const side = state.sides[action.side];
      if (side.gen !== action.gen) return state;
      if (action.recheck !== undefined) {
        if (side.status !== 'rechecking' || action.recheck !== state.catalogGen) return state;
        const current = restoreManualSide(action.auto, action.body, side.suspended, { raws: action.linkedRaws });
        return update(state, action.side, {
          status: 'ready',
          body: action.body,
          auto: action.auto,
          current,
          linkedRaws: action.linkedRaws,
          message: '',
          suspended: null,
          expanded: metricSideIsBlank(current),
        });
      }
      if (side.status !== 'loading') return state;
      return update(state, action.side, {
        status: 'ready',
        body: action.body,
        auto: action.auto,
        current: action.auto,
        linkedRaws: action.linkedRaws,
        message: '',
        suspended: null,
        expanded: metricSideIsBlank(action.auto),
      });
    }
    case 'side/failed': {
      const side = state.sides[action.side];
      if (side.gen !== action.gen) return state;
      if (action.recheck !== undefined) {
        if (side.status !== 'rechecking' || action.recheck !== state.catalogGen) return state;
        // A failed re-check clears the side completely; nothing of the suspended content returns.
        return update(state, action.side, {
          ...emptySide(),
          status: 'revoked',
          message: action.message,
          gen: side.gen,
        });
      }
      if (side.status !== 'loading') return state;
      return update(state, action.side, {
        ...emptySide(),
        selection: side.selection,
        status: 'failed',
        gen: side.gen,
        message: action.message,
      });
    }
    case 'revoked': {
      let next: State = {
        ...state,
        catalogGen: Math.max(state.catalogGen + 1, action.catalogGen),
        catalogStatus: 'rechecking',
        rawCatalog: [],
        wikiCatalog: [],
      };
      for (const key of SIDE_KEYS) {
        const side = state.sides[key];
        if (!side.selection) continue;
        const selection = side.selection;
        const direct = [action.hit, action.relatedHit].some(
          (hit) =>
            hit &&
            ((hit.kind === selection.kind && hit.id === selection.id) ||
              (hit.kind === 'raw' && side.linkedRaws.some((raw) => raw.id === hit.id))),
        );
        if (direct)
          next = update(next, key, { ...emptySide(), status: 'revoked', message: REVOKED_MESSAGE, gen: side.gen + 1 });
        else if (side.status === 'loading' || (selection.kind === 'wiki' && side.status === 'ready')) {
          // A Wiki may depend on restricted sources through derivations the client cannot see: hide it until re-verified.
          next = update(next, key, {
            status: 'rechecking',
            gen: side.gen + 1,
            body: '',
            auto: null,
            current: null,
            linkedRaws: [],
            message: RECHECKING_MESSAGE,
            selectionRange: null,
            suspended: side.auto && side.current ? { body: side.body, auto: side.auto, current: side.current } : null,
          });
        }
      }
      return next;
    }
    case 'manual': {
      const side = state.sides[action.side];
      if (side.status !== 'ready' || !side.current) return state;
      try {
        const current = applyManualField(side.current, action.target, action.range.start, action.range.end, side.body, {
          raws: side.linkedRaws,
        });
        return update(state, action.side, { current, selectionRange: null, message: '' });
      } catch (error) {
        return update(state, action.side, {
          message: error instanceof MetricManualSelectionError ? error.message : '选区无效，已拒绝归位。',
        });
      }
    }
    case 'manual/clear': {
      const side = state.sides[action.side];
      if (side.status !== 'ready' || !side.current) return state;
      return update(state, action.side, {
        current: clearManualField(side.current, action.target, action.range),
        message: '',
      });
    }
    case 'side/reset': {
      const side = state.sides[action.side];
      if (side.status !== 'ready' || !side.auto) return state;
      return update(state, action.side, { current: side.auto, selectionRange: null, message: '' });
    }
    case 'side/selection':
      return update(state, action.side, { selectionRange: action.range, message: '' });
    case 'side/expand':
      return update(state, action.side, { expanded: action.expanded });
    case 'swap':
      return { ...state, sides: { A: state.sides.B, B: state.sides.A } };
  }
}

export type MetricComparePrefill = { id: string; title: string; nonce: number };

/** Lazy 口径对比 workbench: two independent visible catalogs, guarded reads, manual UTF-16 framing, no persistence. */
export function WikiMetricCompare({
  prefill,
  onPrefillConsumed,
  onContinueStockoutCase,
  stockoutBusy = false,
}: {
  prefill: MetricComparePrefill | null;
  onPrefillConsumed: () => void;
  /** LEARN01: optional learning-path bridge to jump from comparison to the stockout case step. */
  onContinueStockoutCase?: () => void;
  stockoutBusy?: boolean;
}) {
  const [state, dispatch] = useReducer(reducer, prefill, (seed): State => ({
    catalogStatus: 'loading',
    catalogGen: 0,
    rawCatalog: [],
    wikiCatalog: [],
    sides: {
      A: seed
        ? { ...emptySide(), selection: { kind: 'wiki', id: seed.id, title: seed.title }, status: 'loading', gen: 1 }
        : emptySide(),
      B: emptySide(),
    },
  }));
  const catalogGenRef = useRef(0);
  const controllers = useRef(new Map<SideKey, AbortController>());
  const catalogControllers = useRef(new Set<AbortController>());
  const inFlight = useRef(new Map<string, AbortController>());
  const bodyRefs = useRef<Record<SideKey, HTMLPreElement | null>>({ A: null, B: null });
  const handledPrefill = useRef(prefill?.nonce ?? 0);
  const selfDispatchingRevoke = useRef(false);
  const { catalogStatus, catalogGen, sides } = state;

  const abortSide = useCallback((side: SideKey) => {
    controllers.current.get(side)?.abort();
    controllers.current.delete(side);
  }, []);

  /** Invalidates catalogs, generations and in-flight work before anything re-enters through a guarded read. */
  const revoke = useCallback((hit: Hit, relatedHit?: Hit, broadcast = false) => {
    const catalogGen = ++catalogGenRef.current;
    for (const controller of controllers.current.values()) controller.abort();
    controllers.current.clear();
    for (const controller of catalogControllers.current) controller.abort();
    catalogControllers.current.clear();
    inFlight.current.clear();
    dispatch({ type: 'revoked', hit, relatedHit, catalogGen });
    if (broadcast) {
      selfDispatchingRevoke.current = true;
      try {
        emitSourceRevoked(relatedHit ?? hit);
      } finally {
        selfDispatchingRevoke.current = false;
      }
    }
  }, []);

  /** One guarded read for first loads and permission re-checks; every 403/404/409 funnels into `revoke` or clears the side. */
  const loadSide = useCallback(
    async (side: SideKey, origin: MetricOrigin, gen: number, signal: AbortSignal, recheck?: number) => {
      const tag = { side, gen, ...(recheck !== undefined ? { recheck } : {}) };
      try {
        if (origin.kind === 'raw') {
          const doc = await metricCompareReadRaw(origin.id, signal);
          if (signal.aborted) return;
          const source: MetricOrigin = { kind: 'raw', id: doc.id, title: doc.title };
          dispatch({
            type: 'side/ready',
            ...tag,
            body: doc.body,
            auto: parseMetricSide(source, doc.body),
            linkedRaws: [],
          });
          return;
        }
        const doc = await metricCompareReadWiki(origin.id, signal);
        if (signal.aborted) return;
        const linkedRaws = await Promise.all(
          doc.sources.map((id) =>
            metricCompareReadRaw(id, signal).catch((error: unknown) => {
              if (!signal.aborted && isRevokedError(error))
                revoke({ kind: 'wiki', id: origin.id }, { kind: 'raw', id }, true);
              throw error;
            }),
          ),
        );
        if (signal.aborted) return;
        const source: MetricOrigin = { kind: 'wiki', id: doc.id, title: doc.title };
        dispatch({
          type: 'side/ready',
          ...tag,
          body: doc.body,
          auto: parseMetricSide(source, doc.body, { raws: linkedRaws }),
          linkedRaws,
        });
      } catch (error) {
        if (signal.aborted) return;
        const revoked = isRevokedError(error);
        if (revoked) {
          revoke({ kind: origin.kind, id: origin.id }, undefined, true);
          return;
        }
        dispatch({
          type: 'side/failed',
          ...tag,
          message:
            recheck !== undefined
              ? '无法复核来源权限，已停止展示，请重新选择。'
              : origin.kind === 'wiki'
                ? '无法读取该 Wiki 或其关联 Raw，请重试。'
                : '无法读取来源，请重试。',
        });
      }
    },
    [revoke],
  );

  useEffect(() => {
    const listener = (event: Event) => {
      if (selfDispatchingRevoke.current) return;
      const detail = (event as CustomEvent<{ kind?: unknown; id?: unknown }>).detail;
      if (!detail || (detail.kind !== 'raw' && detail.kind !== 'wiki') || typeof detail.id !== 'string') return;
      revoke({ kind: detail.kind, id: detail.id });
    };
    window.addEventListener('workspace-source-revoked', listener);
    return () => window.removeEventListener('workspace-source-revoked', listener);
  }, [revoke]);

  useEffect(() => {
    if (!prefill || prefill.nonce === handledPrefill.current) return;
    handledPrefill.current = prefill.nonce;
    dispatch({ type: 'side/select', side: 'A', origin: { kind: 'wiki', id: prefill.id, title: prefill.title } });
    onPrefillConsumed();
  }, [prefill, onPrefillConsumed]);

  useEffect(() => {
    if (catalogStatus !== 'loading' && catalogStatus !== 'rechecking') return;
    const controller = new AbortController();
    const registry = catalogControllers.current;
    registry.add(controller);
    const gen = catalogGen;
    void Promise.all([metricCompareVisibleRaws(controller.signal), metricCompareVisibleWikis(controller.signal)]).then(
      ([raws, wikis]) => {
        if (!controller.signal.aborted) dispatch({ type: 'catalog/ready', gen, raws, wikis });
      },
      () => {
        if (!controller.signal.aborted) dispatch({ type: 'catalog/failed', gen });
      },
    );
    return () => {
      controller.abort();
      registry.delete(controller);
    };
  }, [catalogStatus, catalogGen]);

  useEffect(() => {
    for (const side of SIDE_KEYS) {
      const current = sides[side];
      if (current.status !== 'loading' || !current.selection) continue;
      const key = `${side}:${current.gen}`;
      if (inFlight.current.has(key)) continue;
      abortSide(side);
      const controller = new AbortController();
      inFlight.current.set(key, controller);
      controllers.current.set(side, controller);
      void loadSide(side, current.selection, current.gen, controller.signal).finally(() => {
        if (inFlight.current.get(key) === controller) inFlight.current.delete(key);
        if (controllers.current.get(side) === controller) controllers.current.delete(side);
      });
    }
  }, [sides, loadSide, abortSide]);

  const { rawCatalog, wikiCatalog } = state;
  useEffect(() => {
    if (catalogStatus !== 'ready') return;
    for (const side of SIDE_KEYS) {
      const current = sides[side];
      if (current.status !== 'rechecking' || !current.selection) continue;
      const key = `${side}:${catalogGen}:${current.gen}`;
      if (inFlight.current.has(key)) continue;
      const selection = current.selection;
      const present =
        selection.kind === 'raw'
          ? rawCatalog.some((raw) => raw.id === selection.id)
          : wikiCatalog.some((wiki) => wiki.id === selection.id);
      if (!present) {
        dispatch({ type: 'side/failed', side, gen: current.gen, message: REVOKED_MESSAGE, recheck: catalogGen });
        continue;
      }
      abortSide(side);
      const controller = new AbortController();
      inFlight.current.set(key, controller);
      controllers.current.set(side, controller);
      void loadSide(side, selection, current.gen, controller.signal, catalogGen).finally(() => {
        if (inFlight.current.get(key) === controller) inFlight.current.delete(key);
        if (controllers.current.get(side) === controller) controllers.current.delete(side);
      });
    }
  }, [catalogStatus, catalogGen, sides, rawCatalog, wikiCatalog, loadSide, abortSide]);

  useEffect(() => {
    const sideControllers = controllers.current;
    const catalog = catalogControllers.current;
    const pending = inFlight.current;
    return () => {
      for (const controller of sideControllers.values()) controller.abort();
      for (const controller of catalog) controller.abort();
      sideControllers.clear();
      pending.clear();
    };
  }, []);

  const choose = (side: SideKey, value: string) => {
    if (!value) {
      abortSide(side);
      dispatch({ type: 'side/clear', side });
      return;
    }
    const [kind, id] = value.split(':') as [MetricOrigin['kind'], string];
    const title =
      kind === 'raw'
        ? rawCatalog.find((raw) => raw.id === id)?.title
        : wikiCatalog.find((wiki) => wiki.id === id)?.title;
    dispatch({ type: 'side/select', side, origin: { kind, id, title: title ?? id } });
  };

  const captureSelection = (side: SideKey) => {
    const selection = window.getSelection();
    const node = bodyRefs.current[side];
    if (
      !selection ||
      selection.isCollapsed ||
      !node ||
      !selection.anchorNode ||
      !selection.focusNode ||
      !node.contains(selection.anchorNode) ||
      !node.contains(selection.focusNode)
    )
      return;
    // Same algorithm as the Wiki detail page: DOM text before the range is the exact UTF-16 offset in the body.
    const range = selection.getRangeAt(0);
    const before = document.createRange();
    before.selectNodeContents(node);
    before.setEnd(range.startContainer, range.startOffset);
    const start = before.toString().length;
    const text = range.toString();
    if (text) dispatch({ type: 'side/selection', side, range: { start, end: start + text.length, text } });
  };

  const comparison = useMemo(() => {
    const a = sides.A.current,
      b = sides.B.current;
    if (!a || !b || sides.A.status !== 'ready' || sides.B.status !== 'ready') return null;
    if (sameSource(sides.A.selection, sides.B.selection)) return null;
    return compareMetricSides(a, b);
  }, [sides]);
  const catalogReady = catalogStatus === 'ready';
  const suspendedKeys = new Set(
    SIDE_KEYS.flatMap((side) => {
      const { selection, status } = sides[side];
      return status === 'rechecking' && selection ? [`${selection.kind}:${selection.id}`] : [];
    }),
  );
  const visibleWikis = wikiCatalog.filter(({ id }) => !suspendedKeys.has(`wiki:${id}`));
  const visibleRaws = rawCatalog.filter(({ id }) => !suspendedKeys.has(`raw:${id}`));
  const visibleCount = visibleRaws.length + visibleWikis.length;
  const selectFor = (side: SideKey) => {
    const { selection, status } = sides[side];
    const rechecking = status === 'rechecking';
    const key = selection ? `${selection.kind}:${selection.id}` : '';
    return (
      <select
        aria-label={`口径 ${side} 来源`}
        value={suspendedKeys.has(key) ? '' : key}
        disabled={rechecking}
        onChange={(event) => choose(side, event.target.value)}
      >
        <option value="">{rechecking ? RECHECKING_MESSAGE : '请选择'}</option>
        <optgroup label="指标页">
          {visibleWikis
            .filter((wiki) => wiki.type === 'metric')
            .map((wiki) => (
              <option key={wiki.id} value={`wiki:${wiki.id}`}>
                {wiki.title}
              </option>
            ))}
        </optgroup>
        <optgroup label="其他可见 Wiki">
          {visibleWikis
            .filter((wiki) => wiki.type !== 'metric')
            .map((wiki) => (
              <option key={wiki.id} value={`wiki:${wiki.id}`}>
                {wiki.title}
              </option>
            ))}
        </optgroup>
        <optgroup label="Raw">
          {visibleRaws.map((raw) => (
            <option key={raw.id} value={`raw:${raw.id}`}>
              {raw.title}
            </option>
          ))}
        </optgroup>
      </select>
    );
  };
  const sameBoth = sameSource(sides.A.selection, sides.B.selection) && !!sides.A.current && !!sides.B.current;

  return (
    <section className="wiki-metric-compare" aria-label="口径对比" data-metric-catalog-status={catalogStatus}>
      <p className="metric-notice" data-metric-notice>
        {METRIC_COMPARE_NOTICE}
      </p>
      <div className="metric-compare-toolbar">
        {SIDE_KEYS.map((side, index) => (
          <span key={side} className="metric-toolbar-sequence">
            {index === 1 && (
              <button
                type="button"
                className="secondary-button"
                onClick={() => dispatch({ type: 'swap' })}
                disabled={
                  (!sides.A.selection && !sides.B.selection) ||
                  SIDE_KEYS.some((key) => sides[key].status === 'loading' || sides[key].status === 'rechecking')
                }
              >
                互换左右
              </button>
            )}
            <label className="metric-source-select">
              口径 {side}
              {catalogReady ? selectFor(side) : <output>—</output>}
            </label>
          </span>
        ))}
      </div>
      {onContinueStockoutCase && (
        <div className="metric-learning-bridge">
          <span>学完指标口径后，可结合实际缺货案例复盘。</span>
          <button type="button" className="secondary-button" disabled={stockoutBusy} onClick={onContinueStockoutCase}>
            沿学习路径继续 → 阅读缺货案例
          </button>
        </div>
      )}
      {catalogStatus === 'loading' && <p role="status">正在读取可见目录…</p>}
      {catalogStatus === 'rechecking' && (
        <p role="status" data-metric-rechecking>
          {RECHECKING_MESSAGE}
        </p>
      )}
      {catalogStatus === 'failed' && (
        <p role="alert" className="metric-warning">
          无法读取可见目录，请重试。
          <button type="button" className="text-button" onClick={() => dispatch({ type: 'catalog/retry' })}>
            重试
          </button>
        </p>
      )}
      {catalogReady && visibleCount < 2 && (
        <p role="status" className="metric-guidance" data-metric-guidance="catalog">
          可见资料不足 2 条，请先导入可见 Raw 或创建 Wiki，再进行口径对比。
        </p>
      )}
      {sides.A.current && !sides.B.selection && (
        <p role="status" className="metric-guidance">
          已选择口径 A，请选择口径 B 开始对比。
        </p>
      )}
      {sides.B.current && !sides.A.selection && (
        <p role="status" className="metric-guidance">
          已选择口径 B，请选择口径 A 开始对比。
        </p>
      )}
      {sameBoth && (
        <p role="alert" className="metric-warning" data-metric-warning="same-source">
          {SAME_SOURCE_NOTICE}
        </p>
      )}
      {comparison?.denominatorDiffers && (
        <p role="alert" className="metric-warning metric-warning-denominator" data-metric-warning="denominator">
          {DENOMINATOR_DIFFERS_WARNING}
        </p>
      )}
      {comparison?.ratioHintDiffers && (
        <p role="alert" className="metric-warning metric-warning-ratio" data-metric-warning="ratio-hint">
          {RATIO_HINT_DIFFERS_WARNING}
        </p>
      )}
      {comparison && (
        <table className="metric-compare-table" data-metric-table>
          <thead>
            <tr>
              <th scope="col">对比维度</th>
              <th scope="col">口径 A · {sides.A.current!.source.title}</th>
              <th scope="col">口径 B · {sides.B.current!.source.title}</th>
            </tr>
          </thead>
          <tbody>
            {comparison.dimensions.map((dimension) => (
              <tr
                key={dimension.key}
                data-metric-row={dimension.key}
                data-metric-state={dimension.state}
                className={
                  dimension.key === 'denominator' && comparison.denominatorDiffers
                    ? 'metric-row-denominator'
                    : undefined
                }
              >
                <th scope="row">
                  {dimension.label}
                  {dimension.state === 'same_literal' && <span className="metric-same">字面一致</span>}
                </th>
                {SIDE_KEYS.map((side) => (
                  <td
                    key={side}
                    data-metric-cell={`${side}:${dimension.key}`}
                    data-side={side}
                    className={dimension.state === 'different' ? 'metric-cell-different' : undefined}
                  >
                    {dimension.key === 'evidence'
                      ? EvidenceList(sides[side], side, dispatch)
                      : FieldValue(sides[side], side, dimension.key, dispatch)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="metric-sides">
        {SIDE_KEYS.map((side) => (
          <SidePane
            key={side}
            side={side}
            state={sides[side]}
            showEvidence={!comparison}
            bodyRef={(node) => {
              bodyRefs.current[side] = node;
            }}
            onCapture={() => captureSelection(side)}
            dispatch={dispatch}
          />
        ))}
      </div>
    </section>
  );
}

function FieldValue(side: SideState, key: SideKey, field: MetricFieldKey, dispatch: (action: Action) => void) {
  const value = side.current!.fields[field];
  const source = side.selection!;
  if (!value) return <span className="metric-missing">{METRIC_MISSING_LABEL}</span>;
  return (
    <div className="metric-value">
      <span className="metric-value-text">{value.value}</span>
      {value.origin === 'manual' && <span className="metric-origin-badge">手工框选</span>}
      <button
        type="button"
        className="text-button"
        aria-label={`口径 ${key} ${METRIC_FIELD_LABELS[field]}回源`}
        onClick={(event) =>
          inspectSource(
            { kind: source.kind, id: source.id, quote: value.quote, start: value.start },
            event.currentTarget,
          )
        }
      >
        回源
      </button>
      {value.origin === 'manual' && (
        <button
          type="button"
          className="text-button"
          onClick={() =>
            dispatch({
              type: 'manual/clear',
              side: key,
              target: field,
              range: { start: value.start, end: value.end, text: value.quote },
            })
          }
        >
          清除
        </button>
      )}
    </div>
  );
}

function EvidenceList(side: SideState, key: SideKey, dispatch: (action: Action) => void) {
  const current = side.current!;
  const source = side.selection!;
  return (
    <ul className="metric-evidence-list">
      {current.evidences.length === 0 && <li className="metric-missing">{METRIC_MISSING_LABEL}</li>}
      {current.evidences.map((item) => {
        const manual = !side.auto?.evidences.some((auto) => auto.start === item.start && auto.end === item.end);
        return (
          <li key={item.id} data-metric-evidence={`${key}:${item.start}:${item.end}`}>
            <q>{item.quote}</q>
            <span className="metric-evidence-origin">
              {item.rawOrigin
                ? `出处：Raw · ${item.rawOrigin.title}`
                : source.kind === 'wiki'
                  ? '出处：Wiki（仅回源 Wiki）'
                  : '出处：Raw'}
            </span>
            {item.rawOrigin && (
              <button
                type="button"
                className="text-button"
                aria-label={`口径 ${key} 逐字依据回源 Raw`}
                onClick={(event) =>
                  inspectSource(
                    { kind: 'raw', id: item.rawOrigin!.id, quote: item.quote, start: item.rawOrigin!.start },
                    event.currentTarget,
                  )
                }
              >
                回源 Raw
              </button>
            )}
            <button
              type="button"
              className="text-button"
              aria-label={`口径 ${key} 逐字依据回源${item.rawOrigin ? ' Wiki' : ''}`}
              onClick={(event) =>
                inspectSource(
                  { kind: item.origin.kind, id: item.origin.id, quote: item.quote, start: item.start },
                  event.currentTarget,
                )
              }
            >
              回源{item.rawOrigin ? ' Wiki' : ''}
            </button>
            {item.rawCandidates?.map((candidate) => (
              <button
                type="button"
                className="text-button"
                key={candidate.id}
                data-metric-raw-candidate={candidate.id}
                onClick={(event) => inspectSource({ kind: 'raw', id: candidate.id }, event.currentTarget)}
              >
                核对：{candidate.title}
              </button>
            ))}
            {manual && (
              <button
                type="button"
                className="text-button"
                onClick={() =>
                  dispatch({
                    type: 'manual/clear',
                    side: key,
                    target: 'evidence',
                    range: { start: item.start, end: item.end, text: item.quote },
                  })
                }
              >
                清除
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function SidePane({
  side,
  state,
  showEvidence,
  bodyRef,
  onCapture,
  dispatch,
}: {
  side: SideKey;
  state: SideState;
  /** With a single side there is no comparison table, so the verbatim evidence list lives in the pane. */
  showEvidence: boolean;
  bodyRef: (node: HTMLPreElement | null) => void;
  onCapture: () => void;
  dispatch: (action: Action) => void;
}) {
  const sentences = useMemo(
    () =>
      splitMetricSentences(state.body).filter((piece) => !/^#{1,6}\s/u.test(piece.text) && !/^---$/u.test(piece.text)),
    [state.body],
  );
  const current = state.current;
  const visibleSource = state.status === 'rechecking' ? null : state.selection;
  return (
    <article
      className="metric-side"
      data-metric-side={side}
      data-metric-status={state.status}
      aria-label={`口径 ${side}`}
    >
      <header className="metric-side-header">
        <h3>
          口径 {side}
          {visibleSource && <span className="metric-side-title"> · {visibleSource.title}</span>}
        </h3>
        {visibleSource && (
          <button
            type="button"
            className="text-button"
            aria-label={`口径 ${side} 查看来源全文`}
            onClick={(event) => inspectSource({ kind: visibleSource.kind, id: visibleSource.id }, event.currentTarget)}
          >
            查看来源全文
          </button>
        )}
      </header>
      {state.status === 'empty' && <p className="metric-side-empty">未选择口径 {side}</p>}
      {state.status === 'loading' && <p role="status">正在读取来源…</p>}
      {state.status === 'rechecking' && (
        <p role="status" data-metric-rechecking-side={side}>
          {RECHECKING_MESSAGE}
        </p>
      )}
      {(state.status === 'revoked' || state.status === 'failed') && (
        <p role="alert" data-metric-revoked={side}>
          {state.message}
        </p>
      )}
      {state.status === 'ready' && current && (
        <>
          {current.ratioHint && <p className="metric-hint">{current.ratioHint}</p>}
          {current.conflictNote && <p className="metric-hint">{current.conflictNote}</p>}
          {metricSideIsBlank(current) && (
            <p role="status" className="metric-guidance" data-metric-guidance="blank">
              {EMPTY_METRIC_HINT}
            </p>
          )}
          <dl className="metric-side-fields" aria-label={`口径 ${side} 维度`}>
            {METRIC_FIELD_KEYS.map((field) => (
              <div key={field} className="metric-side-field" data-metric-side-field={`${side}:${field}`}>
                <dt>{METRIC_FIELD_LABELS[field]}</dt>
                <dd>{FieldValue(state, side, field, dispatch)}</dd>
              </div>
            ))}
          </dl>
          {showEvidence && (
            <section className="metric-side-evidence" aria-label={`口径 ${side} ${METRIC_EVIDENCE_LABEL}`}>
              <h4>{METRIC_EVIDENCE_LABEL}</h4>
              {EvidenceList(state, side, dispatch)}
            </section>
          )}
          <div className="metric-selection-bar" data-metric-selection={side} aria-live="polite">
            {state.selectionRange ? (
              <>
                <span className="metric-selection-text">
                  当前选段：
                  {state.selectionRange.text.length > 80
                    ? state.selectionRange.text.slice(0, 80) + '…'
                    : state.selectionRange.text}
                </span>
                {METRIC_FIELD_KEYS.map((field) => (
                  <button
                    type="button"
                    className="secondary-button"
                    key={field}
                    onClick={() => dispatch({ type: 'manual', side, target: field, range: state.selectionRange! })}
                  >
                    归位为{METRIC_FIELD_LABELS[field]}
                  </button>
                ))}
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => dispatch({ type: 'manual', side, target: 'evidence', range: state.selectionRange! })}
                >
                  加入{METRIC_EVIDENCE_LABEL}
                </button>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => dispatch({ type: 'side/selection', side, range: null })}
                >
                  取消选段
                </button>
              </>
            ) : (
              <span className="metric-selection-text">在下方原文中划选，或按句点选后归位到对应维度</span>
            )}
            {state.message && (
              <span role="alert" className="metric-selection-error">
                {state.message}
              </span>
            )}
          </div>
          <div className="metric-source-tools">
            <button
              type="button"
              className="text-button"
              onClick={() => dispatch({ type: 'side/expand', side, expanded: !state.expanded })}
            >
              {state.expanded ? '收起原文' : '展开原文'}
            </button>
            <button
              type="button"
              className="text-button"
              disabled={current === state.auto}
              onClick={() => dispatch({ type: 'side/reset', side })}
            >
              重置为自动提取
            </button>
          </div>
          {state.expanded && (
            <>
              <pre ref={bodyRef} className="metric-source-body" onMouseUp={onCapture} tabIndex={0}>
                {state.body}
              </pre>
              <details className="metric-sentence-picker">
                <summary>按句点选（触屏 / 键盘）</summary>
                <ul>
                  {sentences.map((piece) => (
                    <li key={`${piece.start}:${piece.end}`}>
                      <button type="button" onClick={() => dispatch({ type: 'side/selection', side, range: piece })}>
                        {piece.text}
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            </>
          )}
        </>
      )}
    </article>
  );
}
