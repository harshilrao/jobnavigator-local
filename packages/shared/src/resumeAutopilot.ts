export const autopilotLimit = 15;
export const autopilotStallLimit = 3;
export type AutopilotSection = 'summary' | 'experience' | 'projects' | 'skills';
export type AutopilotAction = 'pause' | 'resume' | 'stop';
export type AutopilotStatus = 'running' | 'paused' | 'stopped' | 'target' | 'stalled' | 'limit' | 'unscored' | 'failed';

export interface AutopilotProgress {
  id: string;
  status: AutopilotStatus;
  section: AutopilotSection;
  fieldId?: string;
  focus: string[];
  terms: string[];
  initialScore: number | null;
  score: number | null;
  history: Array<{ section: AutopilotSection; score: number; edits: number }>;
  message: string;
}
