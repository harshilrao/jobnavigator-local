import express from 'express';
import { once } from 'node:events';
import type { Server } from 'http';

/**
 * Local fixture ATS servers for Phase 4 testing.
 *
 * These mimic the public JSON APIs of Greenhouse, Lever, Ashby, and
 * SmartRecruiters so the scraping adapters can be tested without hitting
 * live external sites. Fixtures are NOT evidence of live provider support.
 *
 * Each fixture server listens on an ephemeral port:
 *   Greenhouse:  (GET /boards/:boardId/jobs)
 *   Lever:  (GET /postings/:company?mode=json)
 *   Ashby:  (GET /posting-api/job-board/:boardId)
 *   SmartRecruiters: (GET /companies/:companyId/jobs, GET /jobs/:id)
 */

const GREENHOUSE_JOBS = {
  jobs: [
    {
      id: 1001,
      title: 'Senior Frontend Engineer',
      absolute_url: 'https://boards.greenhouse.io/acme/jobs/1001',
      updated_at: '2026-01-15T10:00:00Z',
      location: { name: 'Toronto, ON, Canada' },
      content:
        'We are looking for a Senior Frontend Engineer to build React applications. Requirements: TypeScript, React, 5+ years experience.',
    },
    {
      id: 1002,
      title: 'Product Designer',
      absolute_url: 'https://boards.greenhouse.io/acme/jobs/1002',
      updated_at: '2026-01-14T10:00:00Z',
      location: { name: 'Remote' },
      content: null,
    },
    {
      id: 1003,
      title: 'Backend Engineer',
      absolute_url: 'https://boards.greenhouse.io/acme/jobs/1003',
      updated_at: '2026-01-13T10:00:00Z',
      location: { name: 'Vancouver, BC, Canada' },
      content:
        'Backend Engineer position. Design and implement REST APIs. Requirements: Node.js, PostgreSQL, system design.',
    },
  ],
};

const LEVER_POSTINGS = [
  {
    id: 'lever-001',
    text: 'Full Stack Developer',
    hostedUrl: 'https://jobs.lever.co/acme/lever-001',
    applyUrl: 'https://jobs.lever.co/acme/lever-001/apply',
    createdAt: 1768435200000,
    categories: { location: 'Ottawa, ON, Canada', department: 'Engineering' },
    descriptionPlain:
      'Full Stack Developer role. Build features with React and Node.js. Requirements: TypeScript, React, Node.js, 3+ years.',
  },
  {
    id: 'lever-002',
    text: 'Engineering Manager',
    hostedUrl: 'https://jobs.lever.co/acme/lever-002',
    createdAt: 1768348800000,
    categories: { location: 'Toronto, ON, Canada' },
    descriptionPlain: null,
  },
];

const ASHBY_POSTINGS = {
  jobs: [
    {
      id: 'ashby-001',
      title: 'DevOps Engineer',
      jobUrl: 'https://jobs.ashbyhq.com/acme/ashby-001',
      applyUrl: 'https://jobs.ashbyhq.com/acme/ashby-001/application',
      location: 'Montreal, QC, Canada',
      jobAddressCity: 'Montreal',
      jobAddressRegion: 'QC',
      jobAddressCountry: 'Canada',
      descriptionPlain:
        'DevOps Engineer. Manage CI/CD pipelines and infrastructure. Requirements: AWS, Docker, Kubernetes, Terraform.',
      publishedAt: '2026-01-12T10:00:00Z',
    },
    {
      id: 'ashby-002',
      title: 'Security Engineer',
      jobUrl: 'https://jobs.ashbyhq.com/acme/ashby-002',
      location: null,
      jobAddressCity: null,
      jobAddressRegion: null,
      jobAddressCountry: null,
      descriptionPlain: null,
      publishedAt: '2026-01-11T10:00:00Z',
    },
  ],
};

const SMARTRECRUITERS_JOBS = {
  content: [
    {
      id: 'sr-001',
      name: 'Data Scientist',
      company: { name: 'Acme Corp' },
      location: { city: 'Calgary', region: 'AB', countryCode: 'CA' },
      ref: 'https://www.smartrecruiters.com/Acme/sr-001',
      jobAd: {
        sections: {
          jobDescription: {
            text:
              'Data Scientist. Build ML models and analyze data. Requirements: Python, SQL, machine learning, statistics.',
          },
        },
      },
      updatedAt: '2026-01-10T10:00:00Z',
    },
    {
      id: 'sr-002',
      name: 'QA Engineer',
      company: { name: 'Acme Corp' },
      location: { city: 'Edmonton', region: 'AB', countryCode: 'CA' },
      ref: 'https://www.smartrecruiters.com/Acme/sr-002',
      jobAd: {
        sections: {
          jobDescription: null,
        },
      },
      updatedAt: '2026-01-09T10:00:00Z',
    },
  ],
};

function startGreenhouse(): Server {
  const app = express();
  app.get('/boards/:boardId/jobs', (_req, res) => {
    res.json(GREENHOUSE_JOBS);
  });
  return app.listen(0, '127.0.0.1');
}

function startLever(): Server {
  const app = express();
  app.get('/postings/:company', (_req, res) => {
    res.set('Content-Type', 'application/json');
    res.send(LEVER_POSTINGS);
  });
  return app.listen(0, '127.0.0.1');
}

function startAshby(): Server {
  const app = express();
  app.get('/posting-api/job-board/:boardId', (_req, res) => {
    res.json(ASHBY_POSTINGS);
  });
  return app.listen(0, '127.0.0.1');
}

function startSmartRecruiters(): Server {
  const app = express();
  app.get('/companies/:companyId/jobs', (_req, res) => {
    res.json(SMARTRECRUITERS_JOBS);
  });
  app.get('/jobs/:jobId', (req, res) => {
    const job = SMARTRECRUITERS_JOBS.content.find((j) => j.id === req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    res.json(job);
  });
  return app.listen(0, '127.0.0.1');
}

type FixtureSource = 'greenhouse' | 'lever' | 'ashby' | 'smartrecruiters';
export type AtsFixture = { source: FixtureSource; baseUrl: string; server: Server };

export async function startFixtureServers(): Promise<AtsFixture[]> {
  const sources = {
    greenhouse: startGreenhouse, lever: startLever, ashby: startAshby, smartrecruiters: startSmartRecruiters,
  } as const;
  return Promise.all((Object.entries(sources) as [FixtureSource, () => Server][]).map(async ([source, start]) => {
    const server = start();
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture port');
    return { source, baseUrl: `http://127.0.0.1:${address.port}`, server };
  }));
}

export async function stopFixtureServers(servers: AtsFixture[]): Promise<void> {
  await Promise.all(servers.map(({ server }) => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  })));
}
