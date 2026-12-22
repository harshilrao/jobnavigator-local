import { z } from 'zod';

export const planRoles = ['write', 'verify', 'letter'] as const;
export type PlanRole = typeof planRoles[number];
export const usageUrl = 'https://chatgpt.com/settings/usage';
// Empty selects the first visible model. Null leaves that task with FCC.
const model = z.string().trim().max(200).regex(/^[A-Za-z0-9._:/-]*$/).nullable();
export const planOptions = z.object({
  enabled: z.boolean(),
  models: z.object({ write: model, verify: model, letter: model }).strict(),
}).strict();
export type PlanOptions = z.infer<typeof planOptions>;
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
