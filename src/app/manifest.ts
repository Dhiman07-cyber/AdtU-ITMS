import { APP_NAME, isProduction } from '@/lib/app-config';
import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
    const iconSrc = isProduction ? '/adtu-itms-logo.png' : '/adtu-logo.png';
    const iconSize = isProduction ? '1024x1024' : '512x512';

    return {
        name: APP_NAME,
        short_name: APP_NAME,
        description: 'Real-time bus tracking for Assam down town University students and drivers',
        start_url: '/',
        display: 'standalone',
        background_color: '#05060e',
        theme_color: isProduction ? '#3B82F6' : '#F59E0B',
        orientation: 'portrait-primary',
        icons: [
            {
                src: iconSrc,
                sizes: iconSize,
                type: 'image/png',
                purpose: 'any'
            },
            {
                src: isProduction ? '/icons/icon-192x192.png' : '/adtu-logo.png',
                sizes: isProduction ? '192x192' : '512x512',
                type: 'image/png',
                purpose: 'any'
            }
        ],
        categories: ['education', 'transportation', 'utilities'],
        shortcuts: [
            {
                name: 'Track Bus',
                short_name: 'Track',
                description: 'Track your bus in real-time',
                url: '/student/track-bus',
                icons: [{ src: iconSrc, sizes: '192x192' }]
            },
            {
                name: 'Live Tracking',
                short_name: 'Live',
                description: 'Driver live tracking',
                url: '/driver/live-tracking',
                icons: [{ src: iconSrc, sizes: '192x192' }]
            }
        ],
        prefer_related_applications: false,
    }
}
