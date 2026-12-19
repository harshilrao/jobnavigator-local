import { Types } from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractDerivedFields, workArrangementFor } from '../src/modules/jobs/job-description';
import { Company, Job } from '../src/modules/jobs/job.model';
import { upsertJobFromRaw } from '../src/modules/scraping/scrape.service';

const posting = [
  'Location: Toronto (Hybrid / Remote)',
  'What you will do',
  '• Develop Lightning Web Components and integrate REST and SOAP APIs.',
  '• Deploy with DevOps tools.',
  'What you bring',
  '• 3+ years of hands-on Salesforce development',
  '• Apex, LWC, SOQL and Flow skills',
  '• Experience with integrations',
  '• Authorization to work in Canada',
  'Nice to have',
  '• Sales Cloud, Service Cloud or Experience Cloud',
  '• Data Cloud or CPQ',
  '• Git, Copado or Gearset',
  'Pay: $100.00-$50,000.00 per year',
  'Work Location: Remote',
].join('\n');

describe('job description fields', () => {
  it('recognizes Salesforce technologies, merges aliases and isolates the required section', () => {
    const fields = extractDerivedFields(posting);
    expect(fields.derivedSkills).toEqual([
      'apex', 'copado', 'cpq', 'data cloud', 'devops', 'experience cloud', 'flow', 'gearset',
      'git', 'lightning web components', 'rest', 'sales cloud', 'salesforce', 'service cloud', 'soap api', 'soql',
    ]);
    expect(fields.derivedRequirements).toEqual([
      '3+ years of hands-on Salesforce development', 'Apex, LWC, SOQL and Flow skills',
      'Experience with integrations', 'Authorization to work in Canada',
    ]);
    expect(fields.derivedExperienceYears).toBe('3+ years');
    expect(fields.derivedEducation).toBeUndefined();
  });

  it('uses skills beyond software and avoids unrelated or negated words', () => {
    const fields = extractDerivedFields('Bookkeeping and accounts payable. No experience with Java.\n'
      + 'Tools: LedgerPro, Excel\nManage cash flow with the rest of the team.');
    expect(fields.derivedSkills).toEqual(['accounts payable', 'bookkeeping', 'excel', 'ledgerpro']);
    expect(extractDerivedFields('Maintain Node.js services.').derivedSkills).toEqual(['node.js']);
  });

  it('uses explicit work location, board metadata and location labels without guessing from benefits', () => {
    expect(workArrangementFor({ description: posting, isRemote: false, workArrangement: 'hybrid' })).toBe('remote');
    expect(workArrangementFor({ description: 'Work Location: In person' })).toBe('onsite');
    expect(workArrangementFor({ description: 'Location: Toronto (Hybrid / Remote)' })).toBe('hybrid');
    expect(workArrangementFor({ isRemote: true })).toBe('remote');
    expect(workArrangementFor({ workArrangement: 'hybrid' })).toBe('hybrid');
    expect(workArrangementFor({ title: 'Engineer - On-site' })).toBe('onsite');
    expect(workArrangementFor({ title: 'Remote sensing analyst', description: 'No remote work.', isRemote: false })).toBeUndefined();
  });
});

describe('repeat job board searches', () => {
  const ownerId = new Types.ObjectId();
  const companyId = new Types.ObjectId();
  const listing = {
    sourceJobId: 'in-example', url: 'https://ca.indeed.com/viewjob?jk=example',
    title: 'Salesforce Developer', company: 'Example Inc.', location: 'Toronto, ON',
    description: posting, descriptionStatus: 'complete' as const,
    salary: { min: 100, max: 50000, currency: 'CAD', period: 'year' as const },
  };
  const flat = posting.replace(/\n(• )?/g, ' ');
  const previous = {
    _id: new Types.ObjectId(), ownerId, companyId, title: listing.title,
    provenance: { source: 'indeed', retrievalMethod: 'scrape', originalUrl: listing.url },
    savedState: 'saved', descriptionStatus: 'complete', description: flat,
    location: { city: listing.location, remoteType: 'unspecified' }, remoteType: 'unspecified',
    derivedSkills: ['rest'], updatedAt: new Date(),
  };

  // Keep schema casting, validation and change tracking, without opening a database.
  function mockCollections(record: object | null) {
    vi.spyOn(Job.collection, 'findOne').mockResolvedValue(record);
    vi.spyOn(Company.collection, 'findOneAndUpdate').mockResolvedValue({ _id: companyId, name: listing.company });
    const create = vi.spyOn(Job.collection, 'insertOne').mockResolvedValue({ acknowledged: true, insertedId: previous._id });
    const update = vi.spyOn(Job.collection, 'updateOne').mockResolvedValue({
      acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0, upsertedId: null,
    });
    return { create, update };
  }
  afterEach(() => vi.restoreAllMocks());

  it('saves consistent work fields and the original pay on first import', async () => {
    const { create } = mockCollections(null);
    const result = await upsertJobFromRaw(ownerId.toString(), listing, 'indeed');
    expect(result.saved).toBe(true);
    expect(create.mock.calls[0][0]).toMatchObject({
      companyId, salary: listing.salary, remoteType: 'remote', workArrangement: 'remote',
      location: { city: 'Toronto, ON', remoteType: 'remote' }, description: posting,
    });
  });

  it('restores formatting and refreshes metadata in place, guarded against concurrent edits', async () => {
    const { update, create } = mockCollections({ ...previous, companyId: new Types.ObjectId() });
    const result = await upsertJobFromRaw(ownerId.toString(), listing, 'indeed');
    expect(result).toEqual({ saved: false, jobId: previous._id.toString(), skippedReason: 'duplicate' });
    expect(create).not.toHaveBeenCalled();
    const [filter, patch] = update.mock.calls[0];
    expect(filter).toMatchObject({ ownerId, _id: previous._id, updatedAt: previous.updatedAt });
    expect(patch).toMatchObject({ $set: {
      description: posting, companyId, 'location.remoteType': 'remote', workArrangement: 'remote',
      remoteType: 'remote', derivedSkills: expect.arrayContaining(['salesforce', 'apex']),
    } });
    expect(patch).not.toHaveProperty('$set.savedState');
  });

  it.each([
    { description: 'An older, different complete description.' },
    { description: flat, descriptionEdited: true },
  ])('preserves different complete and user-edited descriptions', async fields => {
    const { update } = mockCollections({ ...previous, ...fields });
    await upsertJobFromRaw(ownerId.toString(), listing, 'indeed');
    expect(update.mock.calls[0][1]).not.toHaveProperty('$set.description');
  });

  it('does not downgrade a complete description when only a snippet is returned', async () => {
    const { update } = mockCollections(previous);
    await upsertJobFromRaw(ownerId.toString(), {
      ...listing, description: 'Short preview…', descriptionStatus: 'partial',
    }, 'indeed');
    expect(update.mock.calls[0][1]).not.toHaveProperty('$set.description');
    expect(update.mock.calls[0][1]).not.toHaveProperty('$set.descriptionStatus');
  });

  it('leaves an already refreshed job unchanged on the next identical search', async () => {
    const { update } = mockCollections({
      ...previous, description: posting, ...extractDerivedFields(posting),
      workArrangement: 'remote', remoteType: 'remote', location: { ...previous.location, remoteType: 'remote' },
    });
    const result = await upsertJobFromRaw(ownerId.toString(), listing, 'indeed');
    expect(result.jobId).toBe(previous._id.toString());
    expect(update).not.toHaveBeenCalled();
  });
});
