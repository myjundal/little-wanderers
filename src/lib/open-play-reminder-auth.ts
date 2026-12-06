import { createHmac, timingSafeEqual } from 'node:crypto';
export function openPlayReminderTriggerToken() {
  if (!process.env.RESEND_API_KEY) throw new Error('Email transport unavailable.');
  return createHmac('sha256', process.env.RESEND_API_KEY).update('little-wanderers:open-play-reminders:trigger:v1').digest('hex');
}
export function authorizeOpenPlayReminderTrigger(req: Request) {
  try {
    const match = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.get('authorization') || '');
    return Boolean(match && timingSafeEqual(Buffer.from(match[1], 'hex'), Buffer.from(openPlayReminderTriggerToken(), 'hex')));
  } catch { return false; }
}
