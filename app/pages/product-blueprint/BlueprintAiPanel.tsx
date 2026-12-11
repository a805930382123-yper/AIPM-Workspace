import { Fragment } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { isMotionDisabled, useToast } from '../../motion';
import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, dateText } from '../../api/client';
import {
  adoptBlueprintAiItem,
  generateBlueprintAiRun,
  getBlueprintAiRun,
  listBlueprintAiRuns,
} from '../../api/product-blueprints';
import {
  blueprintAiCapabilities,
  type BlueprintAiCapability,
  type BlueprintAiReceipt,
  type BlueprintAiRequest,
  type BlueprintAiRun,
} from '../../../services/product-blueprints/ai-types';
import type { BlueprintDetail } from '../../../services/product-blueprints/types';
import { validWeekKey } from '../../../services/weekly-plans/week';
import { Multi, Select } from './Fields';
import { AiDraftResult } from './AiDraftResult';

const capabilityLabels: Record<BlueprintAiCapability, string> = {
  extract_roles_pains: '从 Raw 提炼角色和痛点',
  challenge_value: '质疑指定价值',
  derive_features: '从已验证价值反推功能',
  draft_blueprint: '起草构想',
  draft_weekly_tasks: '起草多周任务',
};
const runLabels: Record<BlueprintAiRun['status'], string> = {
  running: '生成中',
  completed: '已生成',
  failed: '生成失败',
  interrupted: '已中断',
  unavailable: '来源不可用',
};
const limit = 8;

