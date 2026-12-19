import { chromium, type Browser } from 'playwright';
import type { ApplicationAssistView, ApplicationContact } from '@jobnavigator/shared';
import { getPersona } from '../persona/persona.service';
import { ApplicationError, getApplicationWorkspace } from './application.service';
import { prepareApplicationForm } from './application-form';

const duration = 20 * 60_000;
type PreparedForm = Awaited<ReturnType<typeof prepareApplicationForm>>;
type Session = {
  jobId: string;
  browser?: Browser;
  form?: PreparedForm;
  timer?: ReturnType<typeof setTimeout>;
  state: ApplicationAssistView['state'];
};
const sessions = new Map<string, Session>();

function view(session?: Session): ApplicationAssistView {
  return {
    state: session?.state ?? 'closed',
    filled: session?.form?.filled ?? [],
    skipped: session?.form?.skipped ?? [],
  };
}

function sessionFor(ownerId: string, jobId: string) {
  const session = sessions.get(ownerId);
  return session?.jobId === jobId ? session : undefined;
}

async function close(ownerId: string, session: Session) {
  session.state = 'closed';
  clearTimeout(session.timer);
  const browser = session.browser;
  session.browser = undefined;
  await browser?.close().catch(() => undefined);
  if (sessions.get(ownerId) === session) sessions.delete(ownerId);
}

export async function startApplicationAssist(ownerId: string, jobId: string, contact: ApplicationContact) {
  const existing = sessions.get(ownerId);
  if (existing?.jobId === jobId && existing.form && existing.state !== 'closed') return view(existing);
  if (existing || sessions.size >= 3) throw new ApplicationError('Close the active assisted browser before starting another.', 409);
  const session: Session = { jobId, state: 'closed' };
  sessions.set(ownerId, session);
  try {
    const [workspace, profile] = await Promise.all([getApplicationWorkspace(ownerId, jobId), getPersona(ownerId)]);
    if (workspace.application?.status !== 'ready_for_review' || !workspace.assistUrl) {
      throw new ApplicationError('Save the draft as Ready for review and use a supported employer form.', 409);
    }
    const matches = [profile, workspace.resumeContact].some(source => source && Object.entries(contact)
      .every(([field, value]) => source[field as keyof ApplicationContact]?.trim() === value));
    if (!matches) {
      throw new ApplicationError('Your saved details changed. Reload the application before starting.', 409);
    }
    if (sessions.get(ownerId) !== session) throw new ApplicationError('Assisted browser was cancelled.', 409);
    session.browser = await chromium.launch({
      headless: false,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
      timeout: 10000,
    });
    if (sessions.get(ownerId) !== session) throw new ApplicationError('Assisted browser was cancelled.', 409);
    session.form = await prepareApplicationForm(session.browser, workspace.assistUrl, contact);
    session.state = 'review';
    session.browser.once('disconnected', () => { void close(ownerId, session); });
    session.form.page.once('close', () => { void close(ownerId, session); });
    session.timer = setTimeout(() => { void close(ownerId, session); }, duration);
    session.timer.unref();
    return view(session);
  } catch (error) {
    await close(ownerId, session);
    if (error instanceof ApplicationError) throw error;
    throw new ApplicationError('The assisted form could not be prepared. Open the posting and complete it in your browser.', 422);
  }
}

export function getApplicationAssist(ownerId: string, jobId: string) {
  return view(sessionFor(ownerId, jobId));
}

export async function continueApplicationAssist(ownerId: string, jobId: string) {
  const session = sessionFor(ownerId, jobId);
  if (!session?.form || session.state === 'closed') throw new ApplicationError('The assisted browser is closed.', 409);
  if (session.state === 'manual') return view(session);
  try {
    await session.form.continueManually();
    session.state = 'manual';
    return view(session);
  } catch {
    await close(ownerId, session);
    throw new ApplicationError('The form changed or closed. Open the posting to continue manually.', 409);
  }
}

export async function stopApplicationAssist(ownerId: string, jobId: string) {
  const session = sessionFor(ownerId, jobId);
  if (session) await close(ownerId, session);
  return view();
}
