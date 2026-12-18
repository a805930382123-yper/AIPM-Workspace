import { api } from './client';
import { getWeeklyPlanWriteToken } from './weekly-plans';
import type {
  BlueprintDetail,
  BlueprintVerificationConfirmation,
  BlueprintVerificationCreate,
  BlueprintVerificationDecisionInput,
} from '../../services/product-blueprints/types';

async function writeVerification(
  id: string,
  path: '' | '/confirm' | '/decision',
  input: BlueprintVerificationCreate | BlueprintVerificationConfirmation | BlueprintVerificationDecisionInput,
) {
  const token = await getWeeklyPlanWriteToken();
  return api<BlueprintDetail>(`/api/product-blueprints/${encodeURIComponent(id)}/verifications${path}`, {
    method: 'POST',
    headers: { 'X-FMCG-Weekly-Plan-Token': token },
    body: JSON.stringify(input),
  });
}

export const createVerification = (id: string, input: BlueprintVerificationCreate) => writeVerification(id, '', input);
export async function verificationQuotes(id: string, workItemId: string) {
  const token = await getWeeklyPlanWriteToken();
  return api<{ items: { rawId: string; quote: string }[] }>(
    `/api/product-blueprints/${encodeURIComponent(id)}/verifications/${encodeURIComponent(workItemId)}/quotes`,
    {
      headers: { 'X-FMCG-Weekly-Plan-Token': token },
    },
  );
}
export const confirmVerification = (id: string, input: BlueprintVerificationConfirmation) =>
  writeVerification(id, '/confirm', input);
export const recordVerificationDecision = (id: string, input: BlueprintVerificationDecisionInput) =>
  writeVerification(id, '/decision', input);
