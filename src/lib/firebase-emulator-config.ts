/** Emulator tokens must never be accepted by a production runtime. */
export function validateAuthEmulator(host: string | undefined, projectId: string | undefined, environment: string | undefined): boolean {
  if (!host) return false;
  if (environment === 'production' || !projectId?.startsWith('demo-') ||
      !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) {
    throw new Error('Auth emulator requires a demo project, loopback host, and non-production runtime');
  }
  return true;
}
