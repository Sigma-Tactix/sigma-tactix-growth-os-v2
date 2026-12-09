import { Router, type Request, type Response, type RequestHandler } from 'express';
import { z } from 'zod';
import { escapeEmailHtml, type SendEmailInput, type SendEmailResult } from '../../lib/email.js';

export interface OutreachLeadRecord {
  id: string;
  notes?: string;
  stage?: string;
}

export interface AgentMailboxRecord {
  agentId: string;
  codename: string;
  assignedEmail: string;
  senderDisplayName: string;
  senderTitle: string;
  transportType: string;
  smtpHost?: string;
  smtpPort?: number;
  dailySendLimit: number;
  currentSentToday: number;
  status: string;
  deliverabilityScore: number;
  [key: string]: unknown;
}

export interface BrandEmailThemeRecord {
  companyName: string;
  companyDomain: string;
  primaryAccentColor: string;
  supportEmail: string;
  [key: string]: unknown;
}

export interface OutreachRouterDeps {
  requireAuth: RequestHandler;
  sendLimiter: RequestHandler;
  sendEmail: (input: SendEmailInput) => Promise<SendEmailResult>;
  getMailboxes: () => AgentMailboxRecord[];
  setMailboxes: (mailboxes: AgentMailboxRecord[]) => void;
  getBrandTheme: () => BrandEmailThemeRecord;
  setBrandTheme: (theme: BrandEmailThemeRecord) => void;
  findLeadById: (leadId: string) => OutreachLeadRecord | undefined;
}

const testSendSchema = z.object({
  agentId: z.string().optional(),
  recipient: z.string().email(),
  assignedEmail: z.string().email().optional(),
  senderDisplayName: z.string().max(120).optional(),
  transportType: z.string().max(40).optional(),
});

const outreachSendSchema = z.object({
  leadId: z.string().optional(),
  leadEmail: z.string().email(),
  leadName: z.string().max(120).optional(),
  leadCompany: z.string().max(160).optional(),
  agentId: z.string().optional(),
  assignedEmail: z.string().email().optional(),
  senderDisplayName: z.string().max(120).optional(),
  subject: z.string().min(1).max(240),
  bodyText: z.string().max(10_000).optional(),
  documentTitle: z.string().max(240).optional(),
  documentContent: z.string().max(50_000).optional(),
});

function buildTestEmailHtml(params: {
  assignedEmail: string;
  senderDisplayName: string;
  transportType: string;
  brand: BrandEmailThemeRecord;
}): string {
  const company = escapeEmailHtml(params.brand.companyName || 'Sigma Tactix');
  const sender = escapeEmailHtml(params.senderDisplayName || params.assignedEmail);
  const replyAddr = escapeEmailHtml(params.assignedEmail);
  const transport = escapeEmailHtml(params.transportType || 'RESEND');

  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e5e7eb; border-radius: 12px;">
      <p style="font-size: 12px; text-transform: uppercase; letter-spacing: 0.08em; color: #f59e0b; font-weight: 700; margin: 0 0 8px;">${company} Mailbox Verification</p>
      <h2 style="margin: 0 0 12px; color: #111827;">Live Delivery Test Confirmed</h2>
      <p style="color: #374151; line-height: 1.6;">This message confirms live outbound email delivery for <strong>${sender}</strong> (${replyAddr}) configured via <strong>${transport}</strong>.</p>
      <p style="color: #6b7280; font-size: 12px; margin-top: 24px;">Sent from ${company} Growth OS.</p>
    </div>
  `.trim();
}

function buildOutreachEmailHtml(params: {
  subject: string;
  bodyText: string;
  senderDisplayName: string;
  assignedEmail: string;
  documentTitle?: string;
  documentContent?: string;
  brand: BrandEmailThemeRecord;
}): string {
  const company = escapeEmailHtml(params.brand.companyName || 'Sigma Tactix');
  const safeBody = escapeEmailHtml(params.bodyText)
    .split(/\n{2,}/)
    .map(p => `<p style="margin: 0 0 14px; color: #1f2937; line-height: 1.65;">${p.replace(/\n/g, '<br/>')}</p>`)
    .join('');

  const safeDocSection = params.documentContent
    ? `<div style="margin-top: 20px; padding: 16px; background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px;">
        <p style="margin: 0 0 8px; font-weight: 700; color: #111827;">${escapeEmailHtml(params.documentTitle || params.subject)}</p>
        <pre style="margin: 0; white-space: pre-wrap; font-family: inherit; font-size: 13px; color: #374151; line-height: 1.55;">${escapeEmailHtml(params.documentContent)}</pre>
      </div>`
    : '';

  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 640px; margin: 0 auto; padding: 24px;">
      ${safeBody}
      ${safeDocSection}
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0 16px;" />
      <p style="margin: 0; font-size: 12px; color: #6b7280;">
        ${escapeEmailHtml(params.senderDisplayName)} &bull; ${escapeEmailHtml(params.assignedEmail)} &bull; ${company}
      </p>
    </div>
  `.trim();
}

