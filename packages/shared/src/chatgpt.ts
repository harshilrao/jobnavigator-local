import { z } from 'zod';

export const planRoles = ['write', 'verify', 'letter'] as const;
export type PlanRole = typeof planRoles[number];
export const usageUrl = 'https://chatgpt.com/settings/usage';
// Empty selects the first visible model. Null leaves that task with FCC.
const model = z.string().trim().max(200).regex(/^[A-Za-z0-9._:/-]*$/).nullable();
export const planOptions = z.object({
  enabled: z.boolean(),
  // Keep the per-role preferences intact when switching back from Astra.
  astraFirst: z.boolean().optional(),
  // Absent keeps the original per-role policy. Empty uses the first visible model.
  planFirst: model.optional(),
  compact: z.boolean().optional(),
  models: z.object({ write: model, verify: model, letter: model }).strict(),
}).strict();
export type PlanOptions = z.infer<typeof planOptions>;
export const usesPlanFirst = (options?: PlanOptions) => !!options?.astraFirst || options?.planFirst != null;
export interface PlanView {
  accounts: { id: string; label: string; connected: boolean; granted: boolean }[];
  active?: string;
  options?: PlanOptions;
  paused?: string;
  pending?: boolean;
  message?: string;
  welcome?: boolean;
}
export type PlanAction =
  | { action: 'start'; id?: string }
  | { action: 'select' | 'disconnect' | 'resume' | 'welcome'; id: string }
  | { action: 'save'; id: string; options: PlanOptions };

export type PlanModel = { slug: string; display_name: string };

// Use the account's catalog order and model IDs, including versioned Astra models.
export function firstAstraModel(models: PlanModel[]) {
  return models.find(({ slug, display_name }) => /(?:^|[^a-z0-9])astra(?:$|[^a-z0-9])/i.test(slug + ' ' + display_name));
}
