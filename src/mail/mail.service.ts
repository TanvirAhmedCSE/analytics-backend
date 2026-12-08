import { BadGatewayException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

// Change this to your real app name
const APP_NAME = 'Analytics Dashboard';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(private readonly config: ConfigService) {}

  private buildHtml(heading: string, name: string, code: string, footer: string): string {
    return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#111827;">
  <h2 style="margin:0 0 16px;">${heading}</h2>
  <p style="margin:0 0 12px;">Hi ${escapeHtml(name)}, use this code:</p>
  <p style="font-size:32px;font-weight:bold;letter-spacing:8px;margin:16px 0;">${code}</p>
  <p style="font-size:12px;color:#6b7280;margin:24px 0 0;">${footer}</p>
</div>`;
  }

  private async send(to: { email: string; name: string }, subject: string, htmlContent: string, textContent: string) {
    const apiKey = this.config.get<string>('BREVO_API_KEY');
    const senderEmail = this.config.get<string>('BREVO_SENDER_EMAIL');
    const senderName = this.config.get<string>('BREVO_SENDER_NAME') || APP_NAME;

    if (!apiKey || !senderEmail) {
      this.logger.error('BREVO_API_KEY or BREVO_SENDER_EMAIL is missing');
      throw new BadGatewayException('Email service is not configured');
    }

    let res: Response;
    try {
      res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': apiKey,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          sender: { email: senderEmail, name: senderName },
          to: [{ email: to.email, name: to.name }],
          subject,
          htmlContent,
          textContent,
        }),
        signal: AbortSignal.timeout(10000),
      });
    } catch (err) {
      this.logger.error(`Brevo request failed: ${(err as Error).message}`);
      throw new BadGatewayException('Could not send the email. Please try again.');
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      this.logger.error(`Brevo responded ${res.status}: ${body}`);
      throw new BadGatewayException('Could not send the email. Please try again.');
    }
  }

  sendVerificationCode(email: string, name: string, code: string) {
    return this.send(
      { email, name },
      `${code} is your ${APP_NAME} verification code`,
      this.buildHtml(
        'Verify your email',
        name,
        code,
        'This code expires in 10 minutes. If you did not sign up, you can ignore this email.',
      ),
      `Your ${APP_NAME} verification code is ${code}. It expires in 10 minutes.`,
    );
  }

  sendPasswordResetCode(email: string, name: string, code: string) {
    return this.send(
      { email, name },
      `${code} is your ${APP_NAME} password reset code`,
      this.buildHtml(
        'Reset your password',
        name,
        code,
        'This code expires in 10 minutes. If you did not ask for a reset, you can ignore this email. Your password will not change.',
      ),
      `Your ${APP_NAME} password reset code is ${code}. It expires in 10 minutes.`,
    );
  }
}
