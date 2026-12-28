import { createHash } from 'node:crypto';
import { memoryCustomerClues } from '../memory/customer.ts';
import { validNewsDate } from '../news/service.ts';
import { explicitCustomerClues } from '../search/knowledge-retrieval.ts';
import { StorageError } from '../storage/files.ts';
import { isRecord, isUuid } from '../storage/record-validators.ts';
import { businessModes, isBusinessMode } from './business.ts';
import { createSpaceModels, type SpaceModelDependencies } from './model.ts';
import {
  assertCompatibleCustomers,
  createSourceReader,
  excerptText,
  spaceRefKey,
  workspaceSourceFingerprint,
  type SpaceSourceDependencies,
} from './sources.ts';
import {
  emptyQuestionText,
  type RecapBasis,
  type SpaceContext,
  type SpaceLineage,
  type SpaceRef,
  type SpaceReply,
  type SpaceView,
} from './types.ts';

export type { SpaceContext } from './types.ts';
export { isSpaceReply } from './model.ts';

export function isSpaceRef(value: unknown): value is SpaceRef {
  if (!isRecord(value)) return false;
  const { kind, id, date, section } = value;
  const keys = Object.keys(value);
  if (kind === 'news') {
    return (
      keys.length === 4 &&
      (section === 'ai' || section === 'fmcg') &&
      typeof date === 'string' &&
      validNewsDate(date) &&
      typeof id === 'string' &&
      /^[a-z0-9][a-z0-9_-]{0,95}$/iu.test(id)
    );
  }
  return (
    keys.length === 2 &&
    (kind === 'raw' ||
      kind === 'wiki' ||
      kind === 'work' ||
      kind === 'blueprint' ||
      kind === 'meeting' ||
      kind === 'weekly' ||
      kind === 'local') &&
    isUuid(id) &&
    id === id.toLowerCase()
  );
}

const taskNames = { discuss: '围绕问题讨论', organize: '轻量整理', rewrite: '改写选段' };
const lineageDependencyLimit = 2000;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const isCustomer = (value: unknown) =>
  value === undefined || (typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value));
const dependencyKeys = (refs: SpaceRef[]) => refs.map(spaceRefKey).sort();

export function isSpaceLineage(value: unknown): value is SpaceLineage {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => key !== 'customer' && key !== 'sources') ||
    !isCustomer(value.customer)
  ) {
    return false;
  }
  if (!Array.isArray(value.sources) || value.sources.length > 20) return false;
  const checked = new Set<string>();
  let count = 0;
  return value.sources.every((entry: unknown) => {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some((key) => !['ref', 'customer', 'dependencies'].includes(key)) ||
      !isSpaceRef(entry.ref) ||
      !isCustomer(entry.customer) ||
      !Array.isArray(entry.dependencies)
    )
      return false;
    const key = spaceRefKey(entry.ref);
    count += entry.dependencies.length;
    if (checked.has(key) || count > lineageDependencyLimit) return false;
    checked.add(key);
    const ids = new Set([key]);
    return entry.dependencies.every((ref: unknown) => {
      if (!isSpaceRef(ref) || !['raw', 'wiki', 'work', 'blueprint'].includes(ref.kind)) return false;
      const dependency = spaceRefKey(ref);
      if (ids.has(dependency)) return false;
      ids.add(dependency);
      return true;
    });
  });
}

function replyTexts(answer: SpaceReply) {
  return [answer.summary, answer.suggestion, ...answer.facts, ...answer.inferences, ...answer.questions];
}

function replyCustomerClues(answer: SpaceReply) {
  return explicitCustomerClues(replyTexts(answer).join('\n'));
}

function customerScopes(texts: string[]) {
  const customers = new Set<string>();
  for (const text of texts) {
    const clues = memoryCustomerClues(text);
    if (clues.uncertain) return undefined;
    for (const name of clues.names) customers.add(hash(name));
  }
  return customers;
}

