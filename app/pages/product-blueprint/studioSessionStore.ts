type SourceKind = 'raw' | 'wiki' | 'workItems';
export type StudioDraftSnapshot = {
  brief: string;
  query: string;
  target: string;
  selected: Record<SourceKind, string[]>;
  activeRunId: string;
  idsByRun: Record<string, string[]>;
  correctionsByRun: Record<string, Record<string, { quote?: string; rawId?: string }>>;
};

export type StudioSessions = Map<string, StudioDraftSnapshot>;

export const newStudioDraft = (): StudioDraftSnapshot => ({
  brief: '',
  query: '',
  target: '',
  selected: { raw: [], wiki: [], workItems: [] },
  activeRunId: '',
  idsByRun: {},
  correctionsByRun: {},
});

export function hasStudioDrafts(sessions: StudioSessions) {
  return [...sessions.values()].some(({ brief, query, target, selected, idsByRun, correctionsByRun }) =>
    Boolean(
      brief.trim() ||
      query ||
      target ||
      Object.values(selected).some((ids) => ids.length) ||
      Object.values(idsByRun).some((ids) => ids.length) ||
      Object.values(correctionsByRun).some((items) => Object.values(items).some(({ quote, rawId }) => quote || rawId)),
    ),
  );
}
