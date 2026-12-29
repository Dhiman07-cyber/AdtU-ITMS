import { sessionManager } from './session-manager';
import { connectionRegistry } from './connection-registry';
import { connectionCleanupService } from './connection-cleanup-service';
import { invalidateTokenAuthCache } from './authenticator';
import { clearQueue } from './offline-queue';
import { metricsService } from './metrics-service';
import { logger } from './structured-logger';
import { getSupabaseServer } from '@/lib/supabase-server';

const PING_INTERVAL = parseInt(process.env.HEARTBEAT_INTERVAL_MS || '30000', 10);
const TIMEOUT_GRACE = parseInt(process.env.HEARTBEAT_TIMEOUT_GRACE_MS || '5000', 10);
const ENTITLEMENT_INTERVAL = parseInt(process.env.ENTITLEMENT_REVALIDATE_INTERVAL_MS || '15000', 10);
const MAX_MISSED_BEFORE_WARN = 2;

export class HeartbeatService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private entitlementTimer: ReturnType<typeof setInterval> | null = null;
  private missedCount = new Map<string, number>();

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.check(), PING_INTERVAL);

    // Bounded authoritative entitlement revalidation (runs even during Redis outage)
    this.entitlementTimer = setInterval(() => {
      this.revalidateEntitlements().catch((err) => {
        logger.warn('entitlement_revalidation_error', { error: (err as Error).message });
      });
    }, ENTITLEMENT_INTERVAL);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      this.missedCount.clear();
    }
    if (this.entitlementTimer) {
      clearInterval(this.entitlementTimer);
      this.entitlementTimer = null;
    }
  }

  cleanup(socketId: string): void {
    this.missedCount.delete(socketId);
  }

  /**
   * Authoritative bounded entitlement revalidation directly against PostgreSQL.
   * Ensures that if Redis pub/sub is down or disconnected, any revoked role,
   * soft-blocked student, or expired entitlement will still be terminated
   * within ENTITLEMENT_INTERVAL.
   */
  async revalidateEntitlements(): Promise<void> {
    const activeSockets = Array.from(sessionManager.getActiveSockets());
    if (activeSockets.length === 0) return;

    const studentSessions = activeSockets.filter((s) => s.role === 'student' && s.busId);
    const nonStudentSessions = activeSockets.filter((s) => s.role !== 'student' && s.role !== 'server');

    const supabase = getSupabaseServer();
    const now = new Date();

    // 1. Revalidate active student sessions in bounded UID chunks (prevents 414 URI Too Long
    //    on PostgREST GET queries when hundreds of students connect during morning rush).
    const UID_CHUNK_SIZE = 100;
    if (studentSessions.length > 0) {
      const uids = Array.from(new Set(studentSessions.map((s) => s.uid)));
      const profileMap = new Map<string, any>();
      let hadError = false;

      for (let i = 0; i < uids.length; i += UID_CHUNK_SIZE) {
        const chunk = uids.slice(i, i + UID_CHUNK_SIZE);
        const { data: profiles, error } = await supabase
          .from('student_profiles')
          .select('uid, bus_id, status, soft_block, valid_until')
          .in('uid', chunk);
        if (error) {
          hadError = true;
          logger.warn('entitlement_revalidation_student_query_error', { error: error.message, chunkSize: chunk.length });
          continue;
        }
        for (const p of profiles || []) {
          profileMap.set(p.uid, p);
        }
      }

      if (!hadError) {
        for (const session of studentSessions) {
          const profile = profileMap.get(session.uid);
          let revokeReason: string | null = null;

          if (!profile) {
            revokeReason = 'Student profile not found';
          } else if (profile.status !== 'active') {
            revokeReason = `Student status changed to ${profile.status}`;
          } else if (
            session.busId &&
            String(profile.bus_id || '').toLowerCase().replace(/^bus_/, '') !==
              String(session.busId).toLowerCase().replace(/^bus_/, '')
          ) {
            revokeReason = `Assigned bus changed from ${session.busId} to ${profile.bus_id}`;
          } else if (profile.soft_block && new Date(profile.soft_block) <= now) {
            revokeReason = 'Student soft-block period reached';
          } else if (profile.valid_until && new Date(profile.valid_until) <= now) {
            revokeReason = 'Student pass validity expired';
          }

          if (revokeReason) {
            const entry = connectionRegistry.get(session.socketId);
            invalidateTokenAuthCache(session.uid);
            sessionManager.revokeByUid(session.uid);
            clearQueue(session.uid);
            connectionCleanupService.cleanup(session.socketId, { allowReconnect: false });
            if (entry) {
              logger.warn('ws_entitlement_revoked_by_revalidation', {
                uid: session.uid,
                socketId: session.socketId,
                reason: revokeReason,
              });
              try {
                entry.ws.close(4401, `Entitlement revoked: ${revokeReason}`);
              } catch {}
            }
          }
        }
      }
    }

    // 2. Revalidate non-student roles (moderator, driver, admin) in bounded UID chunks (F-WS-01)
    if (nonStudentSessions.length > 0) {
      const uids = Array.from(new Set(nonStudentSessions.map((s) => s.uid)));
      const modUids = Array.from(new Set(nonStudentSessions.filter((s) => s.role === 'moderator').map((s) => s.uid)));
      const drvUids = Array.from(new Set(nonStudentSessions.filter((s) => s.role === 'driver').map((s) => s.uid)));

      const fetchChunked = async (table: string, cols: string, idList: string[]) => {
        const rows: any[] = [];
        let queryError: any = null;
        for (let i = 0; i < idList.length; i += UID_CHUNK_SIZE) {
          const chunk = idList.slice(i, i + UID_CHUNK_SIZE);
          const { data, error } = await supabase.from(table).select(cols).in('uid', chunk);
          if (error) {
            queryError = error;
            logger.warn('entitlement_revalidation_role_query_error', { table, error: error.message, chunkSize: chunk.length });
          } else if (data) {
            rows.push(...data);
          }
        }
        return { data: rows, error: queryError };
      };

      const [usersRes, modsRes, drvsRes] = await Promise.all([
        fetchChunked('users', 'uid, role', uids),
        modUids.length > 0 ? fetchChunked('moderator_profiles', 'uid, status', modUids) : Promise.resolve({ data: [], error: null }),
        drvUids.length > 0 ? fetchChunked('driver_profiles', 'uid, status', drvUids) : Promise.resolve({ data: [], error: null }),
      ]);

      if (!usersRes.error && usersRes.data) {
        const userMap = new Map(usersRes.data.map((u: any) => [u.uid, u.role]));
        const modStatusMap = new Map((modsRes.data || []).map((m: any) => [m.uid, String(m.status || '').toLowerCase()]));
        const drvStatusMap = new Map((drvsRes.data || []).map((d: any) => [d.uid, String(d.status || '').toLowerCase()]));

        for (const session of nonStudentSessions) {
          const currentRole = userMap.get(session.uid);
          const modInactive = session.role === 'moderator' && !modsRes.error && modStatusMap.get(session.uid) !== 'active';
          const drvStatus = drvStatusMap.get(session.uid);
          const drvInactive = session.role === 'driver' && !drvsRes.error && drvStatus !== 'active' && drvStatus !== 'reserved';

          if (!currentRole || currentRole !== session.role || modInactive || drvInactive) {
            const entry = connectionRegistry.get(session.socketId);
            invalidateTokenAuthCache(session.uid);
            sessionManager.revokeByUid(session.uid);
            clearQueue(session.uid);
            connectionCleanupService.cleanup(session.socketId, { allowReconnect: false });
            if (entry) {
              logger.warn('ws_role_revoked_by_revalidation', {
                uid: session.uid,
                socketId: session.socketId,
                oldRole: session.role,
                newRole: currentRole || 'deleted',
                modInactive,
                drvInactive,
              });
              try {
                entry.ws.close(4401, 'Account suspended or role revoked - please re-authenticate');
              } catch {}
            }
          }
        }
      }
    }
  }

  private check(): void {
    const now = Date.now();
    const threshold = PING_INTERVAL + TIMEOUT_GRACE;
    for (const session of Array.from(sessionManager.getActiveSockets())) {
      const entry = connectionRegistry.get(session.socketId);

      // Reap already-closed zombie sockets immediately
      if (!entry || entry.ws.readyState === entry.ws.CLOSED || entry.ws.readyState === entry.ws.CLOSING) {
        connectionCleanupService.cleanup(session.socketId);
        continue;
      }

      if (entry.ws.readyState === entry.ws.OPEN) {
        entry.ws.ping();
      }

      const elapsed = now - session.lastHeartbeat;
      if (elapsed > threshold) {
        const missed = (this.missedCount.get(session.socketId) || 0) + 1;
        this.missedCount.set(session.socketId, missed);

        if (missed >= MAX_MISSED_BEFORE_WARN) {
          logger.warn('heartbeat_timeout', { uid: session.uid, socketId: session.socketId, elapsedMs: elapsed, missed });
          metricsService.inc('heartbeatTimeouts');
          connectionCleanupService.cleanup(session.socketId);
          try {
            entry.ws.close(4002, 'Heartbeat timeout');
            if (typeof entry.ws.terminate === 'function' && entry.ws.readyState !== entry.ws.OPEN) {
              entry.ws.terminate();
            }
          } catch {}
        }
      } else {
        this.missedCount.delete(session.socketId);
      }
    }
  }
}

export const heartbeatService = new HeartbeatService();