export function createSpaceContext(deps: SpaceModelDependencies & SpaceSourceDependencies): SpaceContext {
  const readSources = createSourceReader(deps);
  const readFullSources = createSourceReader(deps, true);
  const model = createSpaceModels(deps);

  async function readGuarded(refs: SpaceRef[], guards: SpaceLineage[], full = false) {
    const all = new Map(refs.map((ref) => [spaceRefKey(ref), ref]));
    for (const guard of guards) {
      for (const { ref } of guard.sources) all.set(spaceRefKey(ref), ref);
    }
    const found = await (full ? readFullSources : readSources)([...all.values()]);
    const available = new Map(
      found.map((basis) => [
        spaceRefKey(basis.source.ref),
        {
          source: basis.source,
          basis,
          lineage: {
            ref: basis.source.ref,
            ...(basis.customers[0] ? { customer: hash(basis.customers[0]) } : {}),
            dependencies: basis.dependencies,
          },
        },
      ]),
    );
    for (const guard of guards) {
      for (const entry of guard.sources) {
        const current = available.get(spaceRefKey(entry.ref));
        if (
          !current?.source.sendable ||
          current.source.unavailable ||
          current.lineage.customer !== entry.customer ||
          JSON.stringify(dependencyKeys(current.lineage.dependencies)) !==
            JSON.stringify(dependencyKeys(entry.dependencies))
        ) {
          throw new StorageError(
            'SPACE_SOURCE_CHANGED',
            '已用于对话或草稿的参考来源范围或依据已变化，相关内容已保护。',
            403,
          );
        }
      }
    }
    const customers = new Set([
      ...found.flatMap(({ customers }) => customers.map(hash)),
      ...guards.flatMap(({ customer }) => (customer ? [customer] : [])),
    ]);
    assertCompatibleCustomers(customers);
    return { available, customers };
  }

  async function readRecapBasis(view: SpaceView, recap: RecapBasis) {
    const guards = view.messages.flatMap((message) =>
      message.role === 'assistant' && message.lineage ? [message.lineage] : [],
    );
    const { available, customers } = await readGuarded(
      view.sources.map(({ ref }) => ref),
      guards,
      recap.answers.some(({ refs }) => refs.length > 0),
    );
    if ([...available.values()].some(({ source }) => source.unavailable)) {
      throw new StorageError('SPACE_SOURCE_FORBIDDEN', '部分参考来源已失效或受限，整理内容已保护。', 403);
    }
    for (const message of recap.answers) {
      if (!message.refs.length) continue;
      const lineage = message.lineage;
      const sources = message.refs.map((ref) => available.get(spaceRefKey(ref))!.basis);
      const scopes = lineage?.customer ? [lineage.customer] : [];
      if (
        !lineage ||
        sources.some(({ uncertainCustomer }) => uncertainCustomer) ||
        workspaceSourceFingerprint(scopes, sources) !== message.sourceFingerprint
      ) {
        throw new StorageError(
          'SPACE_SOURCE_CHANGED',
          '所选答复的原始依据已变化或无法核验，请先重新核对答复，或排除该轮。',
          403,
        );
      }
      for (const { fullCustomers } of sources) for (const name of fullCustomers) customers.add(hash(name));
    }
    const adopted = new Set(view.recappedTurnIds);
    const adoptedTexts = view.messages.flatMap((message) =>
      message.role === 'user' && adopted.has(message.id) ? [message.text] : [],
    );
    const mentioned = customerScopes([
      ...adoptedTexts,
      ...recap.texts,
      ...recap.answers.flatMap(({ answer }) => replyTexts(answer)),
    ]);
    if (!mentioned) {
      throw new StorageError('SPACE_SOURCE_CONFLICT', '整理范围的客户信息不明确，请缩小所选讨论并核对。', 403);
    }
    for (const customer of mentioned) customers.add(customer);
    assertCompatibleCustomers(customers);
    return { available, customers };
  }

  return {
    async resolve(refs, guards = []) {
      if (!refs.every(isSpaceRef)) throw new StorageError('SPACE_INVALID_REFERENCE', '请选择有效的参考来源。', 400);
      const { available } = await readGuarded(refs, guards);
      return refs.map((ref) => available.get(spaceRefKey(ref))!.source);
    },
    models: model.models,
    async verifyRecap(view, recap) {
      await readRecapBasis(view, recap);
    },
    async prepare(view, ask, recap) {
      const forbidden = () =>
        new StorageError('SPACE_SOURCE_FORBIDDEN', '只有已关联且当前获准外送的资料可用于本轮。', 403);
      if (view.blocked) throw forbidden();
      if (!ask.refs.every(isSpaceRef) || new Set(ask.refs.map(spaceRefKey)).size !== ask.refs.length) {
        throw new StorageError('SPACE_INVALID_REFERENCE', '本轮参考来源重复或无效。', 400);
      }
      if (recap) {
        const prepared = await model.prepare(view, ask, async () => {
          const { available, customers } = await readRecapBasis(view, recap);
          const scopes = [...customers].sort();
          const entries = ask.refs.map((ref) => available.get(spaceRefKey(ref))!);
          const sources = entries.map(({ lineage }) => lineage);
          if (sources.reduce((total, source) => total + source.dependencies.length, 0) > lineageDependencyLimit) {
            throw new StorageError('SPACE_SOURCE_LIMIT', '本轮参考来源的关联链过长，请减少所选讨论。', 409);
          }
          return {
            input: { task: '整理选定的多轮讨论', rounds: JSON.parse(recap.material) },
            sourceFingerprint: workspaceSourceFingerprint(
              scopes,
              entries.map(({ basis }) => basis),
            ),
            lineage: { ...(scopes[0] ? { customer: scopes[0] } : {}), sources },
          };
        });
        return {
          ...prepared,
          async run(signal, beforeSend) {
            const result = await prepared.run(signal, beforeSend);
            const { lineage } = prepared;
            const customers = customerScopes(replyTexts(result.answer));
            if (!customers || [...customers].some((customer) => lineage.customer !== customer)) {
              throw new StorageError(
                'SPACE_REPLY_CUSTOMER_CONFLICT',
                '模型提炼超出本轮所选讨论的客户范围，未保存答复。',
                409,
              );
            }
            return { ...result, lineage };
          },
        };
      }
      const { mode, text: question } = ask;
      const selection = mode === 'rewrite' || mode === 'review' ? ask.selection : undefined;
      const business = isBusinessMode(mode);
      if (mode === 'rewrite' && !selection) {
        throw new StorageError('SPACE_INVALID_REQUEST', '请选择需要改写的草稿文字。', 400);
      }
      const selectedText = selection && view.draft.body.slice(selection.start, selection.end);
      if (selection && (selection.end > view.draft.body.length || !selectedText?.trim())) {
        throw new StorageError('SPACE_INVALID_REQUEST', '请选择有效的草稿选段。', 400);
      }
      const guards = view.messages.flatMap((turn) => (turn.role === 'assistant' && turn.lineage ? [turn.lineage] : []));
      const attached = new Set(view.sources.map(({ ref }) => spaceRefKey(ref)));
      const prepared = await model.prepare(view, ask, async () => {
        const { available, customers } = await readGuarded(
          view.sources.map(({ ref }) => ref),
          guards,
          ask.refs.length > 0,
        );
        if ([...available.values()].some(({ source }) => source.unavailable)) throw forbidden();
        const choices = new Map<string, number>();
        const lineageSources: SpaceLineage['sources'] = [];
        const sources = ask.refs.map((ref, index) => {
          const key = spaceRefKey(ref);
          const entry = available.get(key);
          if (!attached.has(key) || !entry?.source.sendable) throw forbidden();
          const { source, lineage } = entry;
          lineageSources.push(lineage);
          choices.set(key, index + 1);
          return { number: index + 1, ref: source.ref, title: source.title, excerpt: source.excerpt };
        });

        for (const name of explicitCustomerClues([question, selectedText].filter(Boolean).join('\n')))
          customers.add(hash(name));
        assertCompatibleCustomers(customers);
        const scopes = [...customers].sort();
        const lineage: SpaceLineage = { ...(scopes[0] ? { customer: scopes[0] } : {}), sources: lineageSources };
        if (lineageSources.reduce((total, source) => total + source.dependencies.length, 0) > lineageDependencyLimit) {
          throw new StorageError('SPACE_SOURCE_LIMIT', '本轮参考来源的关联链过长，请减少所选资料。', 409);
        }
        const fingerprint = (refs: SpaceRef[]) =>
          workspaceSourceFingerprint(
            scopes,
            refs.map((ref) => available.get(spaceRefKey(ref))!.basis),
          );

        const history: { question: string; summary: string; sourceNumbers: number[]; openQuestion?: string }[] = [];
        const currentCustomers = ask.history && mode !== 'rewrite' && customerScopes([question, selectedText ?? '']);
        if (currentCustomers && [...currentCustomers].every((customer) => customers.has(customer))) {
          for (let index = view.messages.length - 1; index > 0 && history.length < 3; index--) {
            const turn = view.messages[index];
            const prior = view.messages[index - 1];
            if (turn.role !== 'assistant' || turn.mode !== 'discuss' || prior.role !== 'user' || prior.localMode)
              continue;
            const numbers = turn.refs.map((ref) => choices.get(spaceRefKey(ref)));
            if (numbers.some((number) => number === undefined) || turn.sourceFingerprint !== fingerprint(turn.refs))
              continue;
            const answer = turn.answer;
            const historicCustomers = customerScopes([prior.text, ...replyTexts(answer)]);
            if (!historicCustomers || [...historicCustomers].some((customer) => !customers.has(customer))) continue;
            const openQuestion = mode === 'discuss' && !history.length ? answer.questions[0] : undefined;
            history.unshift({
              question: prior.text === emptyQuestionText ? '' : excerptText(prior.text),
              summary: excerptText(answer.summary),
              sourceNumbers: numbers as number[],
              ...(openQuestion ? { openQuestion: excerptText(openQuestion, 280) } : {}),
            });
          }
        }
        if (business && !question.trim() && !selectedText && !sources.length && !history.length) {
          throw new StorageError('SPACE_INVALID_REQUEST', '请补充本轮问题，或选择一项可用于本轮的内容。', 400);
        }
        return {
          input: {
            task: business ? businessModes[mode].label : taskNames[mode],
            question,
            selectedText,
            sources,
            history,
          },
          sourceFingerprint: fingerprint(ask.refs),
          lineage,
        };
      });
      return {
        ...prepared,
        async run(signal) {
          const result = await prepared.run(signal);
          const { lineage } = prepared;
          const customers = new Set([...replyCustomerClues(result.answer)].map(hash));
          if (lineage.customer) customers.add(lineage.customer);
          if (customers.size > 1) {
            throw new StorageError(
              'SPACE_REPLY_CUSTOMER_CONFLICT',
              '模型答复涉及不同的明确客户范围，未保存答复。',
              409,
            );
          }
          const [customer] = customers;
          return { ...result, lineage: { ...lineage, ...(customer ? { customer } : {}) } };
        },
      };
    },
  };
}
