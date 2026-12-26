import { describe, expect, it, vi, beforeEach } from 'vitest';

const mockGetSystemConfig = vi.hoisted(() => vi.fn());
const mockSendMail = vi.hoisted(() => vi.fn());

vi.hoisted(() => {
  process.env.ADMIN_EMAIL = 'test@example.com';
  process.env.GMAIL_PASS = 'secret';
});

vi.mock('@/domains/admin', () => ({
  getSystemConfig: mockGetSystemConfig,
}));

vi.mock('@/domains/identity', () => ({
  getUsersByRole: vi.fn().mockResolvedValue([]),
}));

vi.mock('nodemailer', () => ({
  default: {
    createTransport: () => ({
      sendMail: mockSendMail,
    }),
  },
}));

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: vi.fn() };
  },
}));

import {
  resolveEmailAppBaseUrl,
  sendApplicationRejectedNotification,
} from '../admin-email.service';

describe('resolveEmailAppBaseUrl', () => {
  const origAppUrl = process.env.NEXT_PUBLIC_APP_URL;
  const origVercelUrl = process.env.VERCEL_URL;
  const origVercelProdUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL;

  beforeEach(() => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.VERCEL_URL;
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
  });

  it('prefers non-localhost request origin over env var', () => {
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';
    expect(resolveEmailAppBaseUrl('https://2g747pzk-3000.inc1.devtunnels.ms')).toBe(
      'https://2g747pzk-3000.inc1.devtunnels.ms'
    );
  });

  it('falls back to production URL instead of localhost when request origin is localhost', () => {
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';
    expect(resolveEmailAppBaseUrl('http://localhost:3000')).toBe('https://adtu-itms.vercel.app');
  });

  it('falls back to VERCEL_PROJECT_PRODUCTION_URL when configured', () => {
    process.env.VERCEL_PROJECT_PRODUCTION_URL = 'adtu-itms.vercel.app';
    expect(resolveEmailAppBaseUrl('http://localhost:3000')).toBe('https://adtu-itms.vercel.app');
  });

  it('restores env safely', () => {
    if (origAppUrl !== undefined) process.env.NEXT_PUBLIC_APP_URL = origAppUrl;
    if (origVercelUrl !== undefined) process.env.VERCEL_URL = origVercelUrl;
    if (origVercelProdUrl !== undefined) process.env.VERCEL_PROJECT_PRODUCTION_URL = origVercelProdUrl;
    expect(true).toBe(true);
  });
});

describe('sendApplicationRejectedNotification', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSystemConfig.mockResolvedValue({
      data: { appName: 'Campus Transit X' },
      updatedAt: null,
      updatedByUid: null,
    });
    mockSendMail.mockResolvedValue({ messageId: 'msg-1' });
  });

  it('uses Supabase appName, non-italic reason, escaped HTML, and non-localhost reapply URL', async () => {
    const res = await sendApplicationRejectedNotification({
      studentName: 'Asha <script>',
      studentEmail: 'student@example.com',
      reason: 'Blurred ID card photo',
      rejectedBy: 'Admin',
      appBaseUrl: 'http://localhost:3000',
    });

    expect(res.success).toBe(true);
    const sent = mockSendMail.mock.calls[0]?.[0];
    expect(sent).toBeDefined();
    expect(sent.subject).toContain('Campus Transit X');
    expect(sent.html).toContain('Campus Transit X');
    expect(sent.html).not.toContain('ADTU BUS SERVICES');
    expect(sent.html).not.toContain('font-style:italic');
    expect(sent.html).toContain('font-style:normal');
    expect(sent.html).toContain('Blurred ID card photo');
    expect(sent.html).toContain('Asha &lt;script&gt;');
    expect(sent.html).toContain('https://adtu-itms.vercel.app/apply/form?reapply=true');
    expect(sent.html).not.toContain('http://localhost:3000');
  });
});
