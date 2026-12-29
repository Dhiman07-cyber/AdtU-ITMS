"use client";

import {
	NOTIFICATION_POLLING_INTERVAL_MS
} from '@/config/runtime';
import { useAuth } from '@/contexts/auth-context';
import { UserNotificationView } from '@/lib/notifications/types';
import { authApiFetch } from '@/lib/secure-api-client';
import { usePathname } from 'next/navigation';
import { createContext,ReactNode,useCallback,useContext,useEffect,useRef,useState } from 'react';

// ============================================================================
// CONSTANTS
// ============================================================================

const NOTIFICATION_LIMIT = 50;

// ============================================================================
// TYPES
// ============================================================================

interface NotificationContextType {
    notifications: UserNotificationView[];
    unreadCount: number;
    loading: boolean;
    error: Error | null;
    markAsRead: (notificationId: string) => Promise<void>;
    markAllAsRead: (notificationIds: string[]) => Promise<void>;
    deleteGlobally: (notificationId: string) => Promise<void>;
    editNotification: (notificationId: string, updates: { title?: string, content: string, metadata?: any }) => Promise<void>;
    refresh: () => void;
    isRealtime: boolean;
}

const NotificationContext = createContext<NotificationContextType | undefined>(undefined);

// ============================================================================
// PROVIDER
// ============================================================================

