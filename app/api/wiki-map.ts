import { api } from './client';
import type {
  KnowledgeMapSnapshot,
  WikiMapFilters,
  WikiMapMoveInput,
  WikiMapMoveResult,
  WikiMapPageDetail,
} from '../../services/wiki/knowledge-map';

export type * from '../../services/wiki/knowledge-map';
export type {
  BusinessDomainId,
  LegacyCategoryId,
  WikiPlacement,
  WikiScopeHint,
  WikiTaxonomy,
} from '../../services/wiki/category-taxonomy';

const mapPath = '/api/wiki/map';

export function getWikiMap(filters: WikiMapFilters = {}) {
  const query = new URLSearchParams();
  for (const key of ['domainId', 'legacyCategory', 'subtopic', 'q'] as const) {
    const value = filters[key];
    if (value) query.set(key, value);
  }
  return api<KnowledgeMapSnapshot>(query.size ? mapPath + '?' + query.toString() : mapPath);
}

export function getWikiMapPage(id: string) {
  return api<WikiMapPageDetail>(mapPath + '/pages/' + encodeURIComponent(id));
}

export function moveWikiPageCategory(id: string, input: WikiMapMoveInput) {
  return api<WikiMapMoveResult>(mapPath + '/pages/' + encodeURIComponent(id) + '/move', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}
