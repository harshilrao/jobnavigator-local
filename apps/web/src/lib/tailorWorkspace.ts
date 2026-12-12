function lastJobKey(userId: string): string {
  return `jn_tailor_last_job:${userId}`;
}

export function rememberTailorJob(userId: string, jobId: string): void {
  try {
    sessionStorage.setItem(lastJobKey(userId), jobId);
  } catch {
    // Tailoring still works when browser storage is unavailable.
  }
}

export function lastTailorPath(userId: string): string | null {
  try {
    const jobId = sessionStorage.getItem(lastJobKey(userId));
    return jobId ? `/jobs/${encodeURIComponent(jobId)}/tailor` : null;
  } catch {
    return null;
  }
}
