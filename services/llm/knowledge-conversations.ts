import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { isRawId, isRecord, isTimestamp } from '../raw/notes.ts';
import {
  canonicalAnswerScope,
  defaultAnswerScope,
  validAnswerScope,
  type KnowledgeScopeFilter,
} from '../search/knowledge-retrieval.ts';
import { readJsonRecord, scanJsonRecords, SerialQueue, writeJsonAtomic } from '../storage/files.ts';
import { WikiError } from '../wiki/store.ts';
import type { ScopedKnowledgeAnswer } from './knowledge-answers.ts';
import type { ExternalSearchTrace } from './web-search.ts';

export const knowledgeConversationDirectory = 'state/knowledge-conversations';
export type KnowledgeAnswerMode = 'strict_kb' | 'kb_first' | 'enhanced_research';
export const validKnowledgeAnswerMode = (mode: unknown): mode is KnowledgeAnswerMode =>
  mode === 'strict_kb' || mode === 'kb_first' || mode === 'enhanced_research';
export type KnowledgeConversationTurn = {
  turnId: string;
  requestId: string;
  mode: KnowledgeAnswerMode;
  scopeSnapshot: KnowledgeScopeFilter;
  permissionVerifiedAt: string;
  question: string;
  answerId: string;
  status: ScopedKnowledgeAnswer['status'];
  answerPreview: string;
  citationRefs: Array<{
    id: string;
    kind: 'wiki' | 'raw' | 'external';
    recordId?: string;
    url?: string;
    title: string;
    rootRawIds?: string[];
  }>;
  externalSearchTrace?: ExternalSearchTrace;
  createdAt: string;
  updatedAt: string;
};
export type KnowledgeConversation = {
  version: 1;
  conversationId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  currentMode: KnowledgeAnswerMode;
  currentScope: KnowledgeScopeFilter;
  turns: KnowledgeConversationTurn[];
};
export type KnowledgeConversationSummary = Omit<KnowledgeConversation, 'version' | 'turns'> & { turnCount: number };
export type KnowledgeConversationDetail = {
  conversation: KnowledgeConversation;
  answers: Record<string, ScopedKnowledgeAnswer>;
  unavailableTurns: Record<string, string>;
};
export type KnowledgeHistorySummary = {
  totalPriorTurns: number;
  includedTurnIds: string[];
  filteredTurnIds: string[];
  filterReasons: Record<string, string>;
};
export type KnowledgeConversationInput = Partial<Pick<KnowledgeConversation, 'title' | 'currentMode' | 'currentScope'>>;

const validTitle = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= 160 && !/[\r\n]/u.test(value);
const validRef = (ref: unknown) =>
  isRecord(ref) &&
  typeof ref.id === 'string' &&
  typeof ref.title === 'string' &&
  (ref.kind === 'external'
    ? typeof ref.url === 'string'
    : (ref.kind === 'raw' || ref.kind === 'wiki') &&
      isRawId(ref.recordId) &&
      Array.isArray(ref.rootRawIds) &&
      ref.rootRawIds.every(isRawId));
