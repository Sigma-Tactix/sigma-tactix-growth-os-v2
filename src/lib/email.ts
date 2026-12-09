// Thin Resend wrapper — same "real call if key present, log + return a mock
// result otherwise" pattern used for every Gemini call in server.ts, so
// intake/invite flows work end-to-end in dev without a provider key and
// activate for real the moment RESEND_API_KEY is set.

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  fromName?: string;
}

export interface SendEmailResult {
  sent: boolean;
  provider: "resend" | "mock";
  id?: string;
  error?: string;
  statusCode?: number;
}

/** Escape plain text before embedding it inside HTML email markup. */
export function escapeEmailHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatFromHeader(defaultFrom: string, fromName?: string): string {
  const cleanName = fromName?.replace(/[\r\n<>"]/g, "").trim();
  if (!cleanName) return defaultFrom;
  const emailMatch = defaultFrom.match(/<([^>]+)>/);
  const emailAddress = emailMatch ? emailMatch[1].trim() : defaultFrom.trim();
  return `${cleanName} <${emailAddress}>`;
}

export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  const apiKey = process.env.RESEND_API_KEY;
  const defaultFrom = process.env.RESEND_FROM_EMAIL || "Growth OS <onboarding@sigmatactix.com>";
  const from = formatFromHeader(defaultFrom, input.fromName);

  if (!apiKey) {
    console.warn(`[email:mock] RESEND_API_KEY not set — logging instead of sending to ${input.to}`);
    console.log(`[email:mock] Subject: ${input.subject}\n${input.html}`);
    return {
      sent: false,
      provider: "mock",
      error: "RESEND_API_KEY is not configured on the server.",
    };
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: input.to,
        subject: input.subject,
        html: input.html,
        ...(input.text ? { text: input.text } : {}),
        ...(input.replyTo ? { reply_to: input.replyTo } : {}),
      }),
    });
    if (!res.ok) {
      const body = await res.text();
      console.error(`Resend send failed (${res.status}): ${body}`);
      return {
        sent: false,
        provider: "resend",
        statusCode: res.status,
        error: body || `Resend returned HTTP ${res.status}`,
      };
    }
    const data = (await res.json()) as { id?: string };
    return { sent: true, provider: "resend", id: data.id };
  } catch (err) {
    console.error("Resend send threw:", err);
    return {
      sent: false,
      provider: "resend",
      error: err instanceof Error ? err.message : "Network error while sending email",
    };
  }
}
