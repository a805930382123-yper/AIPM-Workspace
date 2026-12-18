import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { RawStore } from '../services/raw/store.ts';
import { WikiStore, type WikiRecord } from '../services/wiki/store.ts';
import { MeetingStore } from '../services/meeting/store.ts';
type ScaleConfig = {
  label: string;
  raws: number;
  rawBodyKB: number;
  wikis: number;
  wikiBodyKB: number;
  meetings: number;
  meetingMinutesKB: number;
  blueprints: number;
  workItems: number;
  weeklyPlans: number;
  tasksPerWeek: number;
  prompts: number;
  promptVersions: number;
  wikiLogLines: number;
};

const SCALES: ScaleConfig[] = [
  {
    label: '1x-Current',
    raws: 20,
    rawBodyKB: 25,
    wikis: 100,
    wikiBodyKB: 6,
    meetings: 20,
    meetingMinutesKB: 20,
    blueprints: 5,
    workItems: 10,
    weeklyPlans: 8,
    tasksPerWeek: 5,
    prompts: 15,
    promptVersions: 5,
    wikiLogLines: 200,
  },
  {
    label: '10x-HeavyPM',
    raws: 300,
    rawBodyKB: 25,
    wikis: 1000,
    wikiBodyKB: 6,
    meetings: 100,
    meetingMinutesKB: 20,
    blueprints: 20,
    workItems: 50,
    weeklyPlans: 52,
    tasksPerWeek: 6,
    prompts: 50,
    promptVersions: 5,
    wikiLogLines: 2000,
  },
];

function makeUuid(prefixHex: string, n: number): string {
  const hex = n.toString(16).padStart(12, '0');
  return `${prefixHex}-0000-4000-8000-${hex}`;
}
function repeatToBytes(seed: string, targetKB: number): string {
  const targetBytes = targetKB * 1024;
  const chunk = seed + '\n';
  const count = Math.max(1, Math.ceil(targetBytes / Buffer.byteLength(chunk, 'utf8')));
  return chunk.repeat(count);
}
function sha256(s: string) {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}
function isoWeek(index: number): string {
  const year = 2026;
  const w = (index % 52) + 1;
  return `${year}-W${String(w).padStart(2, '0')}`;
}

