export const maintenanceActions = ['refresh', 'legacy', 'archive', 'version'] as const;
export type MaintenanceAction = typeof maintenanceActions[number];

export type MaintenancePreview = {
  revision: string;
  versions: { keywords: number; scoring: number };
  stats: {
    jobs: number; saved: number; withoutDescription: number; resumes: number;
    applications: number; documents: number; reports: number; archived: number;
  };
  counts: Record<MaintenanceAction, number>;
  duplicates: { id: string; title: string; source: string }[][];
  examples: { title: string; before: string[]; after: string[] }[];
};

export type MaintenanceResult = { jobsUpdated: number; reportsUpdated: number; skipped: number };
