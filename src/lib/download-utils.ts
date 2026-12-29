/**
 * Utility functions for downloading files through the authenticated /api/download proxy.
 */
import { safeDownloadUrl } from '@/lib/security/url-sanitizer';

/**
 * Downloads a file from a URL using an authenticated fetch to /api/download.
 */
export async function downloadFile(url: string, filename?: string): Promise<void> {
  const safeUrl = safeDownloadUrl(url);
  if (!safeUrl) {
    console.error('Unsafe download URL rejected');
    return;
  }

  const fileExtension = safeUrl.split('.').pop()?.split('?')[0] || 'file';
  const finalFilename = filename || safeUrl.split('/').pop()?.split('?')[0] || `receipt.${fileExtension}`;

  try {
    const { auth } = await import('@/lib/firebase');
    const token = await auth.currentUser?.getIdToken();
    if (!token) throw new Error('Not authenticated');

    const proxyUrl = `/api/download?url=${encodeURIComponent(safeUrl)}&filename=${encodeURIComponent(finalFilename)}`;
    const response = await fetch(proxyUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (!response.ok) {
      throw new Error(`Download failed with status ${response.status}`);
    }

    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    try {
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = finalFilename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } finally {
      setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
    }
  } catch (error) {
    console.error('Download via authenticated proxy failed:', error);
    window.open(safeUrl, '_blank', 'noopener,noreferrer');
  }
}
