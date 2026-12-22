export const autopilotLimit = 15;
export const autopilotStallLimit = 3;
export type AutopilotSection = 'summary' | 'experience' | 'projects' | 'skills';
export type AutopilotAction = 'pause' | 'resume' | 'stop';
export type AutopilotStatus = 'running' | 'paused' | 'stopped' | 'target' | 'stalled' | 'limit' | 'unscored' | 'failed';

export interface AutopilotEvent {
  at: string;
  kind: 'started' | 'scan' | 'queued' | 'request' | 'retry' | 'accepted' | 'skipped' | 'round'
    | 'paused' | 'resumed' | 'stopped' | 'finished' | 'failed';
  round?: number;
  message: string;
}

export interface AutopilotProgress {
  id: string;
  activity?: AutopilotEvent[]; // Drafts made before the activity log only have round history.
  status: AutopilotStatus;
  section: AutopilotSection;
  fieldId?: string;
  review?: boolean;
  focus: string[];
  terms: string[];
  initialScore: number | null;
  originalScore?: number | null;
  score: number | null;
  history: Array<{ section: AutopilotSection; score: number; edits: number; review?: boolean }>;
  message: string;
}
