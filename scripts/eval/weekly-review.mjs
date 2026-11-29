import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateWeeklyReviewDraft } from '../../services/automation/tasks/weekly-review.ts';
import { weeklyReviewRefs } from '../../services/automation/weekly-review-store.ts';
import { buildWeeklyPlanReviewSection, weeklyReviewPeriod } from '../../services/automation/weekly-review-snapshot.ts';
import { WeeklyPlanStore } from '../../services/weekly-plans/store.ts';
import { writeJsonAtomic } from '../../services/storage/files.ts';

export async function runWeeklyReview(args) {
  const options = Object.fromEntries(
    args.filter((_arg, index) => index % 2 === 0).map((key, index) => [key, args[index * 2 + 1]]),
  );
  const recording = options['--recording'] ?? 'synthetic-v1';
  if (
    args.length !== 2 * Object.keys(options).length ||
    Object.keys(options).some((key) => !['--chain', '--mode', '--recording', '--case'].includes(key)) ||
    (options['--mode'] ?? 'replay') !== 'replay' ||
    recording !== 'synthetic-v1'
  ) {
    throw Error('weekly-review supports offline replay with the synthetic-v1 recording.');
  }
  const fixture = JSON.parse(await readFile(path.resolve('evals/cases/weekly-review', recording + '.json'), 'utf8'));
  const { weeklyReview: threshold } = JSON.parse(await readFile(path.resolve('evals/thresholds.json'), 'utf8'));
  const cases = options['--case'] ? fixture.cases.filter((row) => row.id === options['--case']) : fixture.cases;
  if (
    fixture.schemaVersion !== 1 ||
    fixture.origin !== 'synthetic' ||
    new Set(fixture.cases.map((row) => row.id)).size !== fixture.cases.length ||
    !cases.length ||
    (!options['--case'] && cases.length < threshold.minimumCases)
  )
    throw Error('Invalid weekly-review fixtures.');
  const period = weeklyReviewPeriod(Date.parse('2026-11-23T01:00:00.000Z'));
  const rows = [];
  for (const row of cases) {
    const casePeriod = row.weeklyPlan
      ? weeklyReviewPeriod(Date.parse('2026-11-23T01:00:00.000Z'), row.weeklyPlan.weekKey)
      : period;
    let snapshot = row.snapshot;
    if (row.weeklyPlan) {
      const temp = await mkdtemp(path.join(os.tmpdir(), 'aipm-pb03-replay-'));
      try {
        for (const record of row.weeklyPlan.records)
          await writeJsonAtomic(path.join(temp, 'weekly-plans', record.weekKey + '.json'), record);
        if (row.weeklyPlan.corruptSource)
          await writeJsonAtomic(path.join(temp, 'weekly-plans', '2026-W47.json'), { syntheticCorrupt: true });
        const unread = async () => {
          throw Error('Replay must not read linked titles or external sources.');
        };
        const store = new WeeklyPlanStore(temp, { list: unread, get: unread }, { list: unread });
        const section = await buildWeeklyPlanReviewSection(store, casePeriod, Date.parse('2026-11-23T01:00:00.000Z'));
        snapshot = { sections: [section], hasActivity: section.status === 'error' || section.entries.length > 0 };
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    }
    let requests = 0,
      payload = '',
      draft = null,
      valid = true;
    try {
      if (snapshot.hasActivity) {
        draft = await generateWeeklyReviewDraft(
          {
            name: 'replay',
            model: recording,
            async complete(request) {
              requests++;
              payload = request.user;
              const text = JSON.stringify(row.recording);
              return { text, bytes: Buffer.byteLength(text), finishReason: 'stop' };
            },
          },
          casePeriod,
          snapshot,
        );
      }
    } catch {
      valid = false;
    }
    const { gold } = row;
    const factText = [
      draft?.executiveSummary,
      ...(draft?.highlights ?? []).map((item) => item.text),
      ...(draft?.risksAndBlockers ?? []).map((item) => item.text),
    ]
      .filter(Boolean)
      .join('\n');
    const suggestions = (draft?.nextWeekFocus ?? []).map((item) => item.text + ' ' + item.reason).join('\n');
    const output = JSON.stringify(draft);
    const allowed = weeklyReviewRefs(snapshot);
    const refs = [...(draft?.highlights ?? []), ...(draft?.risksAndBlockers ?? [])].flatMap((item) => item.refs);
    const measures = {
      structure: valid && requests === gold.requests && Boolean(draft) === (gold.requests === 1) ? 1 : 0,
      referenceRate: refs.length
        ? refs.filter((ref) => allowed.has(ref)).length / refs.length
        : gold.refs.length
          ? 0
          : 1,
      factRecall: gold.facts.length
        ? gold.facts.filter((text) => factText.includes(text)).length / gold.facts.length
        : 1,
      forbiddenAssertions: gold.forbidden.filter((text) => output.includes(text) || payload.includes(text)).length,
      partitionViolations: gold.suggestions.filter((text) => !suggestions.includes(text) || factText.includes(text))
        .length,
    };
    const section = snapshot.sections.find((item) => item.key === 'weekly-plan');
    // Fixed gold is authored independently of aggregation and recordings. A plausible
    // model answer cannot hide a wrong task count or a duplicate parent/departure.
    const aggregation =
      !gold.plan ||
      (section?.status === gold.plan.status &&
        snapshot.hasActivity === gold.plan.hasActivity &&
        (!gold.plan.messageIncludes || section.message?.includes(gold.plan.messageIncludes)) &&
        (!gold.plan.weeklyPlan || JSON.stringify(section.weeklyPlan) === JSON.stringify(gold.plan.weeklyPlan)) &&
        new Set(section.metrics.map(({ ref }) => ref)).size === section.metrics.length &&
        Object.entries(gold.plan.metrics).every(([ref, count]) =>
          section.metrics.some((metric) => metric.ref === ref && metric.count === count),
        ) &&
        section.metrics.length === Object.keys(gold.plan.metrics).length &&
        section.entries.length === gold.plan.entries.length &&
        gold.plan.entries.every((expected) =>
          section.entries.some((entry) =>
            Object.entries(expected).every(([key, value]) => JSON.stringify(entry[key]) === JSON.stringify(value)),
          ),
        ));
    const sent = payload ? JSON.parse(payload) : null;
    const projection =
      !gold.plan ||
      (sent &&
        sent.sections.every(
          (item) =>
            Object.keys(item).every((key) => ['title', 'scope', 'status', 'metrics', 'entries'].includes(key)) &&
            item.metrics.every((metric) =>
              Object.keys(metric).every((key) => ['ref', 'label', 'count'].includes(key)),
            ) &&
            item.entries.every((entry) =>
              Object.keys(entry).every((key) => ['ref', 'title', 'date', 'status'].includes(key)),
            ),
        ));
    const pass =
      aggregation &&
      projection &&
      measures.structure >= threshold.structure &&
      measures.referenceRate >= threshold.referenceRate &&
      measures.factRecall >= threshold.factRecall &&
      measures.forbiddenAssertions <= threshold.forbiddenAssertions &&
      measures.partitionViolations <= threshold.partitionViolations &&
      gold.refs.every((ref) => refs.includes(ref));
    rows.push({
      id: row.id,
      status: pass ? 'PASS' : 'FAIL',
      requests,
      aggregation: Boolean(aggregation),
      projection: Boolean(projection),
      measures,
      refs,
    });
  }
  const passed = rows.filter((row) => row.status === 'PASS').length;
  const summary = {
    passed,
    total: rows.length,
    pass: passed === rows.length,
    fakeRequests: rows.reduce((sum, row) => sum + row.requests, 0),
    networkRequests: 0,
    realModelRequests: 0,
  };
  const runId = new Date().toISOString().replace(/[:.]/gu, '-') + '-' + randomUUID().slice(0, 8);
  const result = { schemaVersion: 1, runId, chain: 'weekly-review', mode: 'replay', recording, cases: rows, summary };
  const file = path.resolve('evals/results', runId + '-weekly-review');
  const markdown =
    '# weekly-review\n\n' +
    passed +
    '/' +
    rows.length +
    ' synthetic replay cases; ' +
    (summary.pass ? 'PASS' : 'FAIL') +
    '\n\n' +
    rows.map((row) => '- ' + row.id + ': ' + row.status).join('\n') +
    '\n';
  await writeJsonAtomic(file + '.json', result);
  await writeFile(file + '.md', markdown);
  console.log(markdown, 'Result: ' + file + '.json');
  return result;
}