async function dispatchOrError(
  sendEmail: (input: SendEmailInput) => Promise<SendEmailResult>,
  res: Response,
  input: SendEmailInput,
): Promise<SendEmailResult | null> {
  const result = await sendEmail(input);
  if (result.provider === 'mock') {
    res.status(503).json({
      success: false,
      configured: false,
      provider: 'mock',
      error: result.error || 'Email delivery unavailable: RESEND_API_KEY is not configured on the server.',
    });
    return null;
  }
  if (!result.sent) {
    res.status(502).json({
      success: false,
      configured: true,
      provider: result.provider,
      error: result.error || 'Upstream email provider rejected the delivery request.',
    });
    return null;
  }
  return result;
}

/** Create authenticated agent-mailbox and outreach dispatch routes. */
export function createOutreachRouter(deps: OutreachRouterDeps): Router {
  const router = Router();

  router.get(['/admin/agent-mailboxes', '/workspace/agent-mailboxes'], deps.requireAuth, (_req: Request, res: Response) => {
    res.json({
      success: true,
      mailboxes: deps.getMailboxes(),
      theme: deps.getBrandTheme(),
    });
  });

  router.post(['/admin/agent-mailboxes/save', '/workspace/agent-mailboxes/save'], deps.requireAuth, (req: Request, res: Response) => {
    const { mailboxes, theme } = req.body || {};
    if (Array.isArray(mailboxes)) {
      deps.setMailboxes(mailboxes);
    }
    if (theme && typeof theme === 'object') {
      deps.setBrandTheme({ ...deps.getBrandTheme(), ...theme });
    }
    res.json({ success: true, message: 'Agent mailbox configurations updated.' });
  });

  router.post(
    ['/admin/agent-mailboxes/test-send', '/workspace/agent-mailboxes/test-send'],
    deps.requireAuth,
    deps.sendLimiter,
    async (req: Request, res: Response) => {
      const parsed = testSendSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid recipient email is required.' });
        return;
      }

      const { recipient, assignedEmail = 'onboarding@sigmatactix.com', senderDisplayName = 'Sigma Tactix Growth OS', transportType = 'RESEND' } = parsed.data;
      const brand = deps.getBrandTheme();
      const result = await dispatchOrError(deps.sendEmail, res, {
        to: recipient,
        subject: `${brand.companyName || 'Sigma Tactix'} Mailbox Verification (${assignedEmail})`,
        html: buildTestEmailHtml({ assignedEmail, senderDisplayName, transportType, brand }),
        replyTo: assignedEmail,
        fromName: senderDisplayName,
      });
      if (!result) return;

      res.json({
        success: true,
        provider: result.provider,
        id: result.id,
        message: `Live test email sent to ${recipient} via Resend (id: ${result.id || 'accepted'}).`,
      });
    },
  );

  router.post(
    ['/outreach/send-email', '/workspace/outreach/send-email'],
    deps.requireAuth,
    deps.sendLimiter,
    async (req: Request, res: Response) => {
      const parsed = outreachSendSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid recipient email and subject are required.' });
        return;
      }

      const {
        leadId,
        leadEmail,
        leadName,
        assignedEmail = 'onboarding@sigmatactix.com',
        senderDisplayName = 'Sigma Tactix Growth OS',
        subject,
        bodyText,
        documentTitle,
        documentContent,
      } = parsed.data;

      const brand = deps.getBrandTheme();
      const defaultIntro = `Hi ${(leadName || 'there').split(' ')[0]},\n\nPlease find the ${documentTitle || 'deal package'} prepared for your review.`;
      const result = await dispatchOrError(deps.sendEmail, res, {
        to: leadEmail,
        subject,
        html: buildOutreachEmailHtml({
          subject,
          bodyText: bodyText || defaultIntro,
          senderDisplayName,
          assignedEmail,
          documentTitle,
          documentContent,
          brand,
        }),
        text: bodyText || defaultIntro,
        replyTo: assignedEmail,
        fromName: senderDisplayName,
      });
      if (!result) return;

      const lead = leadId ? deps.findLeadById(leadId) : undefined;
      if (lead) {
        lead.notes = `${lead.notes || ''}\n[DISPATCH]: Sent "${documentTitle || subject}" via ${assignedEmail} (${senderDisplayName}).`.trim();
        if (lead.stage === 'ENRICHED' || lead.stage === 'NEW_INBOUND') {
          lead.stage = 'OUTREACH_QUEUED';
        }
      }

      res.json({
        success: true,
        provider: result.provider,
        id: result.id,
        message: `Deal package delivered to ${leadEmail} via Resend.`,
        lead,
      });
    },
  );

  return router;
}
