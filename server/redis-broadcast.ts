/** Redis delivers role and assignment invalidations to the standalone relay. */
import crypto from 'crypto';
import { redisPubSub } from './redis-pubsub';
import { logger } from './structured-logger';
import { invalidateTokenAuthCache } from './authenticator';
import { sessionManager } from './session-manager';
import { connectionRegistry } from './connection-registry';
import { connectionCleanupService } from './connection-cleanup-service';
import { clearQueue } from './offline-queue';

const relayInstanceId = crypto.randomUUID();
const ROLE_INVALIDATE_CHANNEL = 'role_invalidate';
const ROLE_INVALIDATE_CHANNEL_ALT = 'itms:roles:invalidate';

export async function initRedisBroadcastRelay(): Promise<void> {
  // Cross-node role invalidation listener: purges cached JWT auth and terminates
  // active sessions in this WS instance whenever an admin updates user permissions or roles.
  const handleRoleInvalidation = (rawUid: string) => {
    const uid = rawUid ? rawUid.trim() : undefined;
    invalidateTokenAuthCache(uid);

    // Evict cached student presence to reflect reassignment or privilege change immediately
    import('./socket-router')
      .then((m) => m.clearStudentPresenceCache(uid === '*' ? undefined : uid))
      .catch(() => {});

    if (uid && uid !== '*') {
      sessionManager.revokeByUid(uid);
      clearQueue(uid);
      const activeSessions = sessionManager.getByUid(uid);
      for (const session of activeSessions) {
        const conn = connectionRegistry.get(session.socketId);
        // Full cleanup BEFORE closing so subscriptions are unsubscribed and reconnectToken is revoked
        connectionCleanupService.cleanup(session.socketId, { allowReconnect: false });
        if (conn) {
          try {
            conn.ws.close(4401, 'Role revoked or permissions modified - please re-authenticate');
          } catch (err) {
            logger.warn('ws_close_on_revoke_error', { socketId: session.socketId, error: (err as Error).message });
          }
        }
      }
      logger.info('ws_active_sessions_revoked', { uid, count: activeSessions.length });
    } else {
      sessionManager.revokeByUid('*');
      for (const [socketId, conn] of Array.from(connectionRegistry.getAll().entries())) {
        clearQueue(conn.session.uid);
        connectionCleanupService.cleanup(socketId, { allowReconnect: false });
        try {
          conn.ws.close(4401, 'Global permissions modified - please re-authenticate');
        } catch { /* ignore */ }
      }
      logger.info('ws_all_sessions_revoked');
    }

    logger.info('ws_role_cache_invalidated', { uid: uid || 'all' });
  };

  const handleStudentAssignInvalidation = (rawUid: string) => {
    const uid = rawUid ? rawUid.trim() : undefined;
    import('./socket-router')
      .then((m) => m.clearStudentPresenceCache(uid === '*' ? undefined : uid))
      .catch(() => {});

    if (uid && uid !== '*') {
      invalidateTokenAuthCache(uid);
      sessionManager.revokeByUid(uid);
      clearQueue(uid);
      const activeSessions = sessionManager.getByUid(uid);
      for (const session of activeSessions) {
        const conn = connectionRegistry.get(session.socketId);
        connectionCleanupService.cleanup(session.socketId, { allowReconnect: false });
        if (conn) {
          try {
            conn.ws.close(4402, 'Student assignment or transport entitlement updated - reconnecting');
          } catch (err) {
            logger.warn('ws_close_on_reassign_error', { socketId: session.socketId, error: (err as Error).message });
          }
        }
      }
      logger.info('ws_student_sessions_evicted', { uid, count: activeSessions.length });
    } else {
      // Scope global student invalidation strictly to student sessions so admins,
      // moderators, and drivers keep their reconnect snapshots and auth cache entries.
      sessionManager.revokeByRole('student');
      let closedCount = 0;
      for (const [socketId, conn] of Array.from(connectionRegistry.getAll().entries())) {
        const session = sessionManager.get(socketId);
        if (session && session.role === 'student') {
          invalidateTokenAuthCache(session.uid);
          clearQueue(session.uid);
          connectionCleanupService.cleanup(socketId, { allowReconnect: false });
          try {
            conn.ws.close(4402, 'Student assignment or transport entitlement updated - reconnecting');
          } catch { /* ignore */ }
          closedCount++;
        }
      }
      logger.info('ws_all_student_sessions_evicted', { count: closedCount });
    }

    logger.info('ws_student_presence_cache_invalidated', { uid: uid || 'all' });
  };

  await redisPubSub.subscribe(ROLE_INVALIDATE_CHANNEL, handleRoleInvalidation);
  await redisPubSub.subscribe(ROLE_INVALIDATE_CHANNEL_ALT, handleRoleInvalidation);
  await redisPubSub.subscribe('student_assign_invalidate', handleStudentAssignInvalidation);

  logger.info('redis_security_listeners_initialized', {
    nodeId: relayInstanceId,
    roleInvalidateChannel: ROLE_INVALIDATE_CHANNEL,
    roleInvalidateChannelAlt: ROLE_INVALIDATE_CHANNEL_ALT,
    studentAssignInvalidateChannel: 'student_assign_invalidate',
    broadcastRelay: 'bypassed_single_node',
  });
}
