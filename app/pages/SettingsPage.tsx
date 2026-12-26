import { useEffect, useRef, useState } from 'react';
import type { LlmConfigSummary } from '../api';
import { ApiError, api, clearLlmConfig, llmConfig, saveLlmConfig, testLlmConfig } from '../api';
import { getWikiAutoPolicy, updateWikiAutoPolicy, type AutoWikiMode, type WikiAutoPolicyView } from '../api/wiki';
import type { ChatTier } from '../../services/llm/provider-router';
import { useLlmAvailability } from '../hooks/llmAvailability';
import { MemorySettings } from './workspaces/MemoryPanel';

const autoWikiModeOrder: AutoWikiMode[] = ['auto_wiki', 'note_only', 'local_only'];
const autoWikiModeLabels: Record<AutoWikiMode, string> = {
  auto_wiki: '全自动维护 Wiki',
  note_only: '仅索引与自动笔记',
  local_only: '仅本地归档',
};
const isPolicyView = (value: unknown): value is WikiAutoPolicyView =>
  Boolean(
    value &&
    typeof value === 'object' &&
    'policy' in value &&
    'writeToken' in value &&
    typeof (value as WikiAutoPolicyView).writeToken === 'string' &&
    (value as WikiAutoPolicyView).policy &&
    typeof (value as WikiAutoPolicyView).policy.mode === 'string' &&
    (value as WikiAutoPolicyView).modes &&
    typeof (value as WikiAutoPolicyView).modes === 'object',
  );

