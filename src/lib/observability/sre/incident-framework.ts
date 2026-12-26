/**
 * PROGRAM-004 / PHASE-05: SRE Incident Response & Classification Framework
 */

import { logger } from '../logger';

export type SeverityLevel = 'P0' | 'P1' | 'P2' | 'P3';

export type IncidentCategory =
  | 'INFRASTRUCTURE'
  | 'DATABASE'
  | 'REALTIME'
  | 'PAYMENT'
  | 'APPLICATION'
  | 'SECURITY'
  | 'PERFORMANCE'
  | 'CAPACITY'
  | 'DEPLOYMENT'
  | 'EXTERNAL_DEPENDENCY';

export interface IncidentRecord {
  id: string;
  title: string;
  severity: SeverityLevel;
  category: IncidentCategory;
  symptoms: string[];
  affectedComponents: string[];
  detectedAt: string;
  resolvedAt?: string;
  status: 'OPEN' | 'INVESTIGATING' | 'MITIGATED' | 'RESOLVED';
  incidentCommander?: string;
  rootCause?: string;
  timeline: Array<{ timestamp: string; note: string }>;
  runbookUrl?: string;
}

export interface IncidentImpact {
  criticalIntegrityImpact: boolean;
  widespreadCoreLoss: boolean;
  safeFallbackAvailable: boolean;
  majorWorkflowDegradation: boolean;
  limitedFunctionalDegradation: boolean;
}

/** Classifies operator-assessed impact. Alert labels and categories alone do not set severity. */
export function classifyIncident(impact: IncidentImpact): SeverityLevel {
  if (impact.criticalIntegrityImpact || (impact.widespreadCoreLoss && !impact.safeFallbackAvailable)) {
    return 'P0';
  }
  if (impact.widespreadCoreLoss || impact.majorWorkflowDegradation) return 'P1';
  if (impact.limitedFunctionalDegradation) return 'P2';
  return 'P3';
}

export interface EscalationPolicy {
  severity: SeverityLevel;
  delivery: 'manual';
  targetsApproved: false;
  acknowledgementTargetMinutes: number;
  updateIntervalMinutes: number;
  containmentTargetMinutes: null;
  recoveryTargetMinutes: null;
  primaryOwnerRole: string;
  backupOwnerRole: string;
}

function manualEscalation(
  severity: SeverityLevel,
  acknowledgementTargetMinutes: number,
  updateIntervalMinutes: number,
): EscalationPolicy {
  return {
    severity,
    delivery: 'manual',
    targetsApproved: false,
    acknowledgementTargetMinutes,
    updateIntervalMinutes,
    containmentTargetMinutes: null,
    recoveryTargetMinutes: null,
    primaryOwnerRole: 'University-designated technical on-call',
    backupOwnerRole: 'University-designated backup technical contact',
  };
}

export const ESCALATION_MATRIX: Record<SeverityLevel, EscalationPolicy> = {
  P0: manualEscalation('P0', 5, 15),
  P1: manualEscalation('P1', 15, 30),
  P2: manualEscalation('P2', 60, 60),
  P3: manualEscalation('P3', 480, 480),
};

export class IncidentManager {
  private activeIncidents: Map<string, IncidentRecord> = new Map();
  private incidentHistory: IncidentRecord[] = [];

  /**
   * Records a classified incident and logs its manual escalation policy
   */
  public triggerIncident(
    title: string,
    severity: SeverityLevel,
    category: IncidentCategory,
    symptoms: string[],
    affectedComponents: string[],
    runbookUrl?: string
  ): IncidentRecord {
    const id = `INC-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 1000)}`;
    const now = new Date().toISOString();

    const incident: IncidentRecord = {
      id,
      title,
      severity,
      category,
      symptoms,
      affectedComponents,
      detectedAt: now,
      status: 'OPEN',
      timeline: [{ timestamp: now, note: `Incident detected and classified as ${severity} (${category})` }],
      runbookUrl
    };

    this.activeIncidents.set(id, incident);

    const escalation = ESCALATION_MATRIX[severity];
    const log = severity === 'P0' ? logger.error : severity === 'P1' ? logger.warn : logger.info;
    log.call(logger, 'sre_incident_framework', 'incident_declared', {
      incidentId: id,
      title,
      severity,
      category,
      affectedComponents,
      escalation
    });

    return incident;
  }

  /**
   * Adds a timeline update to an active incident
   */
  public addTimelineNote(id: string, note: string): boolean {
    const incident = this.activeIncidents.get(id);
    if (!incident) return false;

    incident.timeline.push({ timestamp: new Date().toISOString(), note });
    logger.info('sre_incident_framework', 'incident_timeline_updated', { incidentId: id, note });
    return true;
  }

  /**
   * Updates status of an incident (e.g. MITIGATED, RESOLVED)
   */
  public updateStatus(id: string, status: IncidentRecord['status'], rootCause?: string): boolean {
    const incident = this.activeIncidents.get(id);
    if (!incident) return false;

    incident.status = status;
    const now = new Date().toISOString();

    if (rootCause) {
      incident.rootCause = rootCause;
    }

    if (status === 'RESOLVED') {
      incident.resolvedAt = now;
      this.activeIncidents.delete(id);
      this.incidentHistory.push(incident);
      logger.info('sre_incident_framework', 'incident_resolved', { incidentId: id, title: incident.title, rootCause });
    } else {
      incident.timeline.push({ timestamp: now, note: `Status updated to ${status}` });
    }

    return true;
  }

  public getActiveIncidents(): IncidentRecord[] {
    return Array.from(this.activeIncidents.values());
  }

  public getIncidentHistory(): IncidentRecord[] {
    return [...this.incidentHistory];
  }
}

export const incidentManager = new IncidentManager();