export function BlueprintAiPanel({
  detail,
  dirty,
  onBusyChange,
  onDetailChange,
  onRefreshDetail,
  onOpenRaw,
  onOpenTarget,
}: {
  detail: BlueprintDetail;
  dirty: boolean;
  onBusyChange: (busy: boolean) => void;
  onDetailChange: (detail: BlueprintDetail) => void;
  onRefreshDetail: () => Promise<void>;
  onOpenRaw: (id: string) => void;
  onOpenTarget: (receipt: BlueprintAiReceipt) => void;
}) {
  const { blueprint } = detail;
  const id = blueprint.id;
  const heading = useId();
  const [capability, setCapability] = useState<BlueprintAiCapability | ''>('');
  const [rawIds, setRawIds] = useState<string[]>([]);
  const [valueIds, setValueIds] = useState<string[]>([]);
  const [featureIds, setFeatureIds] = useState<string[]>([]);
  const [milestoneIds, setMilestoneIds] = useState<string[]>([]);
  const [weeks, setWeeks] = useState(['', '']);
  const [runs, setRuns] = useState<BlueprintAiRun[]>([]);
  const [selected, setSelected] = useState<BlueprintAiRun | null>(null);
  const [pending, setPending] = useState<'history' | 'generate' | 'adopt' | 'refresh' | null>('history');
  const [error, setError] = useState('');
  const toast = useToast();
  const [ignored, setIgnored] = useState<string[]>([]);
  const animate = !isMotionDisabled() && selected?.status === 'completed' && selected.items.length <= 50;
  const Row = animate ? m.div : 'div';
  const Presence = animate ? AnimatePresence : Fragment;
  const active = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void listBlueprintAiRuns(id, controller.signal)
      .then(({ items }) => {
        if (controller.signal.aborted) return;
        setRuns(items);
        setSelected(items[0] ?? null);
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '无法读取历史。');
      })
      .finally(() => {
        if (!controller.signal.aborted) setPending(null);
      });
    return () => controller.abort();
  }, [id]);

  const extract = capability === 'extract_roles_pains';
  const concept = capability === 'draft_blueprint';
  const challenge = capability === 'challenge_value';
  const derive = capability === 'derive_features';
  const weekly = capability === 'draft_weekly_tasks';
  const rawOptions: [string, string][] = detail.sources.raw
    .filter((source) => source.available)
    .map((source) => [source.id, source.title || source.id]);
  const valueOptions: [string, string][] = blueprint.values
    .filter((value) => !derive || value.confidence === 'verified')
    .map((value) => [value.id, value.advantage || value.id]);
  const featureOptions: [string, string][] = blueprint.features.map((feature) => [
    feature.id,
    feature.title || feature.id,
  ]);
  const milestoneOptions: [string, string][] = blueprint.milestones.map((milestone) => [
    milestone.id,
    milestone.title || milestone.id,
  ]);
  const picked = (options: [string, string][], ids: string[]) => options.filter(([id]) => ids.includes(id));
  const raws = extract || concept ? picked(rawOptions, rawIds) : [];
  const values = challenge || derive ? picked(valueOptions, valueIds) : [];
  const features = weekly ? picked(featureOptions, featureIds) : [];
  const milestones = weekly ? picked(milestoneOptions, milestoneIds) : [];
  const validWeeks = weeks.length >= 2 && weeks.every(validWeekKey) && new Set(weeks).size === weeks.length;
  let rule = '';
  if ([raws, values, features, milestones].some((items) => items.length > limit)) rule = '每组最多选择 8 项。';
  else if (extract && !raws.length)
    rule = rawOptions.length ? '请至少选择一条已关联且可用的 Raw。' : '请先在背景区关联可用 Raw 并保存。';
  else if (challenge && values.length !== 1) rule = '请选择一条价值。';
  else if (derive && !values.length)
    rule = valueOptions.length ? '请至少选择一条已验证价值。' : '请先在价值区人工确认一条价值。';
  else if (weekly && !validWeeks) rule = '请填写至少两个不同的 ISO 周，例如 2026-W49 和 2026-W50。';

  const operate = async (operation: Exclude<typeof pending, null>, action: () => Promise<void>) => {
    if (active.current || pending) return;
    active.current = true;
    setPending(operation);
    setError('');
    const lockWorkspace = operation !== 'history';
    if (lockWorkspace) onBusyChange(true);
    try {
      await action();
    } catch (e) {
      if (operation === 'adopt' && e instanceof ApiError && e.code === 'BLUEPRINT_AI_SOURCE_UNAVAILABLE')
        setSelected(null);
      setError(e instanceof Error ? e.message : '操作失败。');
    } finally {
      if (lockWorkspace) onBusyChange(false);
      active.current = false;
      setPending(null);
    }
  };
  const remember = (run: BlueprintAiRun) => {
    setRuns((current) =>
      current.some((item) => item.id === run.id)
        ? current.map((item) => (item.id === run.id ? run : item))
        : [run, ...current],
    );
    setSelected(run);
  };
  const generate = () => {
    if (!capability || rule || dirty) return;
    const ids = (options: [string, string][]) => options.map(([id]) => id);
    const request: BlueprintAiRequest = {
      baseRevision: blueprint.revision,
      capability,
      ...(raws.length ? { rawIds: ids(raws) } : {}),
      ...(values.length ? { valueIds: ids(values) } : {}),
      ...(features.length ? { featureIds: ids(features) } : {}),
      ...(milestones.length ? { milestoneIds: ids(milestones) } : {}),
      ...(weekly ? { weeks } : {}),
    };
    void operate('generate', async () => {
      remember(await generateBlueprintAiRun(id, request));
    });
  };
  const adopt = (run: BlueprintAiRun, itemId: string) => {
    if (dirty || run.receipts?.some((receipt) => receipt.itemId === itemId)) return;
    void operate('adopt', async () => {
      const result = await adoptBlueprintAiItem(id, run.id, itemId, blueprint.revision);
      remember(result.run);
      onDetailChange(result.detail);
      toast({ message: '已采纳到' + (result.receipt.week ? '周计划' : '产品构想'), tone: 'success' });
    });
  };
  const refresh = () =>
    void operate('refresh', async () => {
      const selectedId = selected?.id;
      setSelected(null);
      if (!dirty) await onRefreshDetail();
      const { items } = await listBlueprintAiRuns(id);
      setRuns(items);
      setSelected(items.find((run) => run.id === selectedId) ?? items[0] ?? null);
    });
  const sendGroups: [string, [string, string][]][] = [
    ['Raw ID、标题和正文（正文合计上限 128 KiB）', raws],
    ['价值 ID、优势、确认级别和验证方式', values],
    ['功能 ID、名称、描述、优先级和阶段', features],
    ['里程碑 ID、名称、目标周和交付物', milestones],
  ];

  return (
    <section className="pb-panel pb-ai" aria-labelledby={heading}>
      <h2 id={heading}>AI 草稿</h2>
      {dirty && <p role="status">有未保存的修改。请先保存各分区，再生成或采纳草稿。</p>}
      <fieldset className="pb-form" disabled={!!pending}>
        <Select
          label="选择能力"
          value={capability}
          options={[
            ['', '请选择'],
            ...blueprintAiCapabilities.map((value): [string, string] => [value, capabilityLabels[value]]),
          ]}
          onChange={(value) => {
            setCapability(value as BlueprintAiCapability | '');
            setRawIds([]);
            setValueIds([]);
            setFeatureIds([]);
            setMilestoneIds([]);
            setWeeks(['', '']);
          }}
        />
        {(extract || concept) && (
          <Multi
            label={concept ? '所选 Raw（可选）' : '所选 Raw'}
            options={rawOptions}
            values={rawIds}
            onChange={setRawIds}
          />
        )}
        {challenge && (
          <Select
            label="目标价值"
            value={values[0]?.[0] ?? ''}
            options={[['', '请选择一条价值'], ...valueOptions]}
            onChange={(value) => setValueIds(value ? [value] : [])}
          />
        )}
        {derive && <Multi label="已验证价值" options={valueOptions} values={valueIds} onChange={setValueIds} />}
        {weekly && (
          <>
            <Multi label="所选功能（可选）" options={featureOptions} values={featureIds} onChange={setFeatureIds} />
            <Multi
              label="所选里程碑（可选）"
              options={milestoneOptions}
              values={milestoneIds}
              onChange={setMilestoneIds}
            />
            <fieldset className="pb-multi pb-ai-weeks">
              <legend>目标周</legend>
              {weeks.map((week, index) => (
                <div className="pb-ai-week" key={index}>
                  <label className="pb-field">
                    第 {index + 1} 个目标周
                    <input
                      type="week"
                      value={week}
                      onChange={(e) => setWeeks(weeks.map((previous, i) => (i === index ? e.target.value : previous)))}
                    />
                  </label>
                  <WeekPresets
                    onSelect={(value) => setWeeks(weeks.map((previous, i) => (i === index ? value : previous)))}
                  />
                  {index >= 2 && (
                    <button type="button" onClick={() => setWeeks(weeks.filter((_, i) => i !== index))}>
                      移除此周
                    </button>
                  )}
                </div>
              ))}
              {weeks.length < limit && (
                <button type="button" onClick={() => setWeeks([...weeks, ''])}>
                  添加目标周
                </button>
              )}
            </fieldset>
          </>
        )}
        {capability && (
          <div className="pb-ai-send">
            <strong>本轮将发送给设置中配置的模型</strong>
            <ul>
              <li>
                本轮能力、构想 ID 和名称
                {(concept || weekly) && '、一句话定义'}
                {concept && '、业务背景、业务目标、限制与约束、北极星、目标用户范围和不做范围'}
              </li>
              {sendGroups.map(([fields, items]) =>
                items.length ? (
                  <li key={fields}>
                    {items.map(([, title]) => title).join('、')} · {fields}
                  </li>
                ) : null,
              )}
              {weekly && weeks.some(Boolean) && <li>目标 ISO 周 · {weeks.filter(Boolean).join('、')}</li>}
            </ul>
            <p>点击后提交一次生成请求，结果保存为独立草稿。检查结果与来源，再逐条采纳。</p>
          </div>
        )}
        {rule && <p>{rule}</p>}
        <button type="button" className="primary-button" disabled={!capability || !!rule || dirty} onClick={generate}>
          发送并生成草稿
        </button>
      </fieldset>
      {pending && (
        <p role="status">
          {pending === 'generate' ? '正在生成草稿…' : pending === 'adopt' ? '正在采纳草稿…' : '正在读取…'}
        </p>
      )}
      {error && (
        <div className="global-error" role="alert">
          {error}
        </div>
      )}

      <div className="pb-ai-history">
        <div className="pb-card-head">
          <h3>生成历史</h3>
          <button type="button" disabled={!!pending} onClick={refresh}>
            刷新记录
          </button>
        </div>
        {runs.length ? (
          <fieldset className="pb-form" disabled={!!pending}>
            <Select
              label="查看轮次"
              value={selected?.id ?? ''}
              options={[
                ...(!selected ? [['', '请选择轮次'] as [string, string]] : []),
                ...runs.map((run): [string, string] => [
                  run.id,
                  dateText(run.startedAt) + ' · ' + capabilityLabels[run.capability] + ' · ' + runLabels[run.status],
                ]),
              ]}
              onChange={(runId) =>
                void operate('history', async () => {
                  setSelected(null);
                  remember(await getBlueprintAiRun(id, runId));
                })
              }
            />
          </fieldset>
        ) : (
          !pending && !error && <p>还没有生成记录。</p>
        )}
        {selected && (
          <>
            <p>
              {runLabels[selected.status]} · 构想修订 {selected.baseRevision} · {selected.provider.name} /{' '}
              {selected.provider.model}
            </p>
            {selected.status === 'completed' ? (
              <Presence>
                {selected.items
                  .filter((item) => !ignored.includes(selected.id + '/' + item.id))
                  .map((item) => (
                    <Row
                      key={item.id}
                      {...(animate
                        ? {
                            layout: true,
                            exit: { height: 0, opacity: 0, filter: 'blur(3px)' },
                            transition: { duration: 0.18 },
                          }
                        : {})}
                    >
                      <AiDraftResult
                        onIgnore={() => {
                          setIgnored((ids) => [...ids, selected.id + '/' + item.id]);
                          toast({ message: '本次已忽略此条草稿' });
                        }}
                        item={item}
                        input={selected.input}
                        receipt={selected.receipts?.find((receipt) => receipt.itemId === item.id)}
                        disabled={!!pending}
                        dirty={dirty}
                        onAdopt={() => adopt(selected, item.id)}
                        onOpenRaw={onOpenRaw}
                        onOpenTarget={onOpenTarget}
                      />
                    </Row>
                  ))}
              </Presence>
            ) : 'error' in selected ? (
              <div className="global-error" role="alert">
                {selected.error.message}
              </div>
            ) : (
              <p>可刷新记录查看生成进度。</p>
            )}
          </>
        )}
      </div>
    </section>
  );
}
import { WeekPresets } from './WeekPresets';
