/**
 * GET /api/notifications/[id]
 *
 * Returns a single notification by ID from PostgreSQL.
 * Replaces Firestore getDoc(doc(db, 'notifications', id)) in view pages.
 */
import * as Notification from '@/domains/notification';
import { getByUid as getStudentByUid, getCachedStudentAssignment } from '@/domains/student';
import { withSecurity } from '@/lib/security/api-security';
import { safeErrorMessage } from '@/lib/security/safe-error';
import { NotificationUpdateSchema } from '@/lib/security/validation-schemas';
import { NextResponse } from 'next/server';
import { z } from 'zod';

function extractId(url: string): string | null {
  try {
    const pathname = new URL(url, 'http://localhost').pathname;
    const match = pathname.match(/\/api\/notifications\/([^/]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

function mapDomainErrorStatus(error: any): number {
  const msg = String(error?.message || '').toLowerCase();
  if (msg.includes('not found')) return 404;
  if (msg.includes('permission') || msg.includes('only edit') || msg.includes('only delete') || msg.includes('cannot')) return 403;
  return 500;
}

export const GET = withSecurity(
  async (request, { auth, requestId }) => {
    try {
      const id = extractId(request.url);
      if (!id) {
        return NextResponse.json(
          { success: false, error: 'Notification ID required' },
          { status: 400 }
        );
      }

      const notification = await Notification.findById(id);

      if (!notification) {
        return NextResponse.json(
          { success: false, error: 'Notification not found' },
          { status: 404 }
        );
      }

      // Only intended recipients (and staff) may view a notification.
      // Staff (admin/moderator) retain full visibility; students/drivers
      // must satisfy the same visibility rules as the list endpoint.
      if (auth.role === 'student' || auth.role === 'driver') {
        let userRouteId: string | null = null;
        if (auth.role === 'student') {
          try {
            const cachedStudent = await getCachedStudentAssignment(auth.uid);
            if (cachedStudent?.routeId) {
              userRouteId = cachedStudent.routeId;
            } else {
              const student = await getStudentByUid(auth.uid);
              userRouteId = (student as any)?.routeId || (student as any)?.route_id || null;
            }
          } catch {
            userRouteId = null;
          }
        } else if (auth.role === 'driver') {
          try {
            const { getDriverById } = await import('@/domains/identity');
            const driver = await getDriverById(auth.uid);
            userRouteId = (driver as any)?.routeId || (driver as any)?.route_id || (driver as any)?.assignedRouteId || (driver as any)?.assigned_route_id || null;
          } catch {
            userRouteId = null;
          }
        }
        const visibility = Notification.isNotificationVisibleToUser(
          notification,
          auth.uid,
          auth.role as any,
          userRouteId
        );
        if (!visibility.visible) {
          return NextResponse.json(
            { success: false, error: 'Notification not found' },
            { status: 404 }
          );
        }

        // Property-level read projection for non-staff roles: omit internal recipient lists,
        // autoInjectedRecipientIds (staff UIDs), readByUserIds, hiddenForUserIds, and editHistory.
        const n = notification as any;
        return NextResponse.json({
          id: n.id,
          title: n.title,
          content: n.content,
          type: n.type,
          priority: n.priority,
          category: n.category,
          senderId: n.senderId,
          senderName: n.senderName,
          senderRole: n.senderRole,
          targetType: n.targetType,
          createdAt: n.createdAt,
          updatedAt: n.updatedAt,
          expiresAt: n.expiresAt,
          isRead: Array.isArray(n.readByUserIds) ? n.readByUserIds.includes(auth.uid) : Boolean(n.isRead),
          metadata: n.metadata,
        }, { status: 200 });
      }

      return NextResponse.json(notification, { status: 200 });
    } catch (error: any) {
      console.error('[API] Error fetching notification:', error);
      return NextResponse.json(
        { success: false, error: 'Failed to fetch notification' },
        { status: 500 }
      );
    }
  },
  {
    requiredRoles: ['admin', 'moderator', 'driver', 'student'],
    rateLimit: { maxRequests: 60, windowMs: 60_000 },
  }
);

/**
 * PUT /api/notifications/[id]
 *
 * Edits a notification (title, content, metadata).
 * Replaces notificationService.editNotification() from the old client-side NotificationService.
 */
export const PUT = withSecurity(
  async (request, { auth, body, requestId }) => {
    try {
      const id = extractId(request.url);
      if (!id) {
        return NextResponse.json(
          { success: false, error: 'Notification ID required' },
          { status: 400 }
        );
      }

      const { title, content, metadata } = body as z.infer<typeof NotificationUpdateSchema>;

      await Notification.editNotification(auth.uid, auth.role as any, id, {
        ...(title !== undefined && { title: title.trim() }),
        content: content.trim(),
        ...(metadata !== undefined && { metadata }),
      });

      return NextResponse.json({ success: true }, { status: 200 });
    } catch (error: any) {
      const status = mapDomainErrorStatus(error);
      if (status >= 500) console.error('[API] Error editing notification:', error);
      return NextResponse.json(
        {
          success: false,
          error: status < 500 ? error.message : safeErrorMessage(error, 'Failed to edit notification'),
        },
        { status }
      );
    }
  },
  {
    requiredRoles: ['admin', 'moderator'],
    schema: NotificationUpdateSchema,
    rateLimit: { maxRequests: 30, windowMs: 60_000 },
  }
);

/**
 * DELETE /api/notifications/[id]
 *
 * Globally deletes a notification (soft delete).
 * Replaces notificationService.deleteNotificationGlobally() from the old client-side NotificationService.
 */
export const DELETE = withSecurity(
  async (request, { auth, requestId }) => {
    try {
      const id = extractId(request.url);
      if (!id) {
        return NextResponse.json(
          { success: false, error: 'Notification ID required' },
          { status: 400 }
        );
      }

      await Notification.deleteNotificationGlobally(auth.uid, auth.role as any, id);

      return NextResponse.json({ success: true }, { status: 200 });
    } catch (error: any) {
      const status = mapDomainErrorStatus(error);
      if (status >= 500) console.error('[API] Error deleting notification:', error);
      return NextResponse.json(
        {
          success: false,
          error: status < 500 ? error.message : safeErrorMessage(error, 'Failed to delete notification'),
        },
        { status }
      );
    }
  },
  {
    requiredRoles: ['admin', 'moderator'],
    rateLimit: { maxRequests: 30, windowMs: 60_000 },
  }
);
