import type {
  CollaborationCancelRequest,
  CollaborationEditRequest,
  CollaborationExecuteRequest,
  CollaborationFileRequest,
  CollaborationPreview,
  CollaborationPreviewRequest,
  CollaborationRetryRequest,
  CollaborationView,
  HandoffCancelRequest,
  HandoffExecuteRequest,
  HandoffPreview,
  HandoffPreviewRequest,
} from '../../services/collaboration/types';
import type { DemoFileRequest, DemoPreview, DemoRequest } from '../../services/collaboration/demo-types';
import type { FeishuCopy } from '../../services/feishu-copy';
import { api, apiFile } from './client';
import { getWeeklyPlanWriteToken } from './weekly-plans';

const path = (id: string) => `/api/collaboration/${encodeURIComponent(id)}`;

async function request(input: object, signal: AbortSignal): Promise<RequestInit> {
  const token = await getWeeklyPlanWriteToken();
  signal.throwIfAborted();
  return {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-FMCG-Weekly-Plan-Token': token },
    body: JSON.stringify(input),
    signal,
  };
}

export const getCollaboration = (id: string, signal: AbortSignal) =>
  api<CollaborationView>(path(id), { cache: 'no-store', signal });
export const previewCollaboration = async (id: string, input: CollaborationPreviewRequest, signal: AbortSignal) =>
  api<CollaborationPreview>(`${path(id)}/preview`, await request(input, signal));
export const previewCollaborationRetry = async (id: string, input: CollaborationRetryRequest, signal: AbortSignal) =>
  api<CollaborationPreview>(`${path(id)}/retry`, await request(input, signal));
export const executeCollaboration = async (id: string, input: CollaborationExecuteRequest, signal: AbortSignal) =>
  api<CollaborationView>(`${path(id)}/execute`, await request(input, signal));
export const cancelCollaboration = async (id: string, input: CollaborationCancelRequest, signal: AbortSignal) =>
  api<CollaborationView>(`${path(id)}/cancel`, await request(input, signal));
export const editCollaboration = async (id: string, input: CollaborationEditRequest, signal: AbortSignal) =>
  api<CollaborationView>(`${path(id)}/edit`, await request(input, signal));
export const downloadCollaboration = async (id: string, input: CollaborationFileRequest, signal: AbortSignal) =>
  apiFile(`${path(id)}/file`, await request(input, signal));
export const prepareCollaborationFeishuCopy = async (
  id: string,
  input: { runId: string; kind: 'brief' | 'checklist'; revision: string },
  signal: AbortSignal,
) => api<FeishuCopy>(`${path(id)}/feishu-copy`, await request(input, signal));
export const previewDemo = async (id: string, input: DemoRequest, signal: AbortSignal) =>
  api<DemoPreview>(`${path(id)}/demo/preview`, await request(input, signal));
export const downloadDemo = async (id: string, input: DemoFileRequest, signal: AbortSignal) =>
  apiFile(`${path(id)}/demo/file`, await request(input, signal));
export const previewHandoff = async (id: string, input: HandoffPreviewRequest, signal: AbortSignal) =>
  api<HandoffPreview>(`${path(id)}/handoff/preview`, await request(input, signal));
export const executeHandoff = async (id: string, input: HandoffExecuteRequest, signal: AbortSignal) =>
  api<CollaborationView>(`${path(id)}/handoff/execute`, await request(input, signal));
export const cancelHandoff = async (id: string, input: HandoffCancelRequest, signal: AbortSignal) =>
  api<CollaborationView>(`${path(id)}/handoff/cancel`, await request(input, signal));
