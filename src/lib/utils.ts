import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { areShiftsCompatible } from "@/lib/utils/shift-utils";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Formats IDs like 'route_6' to 'Route-6' or 'bus_1' to 'Bus-1'
 */
export function formatIdForDisplay(id: string | undefined | null): string {
  if (!id) return '';
  return id
    .replace(/_/g, '-')
    .split('-')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join('-');
}

/**
 * Formats a bus identifier and registration plate consistently as "Bus-6 (AS-01-SC-1392)".
 */
export function formatBusDisplay(busId?: string | null, busNumber?: string | null): string {
  const formatPlate = (raw: string): string => {
    const clean = raw.replace(/[\s-]+/g, '').toUpperCase();
    const match = clean.match(/^([A-Z]{2})(\d{2})([A-Z]{1,3})(\d{4})$/);
    if (match) return `${match[1]}-${match[2]}-${match[3]}-${match[4]}`;
    return raw.trim();
  };

  const rawNumber = (busNumber || '').trim();
  if (rawNumber.includes('(') && rawNumber.includes(')')) {
    const parts = rawNumber.match(/^([^(]+)\(([^)]+)\)$/);
    if (parts) {
      return `${formatIdForDisplay(parts[1].trim())} (${formatPlate(parts[2])})`;
    }
    return rawNumber;
  }

  const label = busId ? formatIdForDisplay(busId.startsWith('bus_') ? busId : `bus_${busId}`) : '';
  const plate = rawNumber ? formatPlate(rawNumber) : '';
  if (label && plate && plate.toUpperCase() !== label.replace(/-/g, '').toUpperCase()) {
    return `${label} (${plate})`;
  }
  return plate || label || '—';
}

export function isShiftCompatible(studentShift?: string | null, tripShift?: string | null): boolean {
  return areShiftsCompatible(studentShift, tripShift);
}

/**
 * Normalizes a bus identifier by stripping any 'bus_' prefix.
 */
export function normalizeBusId(id?: string | null): string {
  if (!id) return '';
  return id.replace(/^bus_/i, '').trim();
}

/**
 * Checks whether two bus identifiers match, tolerating canonical 'bus_' prefixes.
 * Examples: isMatchingBusId('bus_01', '01') => true, isMatchingBusId('04', 'bus_04') => true
 */
export function isMatchingBusId(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  return normalizeBusId(a) === normalizeBusId(b);
}

/**
 * Returns canonical variations of a bus ID (with and without 'bus_' prefix).
 */
export function getBusIdVariations(busId: string): string[] {
  if (!busId) return [];
  const clean = busId.replace(/^bus_/i, '');
  return Array.from(new Set([busId, clean, `bus_${clean}`]));
}


