import { setTimeout } from 'node:timers/promises';
import { inputQuote } from '../workspaces/business-local.ts';
import type { CollaborationDraft, DeliverableKind, HandoffContent, HandoffTarget } from './types.ts';

const targets = {
  feishu: {
    label: '飞书文档（模拟）',
    checks: [
      '目标核验：由本人和管理员核对组织、目标文档或目录及接收者权限；试写应先使用独立测试文档。',
      '授权条件：核实账号或应用的创建/编辑权限、资料复用授权与访问范围；确认可回读内容和处理误写的办法。',
    ],
  },
  developer: {
    label: '开发工具（模拟）',
    checks: [
      '目标核验：由本人和技术负责人核对指定工具、测试项目、分支或任务范围及负责人；用脱敏样例重放验收。',
      '授权条件：核实项目读写权限、资料可分享范围与人工评审门槛；执行、创建任务和代码变更分别授权。',
    ],
  },
} satisfies Record<HandoffTarget, { label: string; checks: string[] }>;

const resultLabels: Record<DeliverableKind, string> = {
  brief: '老板汇报',
  checklist: '技术核对清单',
  demo: 'Demo 故事线',
};

export function buildHandoff(
  target: HandoffTarget,
  result: CollaborationDraft & { kind: DeliverableKind },
): HandoffContent {
  const { label: targetLabel, checks } = targets[target];
  const notice = '本机模拟，未真实发送。以下材料可复制，真实接入须核验权限并另行授权。';
  return {
    target,
    targetLabel,
    notice,
    markdown: [
      '# 交接演练 · 可复制材料',
      `> ${notice}`,
      `- 模拟目标：${targetLabel}\n- 范围：一份已保存的${resultLabels[result.kind]}及其中的依据与待确认项。`,
      inputQuote(result.title.replace(/\s+/gu, ' ')),
      `## 真实接入前待核验\n\n${checks.map((check) => `- ${check}`).join('\n')}`,
      '## 已保存成果正文',
      result.markdown,
    ].join('\n\n'),
  };
}

export async function simulateHandoff(_content: HandoffContent, signal: AbortSignal): Promise<void> {
  // Keep the local operation cancellable while it is visible as running. No destination is contacted.
  await setTimeout(1_000, undefined, { signal });
  signal.throwIfAborted();
}
