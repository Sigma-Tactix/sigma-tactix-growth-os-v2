import { afterEach, describe, expect, it, vi } from 'vitest';
import { escapeEmailHtml, sendEmail } from './email';

describe('email helper', () => {
  const originalKey = process.env.RESEND_API_KEY;
  const originalFrom = process.env.RESEND_FROM_EMAIL;

  afterEach(() => {
    if (originalKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalKey;
    if (originalFrom === undefined) delete process.env.RESEND_FROM_EMAIL;
    else process.env.RESEND_FROM_EMAIL = originalFrom;
    vi.restoreAllMocks();
  });

  it('escapes HTML meta-characters safely', () => {
    expect(escapeEmailHtml('<script>"test" & \'x\'</script>')).toBe(
      '&lt;script&gt;&quot;test&quot; &amp; &#39;x&#39;&lt;/script&gt;',
    );
  });

  it('returns mock failure details when RESEND_API_KEY is unset', async () => {
    delete process.env.RESEND_API_KEY;
    const result = await sendEmail({
      to: 'client@example.com',
      subject: 'Hello',
      html: '<p>Hi</p>',
    });
    expect(result).toMatchObject({
      sent: false,
      provider: 'mock',
    });
    expect(result.error).toContain('RESEND_API_KEY');
  });

  it('posts to Resend with reply_to and fromName when configured', async () => {
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.RESEND_FROM_EMAIL = 'Growth OS <noreply@sigmatactix.com>';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ id: 're_msg_42' }), { status: 200 }),
    );

    const result = await sendEmail({
      to: 'client@example.com',
      subject: 'Growth Brief',
      html: '<p>Brief</p>',
      replyTo: 'sdr@sigmatactix.com',
      fromName: 'Liam Sterling',
    });

    expect(result).toEqual({ sent: true, provider: 'resend', id: 're_msg_42' });
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.resend.com/emails',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"from":"Liam Sterling <noreply@sigmatactix.com>"'),
      }),
    );
  });
});
