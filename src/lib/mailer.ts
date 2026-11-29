import { type CreateEmailOptions, Resend } from "resend";
import { env } from "../config/env";
import { logger } from "../logger";

export interface SendPasswordResetEmailInput {
  to: string;
  nama: string;
  resetUrl: string;
  expiresMinutes: number;
  idempotencyKey: string;
}

export interface SendEmailResult {
  ok: boolean;
  id?: string;
}

const SUBJECT = "Atur Ulang Kata Sandi — Kampung Wisata Keramik Dinoyo";
const RETRY_DELAYS_MS = [400, 1200] as const;

let cachedClient: { apiKey: string; instance: Resend } | null = null;

function getResendClient(apiKey: string): Resend {
  if (!cachedClient || cachedClient.apiKey !== apiKey) {
    cachedClient = { apiKey, instance: new Resend(apiKey) };
  }
  return cachedClient.instance;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildResetHtml({ nama, resetUrl, expiresMinutes }: { nama: string; resetUrl: string; expiresMinutes: number }): string {
  const safeNama = escapeHtml(nama);
  const safeUrl = escapeHtml(resetUrl);
  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${SUBJECT}</title>
</head>
<body style="margin:0;padding:24px 16px;background-color:#faf6f2;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#2b211c;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background-color:#ffffff;border-radius:16px;border:1px solid #eadfd6;overflow:hidden;">
    <tr>
      <td style="background-color:#9a3412;padding:20px 28px;color:#ffffff;">
        <p style="margin:0;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;opacity:0.9;">Panel Pengelolaan Data</p>
        <h1 style="margin:4px 0 0;font-size:20px;line-height:1.3;font-weight:700;">Kampung Wisata Keramik Dinoyo</h1>
      </td>
    </tr>
    <tr>
      <td style="padding:28px;">
        <p style="margin:0 0 16px;font-size:16px;line-height:1.6;">Halo <strong>${safeNama}</strong>,</p>
        <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#4a3b33;">
          Kami menerima permintaan untuk mengatur ulang kata sandi akun Anda. Tekan tombol di bawah ini untuk membuat kata sandi baru:
        </p>
        <p style="margin:0 0 24px;">
          <a href="${safeUrl}" style="display:inline-block;background-color:#9a3412;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 24px;border-radius:10px;">
            Atur Ulang Kata Sandi
          </a>
        </p>
        <p style="margin:0 0 8px;font-size:13px;line-height:1.5;color:#6b5a51;">
          Jika tombol tidak berfungsi, salin dan buka tautan berikut di peramban Anda:
        </p>
        <p style="margin:0 0 20px;font-size:13px;line-height:1.5;word-break:break-all;">
          <a href="${safeUrl}" style="color:#9a3412;">${safeUrl}</a>
        </p>
        <p style="margin:0 0 12px;font-size:13px;line-height:1.5;color:#4a3b33;">
          Tautan ini berlaku selama <strong>${expiresMinutes} menit</strong> dan hanya dapat digunakan satu kali.
        </p>
        <p style="margin:0;font-size:13px;line-height:1.5;color:#6b5a51;">
          Jika Anda tidak meminta pengaturan ulang kata sandi, abaikan email ini. Kata sandi akun Anda tetap aman dan tidak akan berubah.
        </p>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function buildResetText({ nama, resetUrl, expiresMinutes }: { nama: string; resetUrl: string; expiresMinutes: number }): string {
  return [
    `Halo ${nama},`,
    "",
    "Kami menerima permintaan untuk mengatur ulang kata sandi akun Panel Kampung Wisata Keramik Dinoyo Anda.",
    `Buka tautan berikut untuk membuat kata sandi baru (berlaku ${expiresMinutes} menit, sekali pakai):`,
    resetUrl,
    "",
    "Jika Anda tidak merasa meminta pengaturan ulang kata sandi, abaikan email ini.",
  ].join("\n");
}

function isRetryableApiError(error: { statusCode?: number | null; name?: string }): boolean {
  if (error.statusCode === 429 || error.name === "rate_limit_exceeded") return true;
  if (typeof error.statusCode === "number" && error.statusCode >= 500) return true;
  return error.name === "application_error" || error.name === "internal_server_error";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function sendPasswordResetEmail(input: SendPasswordResetEmailInput): Promise<SendEmailResult> {
  const { to, nama, resetUrl, expiresMinutes, idempotencyKey } = input;
  const apiKey = env.resend.apiKey;

  if (!apiKey) {
    if (!env.isProduction && !env.isTest) {
      logger.info({ to, resetUrl }, "RESEND_API_KEY kosong (development): gunakan tautan reset kata sandi berikut");
      return { ok: true, id: "dev-console" };
    }
    if (env.isTest) {
      return { ok: true, id: "test-noop" };
    }
    logger.error("RESEND_API_KEY belum diisi; email reset kata sandi tidak terkirim");
    return { ok: false };
  }

  const payload: CreateEmailOptions = env.resend.resetTemplateId
    ? {
        from: env.resend.from,
        to: [to],
        subject: SUBJECT,
        template: {
          id: env.resend.resetTemplateId,
          variables: {
            nama,
            reset_url: resetUrl,
            expires_minutes: String(expiresMinutes),
          },
        },
      }
    : {
        from: env.resend.from,
        to: [to],
        subject: SUBJECT,
        html: buildResetHtml({ nama, resetUrl, expiresMinutes }),
        text: buildResetText({ nama, resetUrl, expiresMinutes }),
        tags: [{ name: "category", value: "password_reset" }],
      };

  const client = getResendClient(apiKey);
  const maxAttempts = RETRY_DELAYS_MS.length + 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const { data, error } = await client.emails.send(payload, { idempotencyKey });
      if (!error && data) {
        logger.info({ emailId: data.id, attempt }, "Email reset kata sandi berhasil dikirim via Resend");
        return { ok: true, id: data.id };
      }

      if (error && attempt < maxAttempts && isRetryableApiError(error)) {
        await sleep(RETRY_DELAYS_MS[attempt - 1]);
        continue;
      }

      logger.error({ resendError: error, attempt }, "Gagal mengirim email reset kata sandi via Resend");
      return { ok: false };
    } catch (err) {
      if (attempt < maxAttempts) {
        await sleep(RETRY_DELAYS_MS[attempt - 1]);
        continue;
      }
      logger.error({ err, attempt }, "Kesalahan jaringan saat mengirim email reset kata sandi via Resend");
      return { ok: false };
    }
  }

  return { ok: false };
}

export const mailer = {
  sendPasswordResetEmail,
};
