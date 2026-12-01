import { api } from './client';
import { getWeeklyPlanWriteToken } from './weekly-plans';
import type {
  BlueprintDetail,
  BlueprintVerificationConfirmation,
  BlueprintVerificationCreate,
} from '../../services/product-blueprints/types';

async function writeVerification(
  id: string,
  path: '' | '/confirm',
  input: BlueprintVerificationCreate | BlueprintVerificationConfirmation,
) {
  const token = await getWeeklyPlanWriteToken();
  return api<BlueprintDetail>(`/api/product-blueprints/${encodeURIComponent(id)}/verifications${path}`, {
    method: 'POST',
    headers: { 'X-FMCG-Weekly-Plan-Token': token },
    body: JSON.stringify(input),
  });
}

export const createVerification = (id: string, input: BlueprintVerificationCreate) => writeVerification(id, '', input);
export const confirmVerification = (id: string, input: BlueprintVerificationConfirmation) =>
  writeVerification(id, '/confirm', input);