export function SettingsPage({
  onOpenExampleTask = () => undefined,
  onImported = () => undefined,
}: {
  onOpenExampleTask?: (task: string) => void;
  onImported?: () => void;
}) {
  const [config, setConfig] = useState<LlmConfigSummary | null>(null);
  const [error, setError] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [configBusy, setConfigBusy] = useState(false);
  const [configLoading, setConfigLoading] = useState(true);
  const [configMessage, setConfigMessage] = useState('');
  const [configError, setConfigError] = useState('');
  const [testMessage, setTestMessage] = useState('');
  const { status: availability, refresh: refreshAvailability } = useLlmAvailability();
  const [testSelection, setTestSelection] = useState('primary-heavy');
  const targets = (['primary', 'backup'] as const).flatMap((endpoint) => {
    const route = availability?.[endpoint];
    if (route?.configuration !== 'configured') return [];
    const tiers: ChatTier[] = route.lightModel === route.heavyModel ? ['heavy'] : ['heavy', 'light'];
    return tiers.map((tier) => ({
      endpoint,
      tier,
      key: `${endpoint}-${tier}`,
      label: `${route.label} · ${tier === 'heavy' ? route.heavyModel : route.lightModel}`,
    }));
  });
  const testTarget = targets.find((item) => item.key === testSelection) ?? targets[0];
  const sequence = useRef(0);
  const [demo, setDemo] = useState<{
    version: number;
    imported: boolean;
    items: Array<{ key: string; type: string; id: string; title: string; status: string }>;
    exampleTask: { title: string; task: string };
  } | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoMessage, setDemoMessage] = useState('');
  const [demoError, setDemoError] = useState('');
  const [policyView, setPolicyView] = useState<WikiAutoPolicyView | null>(null);
  const [selectedMode, setSelectedMode] = useState<AutoWikiMode>('note_only');
  const [policyAcknowledged, setPolicyAcknowledged] = useState(false);
  const [policyLoading, setPolicyLoading] = useState(true);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [policyMessage, setPolicyMessage] = useState('');
  const [policyError, setPolicyError] = useState('');
  const policySequence = useRef(0);
  const policyWriteSequence = useRef(0);
  const policyController = useRef<AbortController | null>(null);
  const loadPolicy = async (clearNotice = false) => {
    policyController.current?.abort();
    const controller = new AbortController();
    policyController.current = controller;
    const id = ++policySequence.current;
    setPolicyLoading(true);
    if (clearNotice) {
      setPolicyError('');
      setPolicyMessage('');
    }
    try {
      const value = await getWikiAutoPolicy(controller.signal);
      if (controller.signal.aborted || id !== policySequence.current) return;
      if (isPolicyView(value)) {
        setPolicyView(value);
        setSelectedMode(value.policy.mode);
        setPolicyAcknowledged(false);
      } else {
        setPolicyView(null);
      }
    } catch (problem) {
      if (controller.signal.aborted || id !== policySequence.current) return;
      if (!(problem instanceof ApiError && problem.status === 404)) {
        setPolicyError(problem instanceof Error ? problem.message : '无法读取 Wiki 自动维护策略。');
      }
      setPolicyView(null);
    } finally {
      if (!controller.signal.aborted && id === policySequence.current) setPolicyLoading(false);
    }
  };
  useEffect(() => {
    let active = true;
    const configRequest = ++sequence.current;
    api<LlmConfigSummary>('/api/llm/config')
      .then((value) => {
        if (active && configRequest === sequence.current) {
          setConfig(value);
          setBaseUrl(value.baseUrl);
          setModel(value.model ?? '');
        }
      })
      .catch((problem) => {
        if (active && configRequest === sequence.current)
          setError(problem instanceof Error ? problem.message : '无法读取 LLM 配置。');
      })
      .finally(() => {
        if (active && configRequest === sequence.current) setConfigLoading(false);
      });
    api<NonNullable<typeof demo>>('/api/demo')
      .then((value) => {
        if (active) setDemo(value);
      })
      .catch((problem) => {
        if (active) setDemoError(problem instanceof Error ? problem.message : '无法读取演示数据状态。');
      });
    void loadPolicy(true);
    return () => {
      active = false;
      sequence.current++;
      policySequence.current++;
      policyWriteSequence.current++;
      policyController.current?.abort();
    };
  }, []);
  const reload = async () => {
    setError('');
    setConfigError('');
    setConfigLoading(true);
    const id = ++sequence.current;
    setConfigMessage('');
    setTestMessage('');
    void loadPolicy(true);
    try {
      const value = await llmConfig();
      if (id === sequence.current) {
        setConfig(value);
        setBaseUrl(value.baseUrl);
        setModel(value.model ?? '');
      }
    } catch (problem) {
      if (id === sequence.current) setError(problem instanceof Error ? problem.message : '无法读取 LLM 配置。');
    } finally {
      if (id === sequence.current) setConfigLoading(false);
    }
  };
  const policyChanged = Boolean(policyView && selectedMode !== policyView.policy.mode);
  const needsFirstEnableAck = Boolean(policyView?.firstEnableRequired && selectedMode === 'auto_wiki');
  const savePolicy = async () => {
    if (!policyView || policyBusy || !policyChanged) return;
    if (needsFirstEnableAck && !policyAcknowledged) {
      setPolicyError('请先勾选确认首次启用说明，再开启全自动维护 Wiki。');
      return;
    }
    const id = ++policyWriteSequence.current;
    setPolicyBusy(true);
    setPolicyError('');
    setPolicyMessage('');
    try {
      const updated = await updateWikiAutoPolicy(
        {
          mode: selectedMode,
          revision: policyView.policy.revision,
          ...(needsFirstEnableAck ? { acknowledge: true } : {}),
        },
        policyView.writeToken,
      );
      if (id !== policyWriteSequence.current) return;
      if (isPolicyView(updated)) {
        setPolicyView(updated);
        setSelectedMode(updated.policy.mode);
        setPolicyAcknowledged(false);
        setPolicyMessage(`已切换处理模式为「${autoWikiModeLabels[updated.policy.mode]}」。`);
      }
    } catch (problem) {
      if (id !== policyWriteSequence.current) return;
      if (
        problem instanceof ApiError &&
        (problem.code === 'REVISION_CONFLICT' ||
          problem.code === 'WIKI_AUTO_TOKEN_INVALID' ||
          problem.status === 409 ||
          problem.status === 403)
      ) {
        setPolicyError(
          problem.code === 'WIKI_AUTO_TOKEN_INVALID' || problem.status === 403
            ? '安全令牌已过期，已自动刷新最新策略与令牌，请核对后重试。'
            : `${problem.message || '策略已被更新。'} 已自动刷新最新策略与令牌，请核对后重试。`,
        );
        await loadPolicy(false);
      } else {
        setPolicyError(problem instanceof Error ? problem.message : '保存 Wiki 自动维护策略失败。');
      }
    } finally {
      if (id === policyWriteSequence.current) setPolicyBusy(false);
    }
  };
  const changed = Boolean(
    config && (baseUrl !== config.baseUrl || model !== (config.model ?? '') || apiKey.length > 0),
  );
  const saveConfig = async () => {
    if (!config) return;
    const id = ++sequence.current;
    setConfigBusy(true);
    setConfigError('');
    setConfigMessage('');
    setTestMessage('');
    try {
      const value = await saveLlmConfig(config, { baseUrl, model, ...(apiKey ? { apiKey } : {}) });
      refreshAvailability?.();
      if (id === sequence.current) {
        setConfig(value);
        setBaseUrl(value.baseUrl);
        setModel(value.model ?? '');
        setApiKey('');
        setConfigMessage('本机配置已保存；尚未测试连接。');
      }
    } catch (problem) {
      if (id === sequence.current) setConfigError(problem instanceof Error ? problem.message : '保存配置失败。');
    } finally {
      if (id === sequence.current) setConfigBusy(false);
    }
  };
  const testConfig = async () => {
    if (!config || changed) {
      setConfigError('有未保存的修改，请先保存再测试连接。');
      return;
    }
    const id = ++sequence.current;
    setConfigBusy(true);
    setConfigError('');
    setConfigMessage('');
    setTestMessage('');
    try {
      const result = await testLlmConfig(
        config,
        testTarget && { endpoint: testTarget.endpoint, tier: testTarget.tier },
      );
      if (id === sequence.current) setTestMessage(`${result.message}（${result.elapsedMs} ms）`);
    } catch (problem) {
      if (id === sequence.current) setConfigError(problem instanceof Error ? problem.message : '连接测试失败。');
    } finally {
      refreshAvailability?.();
      if (id === sequence.current) setConfigBusy(false);
    }
  };
  const clearConfig = async () => {
    if (!config || !window.confirm('清除本机 .env.local 中的 Provider 地址、模型和 API Key？环境变量不会被清除。'))
      return;
    const id = ++sequence.current;
    setConfigBusy(true);
    setConfigError('');
    setConfigMessage('');
    setTestMessage('');
    try {
      const value = await clearLlmConfig(config);
      refreshAvailability?.();
      if (id === sequence.current) {
        setConfig(value);
        setBaseUrl('');
        setModel('');
        setApiKey('');
        setConfigMessage('本机配置已清除。');
      }
    } catch (problem) {
      if (id === sequence.current) setConfigError(problem instanceof Error ? problem.message : '清除配置失败。');
    } finally {
      if (id === sequence.current) setConfigBusy(false);
    }
  };
  const importDemo = async () => {
    setDemoBusy(true);
    setDemoError('');
    setDemoMessage('');
    try {
      const result = await api<{
        created: Array<{ id: string }>;
        reused: Array<{ id: string }>;
        deleted: Array<{ id: string }>;
        missing: Array<{ id: string }>;
        conflicts: Array<{ id: string; reason: string }>;
        complete: boolean;
      }>('/api/demo/import', { method: 'POST', body: JSON.stringify({ confirm: true }) });
      setDemoMessage(
        `创建 ${result.created.length}，复用 ${result.reused.length}，已删除 ${result.deleted.length}，待重试/冲突 ${result.missing.length + result.conflicts.length}。${result.complete ? '演示数据已就绪。' : '部分项目未完成，请查看错误并重试。'}`,
      );
      const next = await api<NonNullable<typeof demo>>('/api/demo');
      setDemo(next);
      onImported();
    } catch (problem) {
      setDemoError(problem instanceof Error ? problem.message : '导入演示数据失败。');
    } finally {
      setDemoBusy(false);
    }
  };
  return (
    <div className="page settings-page">
      <div className="page-heading">
        <div>
          <h1>设置</h1>
          <p className="subheading">
            产品只调用你自己配置的服务端 Provider；API Key 不出现在页面、草稿、Wiki 或日志中。
          </p>
        </div>
        <button className="secondary-button" onClick={() => void reload()} disabled={configBusy || configLoading}>
          重新读取
        </button>
      </div>
      {error && (
        <div className="form-error" role="alert">
          <p>{error}</p>
        </div>
      )}
      <MemorySettings />
      <section className="panel settings-panel">
        <div className="panel-heading">
          <div>
            <h2>LLM Provider</h2>
            <p>单一 OpenAI-compatible Chat Completions 适配器（非流式）</p>
          </div>
          <span className={`config-badge ${config?.configured ? 'ok' : 'off'}`}>
            {config ? (config.configured ? '已配置' : '未配置') : configLoading ? '读取中…' : '读取失败'}
          </span>
        </div>
        <div className="settings-body">
          <div className="metadata-grid settings-grid">
            <div className="meta">
              <span>Provider</span>
              <b>{config?.provider ?? '—'}</b>
            </div>
            <div className="meta">
              <span>模型</span>
              <b>{config?.model ?? '未配置'}</b>
            </div>
            <div className="meta">
              <span>Base URL 主机</span>
              <b>{config?.baseUrlHost ?? '未配置'}</b>
            </div>
            <div className="meta">
              <span>API Key</span>
              <b className={config?.keyConfigured ? 'mono' : ''}>{config?.keyConfigured ? config.keyMask : '未配置'}</b>
            </div>
            <div className="meta">
              <span>配置来源</span>
              <b>
                {config?.source === 'env' ? '环境变量' : config?.source === 'local-file' ? '本地 .env.local' : '无'}
              </b>
            </div>
            <div className="meta">
              <span>Key 是否已配置</span>
              <b>{config?.keyConfigured ? '是（仅显示掩码）' : '否'}</b>
            </div>
          </div>
          <div className="settings-config-form">
            {config?.environmentLocked && (
              <p className="notice-warn">
                当前由启动环境变量覆盖，配置为只读。请先在启动终端移除 FMCG_LLM_* 覆盖并重启服务端，再从这里编辑。
              </p>
            )}
            <label>
              API Base URL
              <input
                aria-label="API Base URL"
                value={baseUrl}
                onChange={(event) => {
                  sequence.current++;
                  setBaseUrl(event.target.value);
                  setTestMessage('');
                  setConfigMessage('');
                }}
                placeholder="https://api.example.com/v1"
                disabled={configLoading || configBusy || config?.environmentLocked}
              />
            </label>
            <label>
              模型 ID
              <input
                aria-label="模型 ID"
                value={model}
                onChange={(event) => {
                  sequence.current++;
                  setModel(event.target.value);
                  setTestMessage('');
                  setConfigMessage('');
                }}
                disabled={configLoading || configBusy || config?.environmentLocked}
              />
            </label>
            <label>
              API Key
              <input
                aria-label="API Key"
                type="password"
                autoComplete="new-password"
                value={apiKey}
                onChange={(event) => {
                  sequence.current++;
                  setApiKey(event.target.value);
                  setTestMessage('');
                  setConfigMessage('');
                }}
                placeholder={config?.keyConfigured ? '留空以保留已保存的 Key' : '首次保存时必填'}
                disabled={configLoading || configBusy || config?.environmentLocked}
              />
            </label>
            <p className="field-help">
              已配置时，API Key 留空会保留旧值；新 Key 仅在点击保存后发送到本机服务端，保存后输入框会清空。
            </p>
            <p className="field-help">
              连接测试会向此 Provider 发送固定的非业务消息，可能产生少量 API 费用。不会发送
              Raw、Wiki、Prompt、会议内容或草稿，也不会写入业务资产。
            </p>
            {testTarget && (targets.length > 1 || testTarget.endpoint !== 'primary') && (
              <label className="field">
                <span>测试目标</span>
                <select
                  disabled={configBusy}
                  value={testTarget.key}
                  onChange={(event) => setTestSelection(event.target.value)}
                >
                  {targets.map((target) => (
                    <option key={target.key} value={target.key}>
                      {target.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="settings-config-actions">
              <button
                className="primary-button"
                onClick={() => void saveConfig()}
                disabled={!config || configLoading || configBusy || config?.environmentLocked}
              >
                {configBusy ? '处理中…' : '保存配置'}
              </button>
              <button
                className="secondary-button"
                onClick={() => void testConfig()}
                disabled={!(availability ? testTarget : config?.configured) || configLoading || configBusy || changed}
              >
                测试连接
              </button>
              <button
                className="secondary-button settings-danger"
                onClick={() => void clearConfig()}
                disabled={
                  !config ||
                  configLoading ||
                  configBusy ||
                  config?.environmentLocked ||
                  (!config.keyConfigured && config.source !== 'local-file')
                }
              >
                清除本机配置
              </button>
            </div>
            {changed && !configLoading && !configBusy && (
              <p role="status" className="field-help settings-unsaved-hint">
                有未保存的修改，请先点击「保存配置」后再测试连接。
              </p>
            )}
            {configMessage && (
              <p role="status" className="notice-ok">
                {configMessage}
              </p>
            )}
            {testMessage && (
              <p role="status" className="notice-ok">
                连接测试成功：{testMessage}
              </p>
            )}
            {configError && (
              <p role="alert" className="form-error">
                {configError}
              </p>
            )}
          </div>
          {config && !config.configured && (
            <p className="notice-warn">
              主 Provider 缺少 {config.missing.join('、')}。导入、手动 Wiki、搜索与导出仍可用。
            </p>
          )}
          <details className="settings-help">
            <summary>如何配置</summary>
            <p>
              在启动服务端的终端设置环境变量（或在受忽略的 <code>{config?.configFile ?? '.env.local'}</code>{' '}
              中写入同名键），然后重启服务端：
            </p>
            <pre>{`$env:${config?.envNames.baseUrl ?? 'FMCG_LLM_BASE_URL'} = 'https://<你的 Provider>/v1'
$env:${config?.envNames.model ?? 'FMCG_LLM_MODEL'} = '<模型名>'
$env:${config?.envNames.apiKey ?? 'FMCG_LLM_API_KEY'} = '<你的 API Key>'
npm run dev`}</pre>
            <p>
              环境变量优先级高于 .env.local，并会锁定本页编辑。仅在设置页明确保存后，新 AI
              请求使用新配置；已经开始的任务继续使用开始时的配置快照。
            </p>
          </details>
        </div>
      </section>
      <section className="panel settings-panel wiki-auto-policy-panel" aria-labelledby="wiki-auto-policy-heading">
        <div className="panel-heading">
          <div>
            <h2 id="wiki-auto-policy-heading">Wiki 自动维护策略</h2>
            <p>控制新导入合规资料是否自动维护正式 Wiki 主题页；人工创建与改写内容始终受保护。</p>
          </div>
          <span className={`config-badge ${policyView?.policy.mode === 'auto_wiki' ? 'ok' : 'off'}`}>
            {policyView ? autoWikiModeLabels[policyView.policy.mode] : policyLoading ? '读取中…' : '暂不可用'}
          </span>
        </div>
        <div className="settings-body">
          {policyLoading && !policyView ? (
            <p role="status" className="field-help">
              正在读取自动维护策略…
            </p>
          ) : policyView ? (
            <>
              <div className="wiki-auto-mode-list" role="radiogroup" aria-label="Wiki 自动维护处理模式">
                {autoWikiModeOrder.map((modeOption) => {
                  const checked = selectedMode === modeOption;
                  return (
                    <label key={modeOption} className={`wiki-auto-mode-option ${checked ? 'selected' : ''}`}>
                      <input
                        type="radio"
                        name="wiki-auto-mode"
                        value={modeOption}
                        checked={checked}
                        disabled={policyBusy || policyLoading}
                        onChange={() => {
                          setSelectedMode(modeOption);
                          setPolicyError('');
                          setPolicyMessage('');
                        }}
                      />
                      <span className="wiki-auto-mode-copy">
                        <b>
                          {autoWikiModeLabels[modeOption]}
                          {policyView.policy.mode === modeOption && <span className="raw-strategy-chip">当前生效</span>}
                        </b>
                        <small>{policyView.modes[modeOption]}</small>
                      </span>
                    </label>
                  );
                })}
              </div>
              {needsFirstEnableAck && (
                <div className="notice-warn wiki-auto-disclosure" role="region" aria-label="首次启用说明">
                  <b>首次启用「全自动维护 Wiki」确认说明</b>
                  <p>{policyView.policy.disclosureSummary}</p>
                  <label className="wiki-auto-ack-checkbox">
                    <input
                      type="checkbox"
                      checked={policyAcknowledged}
                      disabled={policyBusy || policyLoading}
                      onChange={(event) => {
                        setPolicyAcknowledged(event.target.checked);
                        setPolicyError('');
                      }}
                    />
                    <span>我已了解模型外发范围、自动维护规则与人工内容保护机制</span>
                  </label>
                </div>
              )}
              <div className="wiki-auto-actions">
                <button
                  type="button"
                  className="primary-button"
                  disabled={
                    policyBusy || policyLoading || !policyChanged || (needsFirstEnableAck && !policyAcknowledged)
                  }
                  onClick={() => void savePolicy()}
                >
                  {policyBusy ? '保存中…' : '保存策略'}
                </button>
                <span className="field-help">
                  {policyView.firstEnableRequired
                    ? '尚未完成首次启用确认，默认不自动写入正式 Wiki。'
                    : `已完成首次启用确认（修订 v${policyView.policy.revision}），可随时自由切换三档模式。`}
                </span>
              </div>
            </>
          ) : (
            <p className="field-help">当前未读取到 Wiki 自动维护策略，可点击右上角「重新读取」重试。</p>
          )}
          {policyMessage && (
            <p role="status" className="notice-ok">
              {policyMessage}
            </p>
          )}
          {policyError && (
            <p role="alert" className="form-error">
              {policyError}
            </p>
          )}
        </div>
      </section>
      <section className="panel settings-panel">
        <div className="panel-heading">
          <div>
            <h2>演示数据</h2>
            <p>虚构教学内容。只在点击导入后写入本机，可重复执行并保留已编辑记录。</p>
          </div>
          <button className="primary-button" onClick={() => void importDemo()} disabled={demoBusy}>
            {demoBusy ? '正在导入…' : '导入演示数据'}
          </button>
        </div>
        {demoMessage && (
          <p role="status" className="notice-ok">
            {demoMessage}
          </p>
        )}
        {demoError && (
          <p role="alert" className="form-error">
            {demoError}
          </p>
        )}
        <div className="settings-body">
          <p>
            {demo?.imported
              ? '已存在演示清单；重复导入会复用现有记录，删除的条目不会自动复活。'
              : '尚无演示清单。导入会新建 1 条 Raw、5 条 Wiki、4 条 Prompt。'}
          </p>
          {demo?.items.length ? (
            <ul className="demo-item-list">
              {demo.items.map((item) => (
                <li key={item.key}>
                  <span>{item.title}</span>
                  <small>
                    {item.type} · {item.status} · {item.id}
                  </small>
                </li>
              ))}
            </ul>
          ) : null}
          {demo?.exampleTask && (
            <div className="demo-task">
              <b>演示数据 · 示例任务入口：{demo.exampleTask.title}</b>
              <p>打开 Generator 并填入可编辑任务，不会自动调用 Provider 或保存。</p>
              <button className="secondary-button" onClick={() => onOpenExampleTask(demo.exampleTask.task)}>
                打开示例任务
              </button>
            </div>
          )}
          <details className="settings-backup">
            <summary>本地备份与恢复</summary>
            <p>恢复后首次启动会从原件自动重建全文索引。离线使用全文检索；配置 Embedding 后可按需补算向量。</p>
            <p>停止本地服务写入后导出。恢复只写入一个不存在或空的新数据根目录；CLI 会验证文件长度与 SHA-256。</p>
            <pre>{`node --import tsx scripts/backup_workspace.ts export --data-root <root> --output <file>\nnode --import tsx scripts/backup_workspace.ts restore --input <file> --data-root <new-root>`}</pre>
          </details>
        </div>
      </section>
    </div>
  );
}