export { SCALES };
export async function seedDataset(root: string, cfg: ScaleConfig) {
  const raws = new RawStore(root);
  const wiki = new WikiStore(root, raws, path.resolve('rules'));
  const meetings = new MeetingStore(root);
  await raws.initialize();
  await meetings.initialize();
  for (const dir of ['knowledge/wiki', 'knowledge/logs', 'work-items', 'product-blueprints', 'weekly-plans', 'prompts'])
    await fsp.mkdir(path.join(root, dir), { recursive: true });
  const now = '2026-12-01T00:00:00.000Z';
  const folders = ['articles', 'reports', 'meetings', 'company', 'customer', 'notes', 'other'] as const;
  const sourceTypes = ['article', 'report', 'meeting', 'company', 'customer', 'note', 'other'] as const;
  const rawIds: string[] = [];
  const bodyLengths = new Map<string, number>();
  const rawQuote = '门店货架动销率同比提升18%，KA渠道补货周期缩短至3.5天。';
  const rawTemplateBody =
    rawQuote +
    '\n' +
    repeatToBytes('渠道调研记录：经销商进货台账与终端陈列核查数据显示旺季库存周转加快。', cfg.rawBodyKB);

  for (let batch = 0; batch < cfg.raws; batch += 50) {
    await Promise.all(
      Array.from({ length: Math.min(50, cfg.raws - batch) }, (_, j) => {
        const i = batch + j;
        const id = makeUuid('11111111', i + 1);
        rawIds.push(id);
        const fIdx = i % folders.length;
        const body = `【编号${i}】${rawTemplateBody}`;
        bodyLengths.set(id, body.length);
        const bodySha256 = sha256(body);
        const content = `---\nid: ${id}\ntitle: 快消渠道调研原始材料 ${i}\nsourceType: ${sourceTypes[fIdx]}\nsourceName: 行业研报库\ntags:\n  - 快消\n  - 渠道\nimportedAt: '${now}'\nstatus: unprocessed\nbodySha256: ${bodySha256}\n---\n${body}`;
        return fsp.writeFile(path.join(root, 'knowledge/raw', folders[fIdx]!, `${id}.md`), content, 'utf8');
      }),
    );
  }

  const wikiIds: string[] = [];
  const wikiBodySeed = repeatToBytes(
    '## 来源事实\n\n终端动销与门店执行核对台账显示，KA渠道补货周期与毛利结构受促销档期影响显著。\n\n## AI 整理\n\n区域分销覆盖率和货架陈列标准需要按月复核。',
    cfg.wikiBodyKB,
  );
  const categories = ['channel', 'brand', 'supply_chain', 'consumer', 'pricing', 'operations'];
  for (let batch = 0; batch < cfg.wikis; batch += 50) {
    await Promise.all(
      Array.from({ length: Math.min(50, cfg.wikis - batch) }, (_, j) => {
        const i = batch + j;
        const id = makeUuid('22222222', i + 1);
        wikiIds.push(id);
        const r1 = rawIds[i % rawIds.length]!;
        const r2 = rawIds[(i + 7) % rawIds.length]!;
        const link1 = `快消渠道主题 ${(i + 1) % cfg.wikis}`;
        const link2 = `快消渠道主题 ${(i + 2) % cfg.wikis}`;
        const link3 = `快消渠道主题 ${(i + 3) % cfg.wikis}`;
        const page: WikiRecord = {
          id,
          title: `快消渠道主题 ${i}`,
          type: i % 5 === 0 ? 'source' : 'concept',
          domain: 'fmcg',
          category: categories[i % categories.length]!,
          created: now,
          updated: now,
          sources: i % 5 === 0 ? [r1] : [r1, r2],
          tags: ['快消', '渠道', `sku${String(i % 40).padStart(2, '0')}`],
          knowledge_status: 'source_supported',
          confidence: 'medium',
          source_level: 'B',
          review_status: 'reviewed',
          aliases: [`别名${i}`, `topic${i}`],
          revision: 1,
          body: `关联主题：[[${link1}]]、[[${link2}]]、[[${link3}]]。\n\nSKU标记: qsku${String(i % 25).padStart(2, '0')}x\n\n${wikiBodySeed}`,
        };
        return fsp.writeFile(path.join(root, 'knowledge/wiki', `${id}.md`), wiki.pageContent(page), 'utf8');
      }),
    );
  }

  const logLines: string[] = [];
  for (let i = 0; i < cfg.wikiLogLines; i++) {
    const wid = wikiIds[i % wikiIds.length]!;
    logLines.push(
      JSON.stringify({
        operationId: makeUuid('33333333', i + 1),
        time: now,
        action: 'update',
        id: wid,
        title: `快消渠道主题 ${i % wikiIds.length}`,
        type: 'concept',
        revision: 1,
        isDemo: false,
      }),
    );
  }
  await fsp.writeFile(path.join(root, 'knowledge/logs/wiki.jsonl'), logLines.join('\n') + '\n', 'utf8');

  const catalog = await meetings.getCatalog();
  const typeId = catalog.types[0]!.id;
  const minuteText = repeatToBytes('会议讨论了Q3渠道动销策略与区域经销商政策调整方案。', cfg.meetingMinutesKB);
  const { meeting: templateMeeting } = await meetings.create({
    requestId: makeUuid('55557777', 1),
    title: '区域经营例会 0',
    meeting_date: '2026-11-15',
    meeting_type: typeId,
    confidentiality: 'Internal',
    customer: '客户A',
    project: '渠道项目',
    description: '例行周会',
    tags: [],
  });
  await meetings.updatePolicy(templateMeeting.meeting_id, {
    baseRevision: templateMeeting.revision,
    confidentiality: 'Internal',
    storage_mode: 'local_archive',
    local_storage_authorized: true,
    confirm_local_storage: true,
    external_ai_authorized: false,
    raw_transfer_authorized: false,
  });
  await meetings.importMinutes(templateMeeting.meeting_id, {
    requestId: makeUuid('55558888', 1),
    baseRevision: 2,
    text: minuteText,
  });
  const templateJson = JSON.parse(
    await fsp.readFile(path.join(root, 'meetings/records', `${templateMeeting.meeting_id}.json`), 'utf8'),
  );
  for (let i = 1; i < cfg.meetings; i++) {
    const mid = makeUuid('55555555', i + 1);
    const clone = structuredClone(templateJson);
    clone.meeting_id = mid;
    clone.title = `区域经营例会 ${i}`;
    clone.creation = { requestId: makeUuid('55557777', i + 1), inputSha256: sha256(mid) };
    await fsp.writeFile(path.join(root, 'meetings/records', `${mid}.json`), JSON.stringify(clone), 'utf8');
  }

  const workItemIds: string[] = [];
  for (let i = 0; i < cfg.workItems; i++) {
    const wid = makeUuid('66666666', i + 1);
    workItemIds.push(wid);
    const item = {
      id: wid,
      kind: 'customer_issue',
      revision: 1,
      createdAt: now,
      updatedAt: now,
      title: `客户门店反馈事项 ${i}`,
      status: i % 3 === 0 ? 'closed' : 'triage',
      feedback: '门店扫码领券异常，需排查促销规则配置。',
      followUpOn: '2026-12-10',
      rawIds: [rawIds[i % rawIds.length]!],
      history: [],
      screenshots: [],
    };
    await fsp.writeFile(path.join(root, 'work-items', `${wid}.json`), JSON.stringify(item), 'utf8');
  }

  const blueprintInfos: Array<{ id: string; milestoneIds: string[]; featureIds: string[] }> = [];
  for (let i = 0; i < cfg.blueprints; i++) {
    const bid = makeUuid('77777777', i + 1);
    const linkedRaws = Array.from(
      { length: Math.min(5, rawIds.length) },
      (_, k) => rawIds[(i * 5 + k) % rawIds.length]!,
    );
    const linkedWikis = Array.from(
      { length: Math.min(5, wikiIds.length) },
      (_, k) => wikiIds[(i * 5 + k) % wikiIds.length]!,
    );
    const linkedWork = [workItemIds[i % workItemIds.length]!, workItemIds[(i + 1) % workItemIds.length]!];
    const personaId = makeUuid('77770001', i + 1);
    const painId = makeUuid('77770002', i + 1);
    const valueId = makeUuid('77770003', i + 1);
    const featureIds = Array.from({ length: 10 }, (_, k) => makeUuid('77770010', i * 100 + k + 1));
    const milestoneIds = Array.from({ length: 5 }, (_, k) => makeUuid('77770020', i * 100 + k + 1));
    blueprintInfos.push({ id: bid, milestoneIds, featureIds });
    const bp = {
      id: bid,
      revision: 1,
      createdAt: now,
      updatedAt: now,
      title: `产品构想 ${i}`,
      oneLiner: '提升终端铺货与动销可视化能力',
      status: 'planning',
      context: { background: '背景说明', businessGoal: '业务目标', constraints: '约束条件' },
      links: { rawIds: linkedRaws, wikiIds: linkedWikis, workItemIds: linkedWork },
      personas: [
        {
          id: personaId,
          name: '区域经理',
          side: 'internal',
          relations: ['user'],
          profile: '负责大区动销',
          frequency: '每周',
        },
      ],
      scenarios: [],
      pains: [
        {
          id: painId,
          personaId,
          text: '补货延迟',
          kind: 'fact',
          severity: 'high',
          evidence: { rawId: linkedRaws[0]!, quote: rawQuote },
        },
      ],
      alternatives: [],
      values: [
        {
          id: valueId,
          personaIds: [personaId],
          painIds: [painId],
          advantage: '实时预警',
          confidence: 'assumed',
          validation: '试点门店对比',
        },
      ],
      features: featureIds.map((fid, k) => ({
        id: fid,
        title: `功能 ${k}`,
        description: '功能说明',
        priority: 'must',
        phase: 'mvp',
        valueIds: [valueId],
        wontReason: '',
      })),
      vision: { northStar: '北极星指标', targetScope: '范围', outOfScope: '非范围', metrics: [], risks: [] },
      milestones: milestoneIds.map((mid, k) => ({
        id: mid,
        title: `里程碑 ${k}`,
        targetWeek: isoWeek(45 + k),
        deliverable: '交付物',
        featureIds: [featureIds[k]!],
      })),
    };
    await fsp.writeFile(path.join(root, 'product-blueprints', `${bid}.json`), JSON.stringify(bp), 'utf8');
  }

  for (let w = 0; w < cfg.weeklyPlans; w++) {
    const wk = isoWeek(w);
    const tasks = Array.from({ length: cfg.tasksPerWeek }, (_, t) => {
      const bp = blueprintInfos[(w * cfg.tasksPerWeek + t) % blueprintInfos.length]!;
      const tid = makeUuid('88888888', w * 100 + t + 1);
      return {
        id: tid,
        ownerWeek: wk,
        scheduledWeek: wk,
        title: `周任务 ${wk}-${t}`,
        expectedOutput: '完成需求评审与原型输出',
        actualOutput: '',
        estimateDays: 0.5,
        links: {
          blueprintId: bp.id,
          milestoneId: bp.milestoneIds[t % bp.milestoneIds.length]!,
          featureId: bp.featureIds[t % bp.featureIds.length]!,
          workItemId: workItemIds[(w + t) % workItemIds.length]!,
        },
        status: t % 3 === 0 ? 'done' : 'todo',
        createdAt: now,
        updatedAt: now,
        history: [{ operationId: makeUuid('88889999', w * 100 + t + 1), type: 'create_task', at: now, fromWeek: wk }],
      };
    });
    const plan = {
      schemaVersion: 1,
      weekKey: wk,
      revision: 1,
      goal: `${wk} 渠道产品推进目标`,
      availableDays: 5,
      tasks,
      operations: tasks.map((t, idx) => ({
        operationId: makeUuid('88889999', w * 100 + idx + 1),
        requestDigest: sha256(t.id),
        taskIds: [t.id],
        at: now,
      })),
    };
    await fsp.writeFile(path.join(root, 'weekly-plans', `${wk}.json`), JSON.stringify(plan), 'utf8');
  }

  for (let i = 0; i < cfg.prompts; i++) {
    const pid = makeUuid('99999999', i + 1);
    const makeSnap = (v: number) => ({
      id: pid,
      name: `快消分析 Prompt ${i}`,
      category: 'analysis',
      scenario: '渠道月度复盘',
      body:
        `请基于以下 {{channel}} 渠道数据输出动销洞察（版本 ${v}）：\n` +
        '分析维度包括铺货率、单店产出与促销ROI。'.repeat(10),
      variables: ['channel'],
      inputRequirements: '表格数据',
      outputRequirements: 'Markdown 报告',
      relatedWikiIds: [wikiIds[i % wikiIds.length]!],
      examples: '示例',
      tags: ['快消', '复盘'],
      favorite: i % 2 === 0,
      createdAt: now,
      updatedAt: now,
      version: v,
      source: 'manual',
    });
    const versions = Array.from({ length: cfg.promptVersions }, (_, k) => ({
      version: k + 1,
      savedAt: now,
      changeSource: 'manual',
      snapshot: makeSnap(k + 1),
    }));
    const current = makeSnap(cfg.promptVersions);
    const fileObj = {
      id: pid,
      current,
      versions,
      creation: {
        requestId: pid,
        createdAt: now,
        input: {
          name: current.name,
          category: current.category,
          scenario: current.scenario,
          body: current.body,
          inputRequirements: current.inputRequirements,
          outputRequirements: current.outputRequirements,
          relatedWikiIds: current.relatedWikiIds,
          examples: current.examples,
          tags: current.tags,
          favorite: current.favorite,
        },
      },
    };
    await fsp.writeFile(path.join(root, 'prompts', `${pid}.json`), JSON.stringify(fileObj), 'utf8');
  }
  return bodyLengths;
}
