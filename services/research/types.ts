import type { NewsItem, NewsSectionName } from '../news/types.ts';
import type { SpaceRef } from '../workspaces/types.ts';

export const researchSelectionLimit = 12;
export const researchThemes = {
  analytics: '智能问数与竞品',
  fmcg: '快消 AI 应用',
  interaction: 'AI 产品交互',
  methods: '岗位方法',
} as const;
export type ResearchTheme = keyof typeof researchThemes;
export type ResearchCitation = {
  ref: Extract<SpaceRef, { kind: 'news' }>;
  title: string;
  sourceName: string;
  publishedAt: string | null;
  url: string;
  excerpt: string;
  evidenceKind: NewsItem['evidenceKind'];
  analysis?: NewsItem['analysis'];
  independent: boolean;
};
export type ResearchHeadline = { id: string; title: string; date: string };
export type ResearchEvent = ResearchHeadline & {
  themes: ResearchTheme[];
  citations: ResearchCitation[];
  independentSources: number;
  workMatch?: { reason: string; takeaway: string };
};
export type ResearchIssue = {
  date: string;
  section?: NewsSectionName;
  sourceName?: string;
  status: 'failed' | 'partial' | 'interrupted';
};
export type ResearchDraftSummary =
  | { id: string; status: 'ready'; kind: ResearchKind; title: string; savedAt: string }
  | { id: string; status: 'unavailable' };
export type ResearchView = {
  date: string;
  startDate: string;
  revision: string;
  followedThemes: ResearchTheme[];
  events: ResearchEvent[];
  reducedEvents: ResearchHeadline[];
  drafts: ResearchDraftSummary[];
  issues: ResearchIssue[];
};
export type ResearchHeadlines = { date: string; headlines: ResearchHeadline[] };
export type ResearchPreviewRequest =
  { kind: 'deep'; date: string; eventIds: string[] } | { kind: 'weekly'; date: string };
export type ResearchKind = ResearchPreviewRequest['kind'];
export type ResearchComparison = {
  event: ResearchHeadline;
  common: string[];
  differences: string[];
  limits: string[];
  questions: string[];
  actions: string[];
  citations: ResearchCitation[];
};
export type ResearchPreview = {
  request: ResearchPreviewRequest;
  proof: string;
  title: string;
  startDate: string;
  overview?: string[];
  comparisons: ResearchComparison[];
  issues: ResearchIssue[];
};
export type ResearchDraft = { id: string; savedAt: string; preview: ResearchPreview };
export type ResearchCommand =
  | { type: 'follow' | 'unfollow'; theme: ResearchTheme }
  | { type: 'reduce' | 'restore'; eventId: string }
  | { type: 'save'; request: ResearchPreviewRequest; proof: string }
  | { type: 'delete'; draftId: string };
export type ResearchCommandInput = {
  date: string;
  spaceId?: string;
  revision: string;
  operationId: string;
  command: ResearchCommand;
};
