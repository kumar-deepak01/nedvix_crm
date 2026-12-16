export interface BrevoSendResult {
  ok: boolean;
  messageId?: string;
  error?: string;
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getBrevoConfig(): {
  apiKey: string;
  senderEmail: string;
  senderName: string;
} {
  const apiKey = process.env.BREVO_API_KEY?.trim();
  const senderEmail = process.env.BREVO_SENDER_EMAIL?.trim();
  const senderName =
    process.env.BREVO_SENDER_NAME?.trim() || "NEDVIXCRM Security";

  if (!apiKey || !senderEmail) {
    throw new Error(
      "Brevo transactional email is not configured (BREVO_API_KEY and BREVO_SENDER_EMAIL are required).",
    );
  }

  return { apiKey, senderEmail, senderName };
}

async function sendBrevoTransactionalEmail(params: {
  toEmail: string;
  toName: string;
  subject: string;
  htmlContent: string;
  textContent: string;
}): Promise<BrevoSendResult> {
  let config: ReturnType<typeof getBrevoConfig>;
  try {
    config = getBrevoConfig();
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Brevo not configured",
    };
  }

  try {
    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "api-key": config.apiKey,
      },
      body: JSON.stringify({
        sender: {
          name: config.senderName,
          email: config.senderEmail,
        },
        to: [{ email: params.toEmail, name: params.toName }],
        subject: params.subject,
        htmlContent: params.htmlContent,
        textContent: params.textContent,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      return {
        ok: false,
        error: `Brevo API error (${res.status}): ${errText.slice(0, 200)}`,
      };
    }

    const body = (await res.json().catch(() => null)) as {
      messageId?: string;
    } | null;

    return { ok: true, messageId: body?.messageId };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Brevo request failed",
    };
  }
}

export async function sendSuperAdminOtpEmail(params: {
  toEmail: string;
  displayName: string;
  otp: string;
}): Promise<BrevoSendResult> {
  const safeName = escapeHtml(params.displayName || "Platform Administrator");
  const safeOtp = escapeHtml(params.otp);
  const subject = "NEDVIXCRM Super Admin — Password Reset Verification Code";

  const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111827;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:540px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;">
    <tr>
      <td style="background:#111827;padding:20px 24px;border-bottom:4px solid #f59e0b;">
        <span style="font-size:18px;font-weight:800;letter-spacing:0.02em;color:#ffffff;">NEDVIX<span style="color:#f59e0b;">CRM</span></span>
        <span style="display:block;margin-top:4px;font-size:12px;color:#d1d5db;">Control Center Security</span>
      </td>
    </tr>
    <tr>
      <td style="padding:28px 24px;">
        <p style="margin:0 0 12px;font-size:15px;">Hello <strong>${safeName}</strong>,</p>
        <p style="margin:0 0 20px;font-size:14px;line-height:1.5;color:#374151;">
          Use the 6-digit verification code below to authorize your NEDVIXCRM Super Admin password reset:
        </p>
        <div style="margin:0 0 20px;padding:18px;background:#fffbeb;border:2px solid #f59e0b;border-radius:10px;text-align:center;">
          <span style="font-family:'Courier New',monospace;font-size:32px;font-weight:800;letter-spacing:0.35em;color:#111827;">${safeOtp}</span>
        </div>
        <p style="margin:0 0 12px;font-size:13px;font-weight:600;color:#111827;">
          This code expires in 5 minutes and can only be used once.
        </p>
        <div style="margin-top:18px;padding:12px 14px;background:#fef2f2;border-left:4px solid #ef4444;border-radius:6px;font-size:12px;line-height:1.5;color:#7f1d1d;">
          <strong>Security Warning:</strong> Never share this verification code with anyone. NEDVIXCRM staff will never ask for this code. If you did not request a Super Admin password reset, ignore this email and review your Control Center audit logs immediately.
        </div>
      </td>
    </tr>
    <tr>
      <td style="padding:16px 24px;background:#f9fafb;border-top:1px solid #e5e7eb;font-size:11px;color:#6b7280;text-align:center;">
        NEDVIX Ventures · NEDVIXCRM Smart CRM &amp; Business Automation Platform
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textContent = [
    `NEDVIXCRM Control Center — Password Reset Verification Code`,
    ``,
    `Hello ${params.displayName || "Platform Administrator"},`,
    ``,
    `Your 6-digit Super Admin verification code is: ${params.otp}`,
    `This code expires in 5 minutes and can only be used once.`,
    ``,
    `Security Warning: Never share this code with anyone. If you did not request this reset, review your Control Center audit logs immediately.`,
    ``,
    `NEDVIX Ventures`,
  ].join("\n");

  return sendBrevoTransactionalEmail({
    toEmail: params.toEmail,
    toName: params.displayName || "Platform Administrator",
    subject,
    htmlContent,
    textContent,
  });
}

export async function sendSuperAdminPasswordChangedEmail(params: {
  toEmail: string;
  displayName: string;
  changedAtIso: string;
}): Promise<BrevoSendResult> {
  const safeName = escapeHtml(params.displayName || "Platform Administrator");
  const safeTime = escapeHtml(params.changedAtIso);
  const subject = "NEDVIXCRM Super Admin — Password Changed Security Notice";

  const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111827;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:540px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;">
    <tr>
      <td style="background:#111827;padding:20px 24px;border-bottom:4px solid #f59e0b;">
        <span style="font-size:18px;font-weight:800;letter-spacing:0.02em;color:#ffffff;">NEDVIX<span style="color:#f59e0b;">CRM</span></span>
        <span style="display:block;margin-top:4px;font-size:12px;color:#d1d5db;">Control Center Security Notice</span>
      </td>
    </tr>
    <tr>
      <td style="padding:28px 24px;">
        <p style="margin:0 0 12px;font-size:15px;">Hello <strong>${safeName}</strong>,</p>
        <p style="margin:0 0 14px;font-size:14px;line-height:1.5;color:#374151;">
          Your NEDVIXCRM Super Admin password was successfully changed on <strong>${safeTime}</strong>.
        </p>
        <p style="margin:0 0 14px;font-size:13px;line-height:1.5;color:#374151;">
          Mandatory multi-factor authentication (MFA) remains active on your account. You will be required to sign in with your new password and authenticator code.
        </p>
        <div style="margin-top:18px;padding:12px 14px;background:#fef2f2;border-left:4px solid #ef4444;border-radius:6px;font-size:12px;line-height:1.5;color:#7f1d1d;">
          <strong>Didn't make this change?</strong> Immediately contact your platform security owner and audit recent activity in the NEDVIXCRM Control Center.
        </div>
      </td>
    </tr>
    <tr>
      <td style="padding:16px 24px;background:#f9fafb;border-top:1px solid #e5e7eb;font-size:11px;color:#6b7280;text-align:center;">
        NEDVIX Ventures · NEDVIXCRM Smart CRM &amp; Business Automation Platform
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textContent = [
    `NEDVIXCRM Control Center — Password Changed Security Notice`,
    ``,
    `Hello ${params.displayName || "Platform Administrator"},`,
    ``,
    `Your NEDVIXCRM Super Admin password was changed on ${params.changedAtIso}.`,
    `Mandatory MFA remains active on your account.`,
    ``,
    `If you did not make this change, review your Control Center audit logs immediately.`,
    ``,
    `NEDVIX Ventures`,
  ].join("\n");

  return sendBrevoTransactionalEmail({
    toEmail: params.toEmail,
    toName: params.displayName || "Platform Administrator",
    subject,
    htmlContent,
    textContent,
  });
}