function validTurn(value: unknown) {
  return (
    isRecord(value) &&
    isRawId(value.turnId) &&
    isRawId(value.requestId) &&
    isRawId(value.answerId) &&
    validKnowledgeAnswerMode(value.mode) &&
    validAnswerScope(value.scopeSnapshot) &&
    isTimestamp(value.permissionVerifiedAt) &&
    typeof value.question === 'string' &&
    typeof value.answerPreview === 'string' &&
    ['completed', 'partial', 'insufficient', 'failed'].some((status) => status === value.status) &&
    Array.isArray(value.citationRefs) &&
    value.citationRefs.every(validRef) &&
    isTimestamp(value.createdAt) &&
    isTimestamp(value.updatedAt)
  );
}
export function isKnowledgeConversation(value: unknown, id?: string): value is KnowledgeConversation {
  return (
    isRecord(value) &&
    value.version === 1 &&
    isRawId(value.conversationId) &&
    (id === undefined || value.conversationId === id) &&
    validTitle(value.title) &&
    isTimestamp(value.createdAt) &&
    isTimestamp(value.updatedAt) &&
    validKnowledgeAnswerMode(value.currentMode) &&
    validAnswerScope(value.currentScope) &&
    Array.isArray(value.turns) &&
    value.turns.every(validTurn)
  );
}
function validateInput(input: unknown): KnowledgeConversationInput {
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => !['title', 'currentMode', 'currentScope'].includes(key)) ||
    (input.title !== undefined && !validTitle(input.title)) ||
    (input.currentMode !== undefined && !validKnowledgeAnswerMode(input.currentMode)) ||
    (input.currentScope !== undefined && !validAnswerScope(input.currentScope))
  )
    throw new WikiError('INVALID_CONVERSATION', '对话标题、问答模式或范围无效。', 400);
  return input;
}

export class KnowledgeConversationStore {
  private readonly dir: string;
  private readonly queues = new Map<string, { queue: SerialQueue; users: number }>();
  constructor(private readonly root: string) {
    this.dir = path.join(root, knowledgeConversationDirectory);
  }
  initialize() {
    return mkdir(this.dir, { recursive: true });
  }
  private file(id: string) {
    return path.join(this.dir, id + '.json');
  }
  async read(id: string) {
    const value =
      isRawId(id) &&
      (await readJsonRecord(this.root, this.file(id), (value): value is KnowledgeConversation =>
        isKnowledgeConversation(value, id),
      ));
    if (!value) throw new WikiError('CONVERSATION_MISSING', '找不到该知识对话。', 404);
    return value;
  }
  async list(): Promise<KnowledgeConversationSummary[]> {
    const { records } = await scanJsonRecords(
      this.dir,
      (value, file): value is KnowledgeConversation => isKnowledgeConversation(value, path.basename(file, '.json')),
      this.root,
    );
    return records
      .map(({ value: { turns, version: _version, ...summary } }) => ({ ...summary, turnCount: turns.length }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.conversationId.localeCompare(a.conversationId));
  }
  async create(input: unknown = {}) {
    const { title, currentMode, currentScope } = validateInput(input);
    const now = new Date().toISOString();
    return this.put({
      version: 1,
      conversationId: randomUUID(),
      title: title?.trim() ?? '新知识对话',
      createdAt: now,
      updatedAt: now,
      currentMode: currentMode ?? 'kb_first',
      currentScope: canonicalAnswerScope(currentScope ?? defaultAnswerScope),
      turns: [],
    });
  }
  patch(id: string, input: unknown) {
    const { title, currentMode, currentScope } = validateInput(input);
    return this.run(id, (conversation) =>
      this.put({
        ...conversation,
        title: title?.trim() ?? conversation.title,
        currentMode: currentMode ?? conversation.currentMode,
        currentScope: currentScope ? canonicalAnswerScope(currentScope) : conversation.currentScope,
      }),
    );
  }
  delete(id: string) {
    return this.run(id, async () => {
      await rm(this.file(id));
      return { conversationId: id, deleted: true as const };
    });
  }
  async run<T>(id: string, operation: (conversation: KnowledgeConversation) => Promise<T>) {
    if (!isRawId(id)) throw new WikiError('CONVERSATION_MISSING', '找不到该知识对话。', 404);
    const entry = this.queues.get(id) ?? { queue: new SerialQueue(), users: 0 };
    this.queues.set(id, entry);
    entry.users++;
    try {
      return await entry.queue.run(async () => operation(await this.read(id)));
    } finally {
      if (--entry.users === 0) this.queues.delete(id);
    }
  }
  async put(conversation: KnowledgeConversation) {
    const updated = { ...conversation, updatedAt: new Date().toISOString() };
    await writeJsonAtomic(this.file(conversation.conversationId), updated);
    return updated;
  }
}
