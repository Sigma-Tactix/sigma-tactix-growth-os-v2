import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import { createOutreachRouter } from './outreachRoutes.js';

async function withServer(router: express.Router, fn: (baseUrl: string) => Promise<void>) {
  const app = express();
  app.use(express.json());
  app.use('/api', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to bind test server');
  try {
    await fn(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
  }
}

describe('Outreach email & mailbox routes', () => {
  const makeDeps = (overrides: Partial<Parameters<typeof createOutreachRouter>[0]> = {}) => {
    const leads = [{ id: 'lead-1', notes: '', stage: 'NEW_INBOUND' }];
    let mailboxes = [{
      agentId: 'agent-outreach',
      codename: 'HERMES-07',
      assignedEmail: 'sdr@sigmatactix.com',
      senderDisplayName: 'Liam Sterling',
      senderTitle: 'SDR',
      transportType: 'RESEND',
      dailySendLimit: 45,
      currentSentToday: 0,
      status: 'ACTIVE',
      deliverabilityScore: 99,
    }];
    let theme = {
      companyName: 'Sigma Tactix',
      companyDomain: 'sigmatactix.com',
      primaryAccentColor: '#F59E0B',
      supportEmail: 'advisory@sigmatactix.com',
    };
    return {
      leads,
      deps: {
        requireAuth: (_req, _res, next) => next(),
        sendLimiter: (_req, _res, next) => next(),
        sendEmail: vi.fn(async () => ({ sent: true, provider: 'resend' as const, id: 'email_123' })),
        getMailboxes: () => mailboxes,
        setMailboxes: (nextMailboxes: typeof mailboxes) => { mailboxes = nextMailboxes; },
        getBrandTheme: () => theme,
        setBrandTheme: (nextTheme: typeof theme) => { theme = nextTheme; },
        findLeadById: (id: string) => leads.find(l => l.id === id),
        ...overrides,
      },
    };
  };

  it('rejects unauthenticated requests when requireAuth blocks', async () => {
    const { deps } = makeDeps({
      requireAuth: (_req, res) => {
        res.status(401).json({ error: 'Unauthorized' });
      },
    });
    await withServer(createOutreachRouter(deps), async baseUrl => {
      const res = await fetch(`${baseUrl}/api/outreach/send-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ leadEmail: 'client@example.com', subject: 'Hello' }),
      });
      expect(res.status).toBe(401);
      expect(deps.sendEmail).not.toHaveBeenCalled();
    });
  });

  it('returns 503 honestly when RESEND_API_KEY is not configured', async () => {
    const { deps, leads } = makeDeps({
      sendEmail: vi.fn(async () => ({
        sent: false,
        provider: 'mock' as const,
        error: 'RESEND_API_KEY is not configured on the server.',
      })),
    });
    await withServer(createOutreachRouter(deps), async baseUrl => {
      const res = await fetch(`${baseUrl}/api/outreach/send-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ leadId: 'lead-1', leadEmail: 'client@example.com', subject: 'Proposal' }),
      });
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.configured).toBe(false);
      expect(leads[0].stage).toBe('NEW_INBOUND');
    });
  });

  it('delivers outreach email via Resend and advances lead stage when sent', async () => {
    const { deps, leads } = makeDeps();
    await withServer(createOutreachRouter(deps), async baseUrl => {
      const res = await fetch(`${baseUrl}/api/outreach/send-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leadId: 'lead-1',
          leadEmail: 'client@example.com',
          leadName: 'Sam Lee',
          assignedEmail: 'sdr@sigmatactix.com',
          senderDisplayName: 'Liam Sterling',
          subject: 'Growth Plan',
          bodyText: 'Hello <script>alert(1)</script>',
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.id).toBe('email_123');
      expect(leads[0].stage).toBe('OUTREACH_QUEUED');
      expect(deps.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'client@example.com',
          replyTo: 'sdr@sigmatactix.com',
          html: expect.stringContaining('&lt;script&gt;alert(1)&lt;/script&gt;'),
        }),
      );
    });
  });

  it('test-send returns 502 on upstream provider failure instead of faking SMTP 250 OK', async () => {
    const { deps } = makeDeps({
      sendEmail: vi.fn(async () => ({
        sent: false,
        provider: 'resend' as const,
        statusCode: 403,
        error: 'Domain not verified',
      })),
    });
    await withServer(createOutreachRouter(deps), async baseUrl => {
      const res = await fetch(`${baseUrl}/api/admin/agent-mailboxes/test-send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient: 'owner@sigmatactix.com' }),
      });
      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toContain('Domain not verified');
    });
  });
});