export function NotificationProvider({ children }: { children: ReactNode }) {
    const { currentUser, userData, needsApplication } = useAuth();
    const pathname = usePathname();
    const [notifications, setNotifications] = useState<UserNotificationView[]>([]);
    const [unreadCount, setUnreadCount] = useState<number>(0);
    const [loading, setLoading] = useState<boolean>(true);
    const [error, setError] = useState<Error | null>(null);
    const [refreshTrigger, setRefreshTrigger] = useState<number>(0);

    const isMountedRef = useRef(true);
    const abortControllerRef = useRef<AbortController | null>(null);

    const [isVisible, setIsVisible] = useState(true);

    // Track page visibility for polling efficiency
    useEffect(() => {
        const handler = () => setIsVisible(!document.hidden);
        document.addEventListener('visibilitychange', handler);
        return () => document.removeEventListener('visibilitychange', handler);
    }, []);

    const fetchNotifications = async (signal?: AbortSignal) => {
        if (!currentUser || !userData || needsApplication) {
            setNotifications([]);
            setUnreadCount(0);
            setLoading(false);
            return;
        }

        try {
            const res = await authApiFetch(currentUser, `/api/notifications?limit=${NOTIFICATION_LIMIT}`, {
                signal,
            });

            if (res.status === 401 || res.status === 403) {
                if (!isMountedRef.current || signal?.aborted) return;
                setNotifications([]);
                setUnreadCount(0);
                setError(null);
                return;
            }

            if (!res.ok) {
                throw new Error(`Failed to fetch notifications: ${res.status}`);
            }

            const data = await res.json();
            if (!isMountedRef.current || signal?.aborted) return;

            setNotifications(data.notifications || []);
            setUnreadCount(data.unreadCount || 0);
            setError(null);
        } catch (err) {
            if (signal?.aborted) return;
            console.error('[NotificationContext] Fetch error:', err);
            if (isMountedRef.current) setError(err as Error);
        } finally {
            if (isMountedRef.current && !signal?.aborted) setLoading(false);
        }
    };

    const isNonDashboardRoute =
        pathname === '/' ||
        pathname === '/login' ||
        pathname?.startsWith('/apply');

    useEffect(() => {
        isMountedRef.current = true;
        if (!currentUser || !userData || needsApplication || isNonDashboardRoute) {
            setNotifications([]);
            setUnreadCount(0);
            setLoading(false);
            return;
        }

        if (notifications.length === 0 && !error) {
            setLoading(true);
        }
        setError(null);

        const controller = new AbortController();
        abortControllerRef.current = controller;

        // Defer initial non-critical notification fetch briefly so it doesn't compete
        // with the active dashboard's primary data fetch on cold load.
        const initialDelayMs = refreshTrigger > 0 ? 0 : 600;
        const initialTimer = setTimeout(() => {
            if (isMountedRef.current && !controller.signal.aborted) {
                fetchNotifications(controller.signal);
            }
        }, initialDelayMs);

        const pollIntervalId = setInterval(() => {
            if (isVisible && isMountedRef.current) {
                const pollController = new AbortController();
                abortControllerRef.current = pollController;
                fetchNotifications(pollController.signal);
            }
        }, NOTIFICATION_POLLING_INTERVAL_MS);

        return () => {
            clearTimeout(initialTimer);
            controller.abort();
            clearInterval(pollIntervalId);
        };
    }, [currentUser, userData?.role, needsApplication, isNonDashboardRoute, refreshTrigger, isVisible]);

    useEffect(() => {
        return () => {
            isMountedRef.current = false;
            abortControllerRef.current?.abort();
        };
    }, []);

    const markAsRead = useCallback(async (notificationId: string) => {
        if (!currentUser) return;
        try {
            const res = await authApiFetch(currentUser, `/api/notifications/${notificationId}/read`, {
                method: 'POST',
            });
            if (!res.ok) throw new Error('Failed to mark as read');

            let decremented = false;
            setNotifications(prev =>
                prev.map(n => {
                    if (n.id === notificationId) {
                        if (!n.isRead) decremented = true;
                        return { ...n, isRead: true };
                    }
                    return n;
                })
            );
            if (decremented) {
                setUnreadCount(prev => Math.max(0, prev - 1));
            }
        } catch (error) {
            console.error('Error marking as read:', error);
            throw error;
        }
    }, [currentUser]);

    const markAllAsRead = useCallback(async (notificationIds: string[]) => {
        if (!currentUser || notificationIds.length === 0) return;
        const idSet = new Set(notificationIds);
        let rollbackNotifications: UserNotificationView[] | null = null;
        let newlyMarkedCount = 0;

        setNotifications(prev => {
            rollbackNotifications = prev;
            return prev.map(n => {
                if (idSet.has(n.id) && !n.isRead) {
                    newlyMarkedCount += 1;
                    return { ...n, isRead: true };
                }
                return n;
            });
        });
        setUnreadCount(prev => Math.max(0, prev - newlyMarkedCount));

        try {
            const res = await authApiFetch(currentUser, '/api/notifications/mark-all-read', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ notificationIds }),
            });

            if (!res.ok) {
                // Fallback to individual requests if batch endpoint fails
                const results = await Promise.all(
                    notificationIds.map(id =>
                        authApiFetch(currentUser, `/api/notifications/${id}/read`, {
                            method: 'POST',
                        })
                    )
                );
                if (results.some(r => !r.ok)) {
                    throw new Error('Failed to mark all notifications as read');
                }
            }
        } catch (error) {
            // Roll back optimistic state on failure so unread indicator stays truthful
            if (rollbackNotifications) {
                setNotifications(rollbackNotifications);
                setUnreadCount(prev => prev + newlyMarkedCount);
            }
            console.error('Error marking all as read:', error);
            throw error;
        }
    }, [currentUser]);

    const deleteGlobally = useCallback(async (notificationId: string) => {
        if (!currentUser || !userData) return;
        try {
            const res = await authApiFetch(currentUser, `/api/notifications/${notificationId}`, {
                method: 'DELETE',
            });
            if (!res.ok) throw new Error('Failed to delete notification');

            setRefreshTrigger(prev => prev + 1);
        } catch (error) {
            console.error('Error deleting globally:', error);
            throw error;
        }
    }, [currentUser, userData]);

    const editNotification = useCallback(async (notificationId: string, updates: { title?: string, content: string, metadata?: any }) => {
        if (!currentUser || !userData) return;
        try {
            const res = await authApiFetch(currentUser, `/api/notifications/${notificationId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(updates),
            });
            if (!res.ok) throw new Error('Failed to edit notification');

            setRefreshTrigger(prev => prev + 1);
        } catch (error) {
            console.error('Error editing notification:', error);
            throw error;
        }
    }, [currentUser, userData]);

    const refresh = useCallback(() => {
        setRefreshTrigger(prev => prev + 1);
    }, []);

    return (
        <NotificationContext.Provider value={{
            notifications,
            unreadCount,
            loading,
            error,
            markAsRead,
            markAllAsRead,
            deleteGlobally,
            editNotification,
            refresh,
            isRealtime: false,
        }}>
            {children}
        </NotificationContext.Provider>
    );
}

// ============================================================================
// HOOK
// ============================================================================

export function useNotifications(): NotificationContextType {
    const context = useContext(NotificationContext);
    if (context === undefined) {
        throw new Error('useNotifications must be used within a NotificationProvider');
    }
    return context;
}
