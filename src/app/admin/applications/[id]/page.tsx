"use client";

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/auth-context';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';

import { StatusBadge } from '@/components/application/status-badge';
import ReassignmentPanel, { type BusData as RPBusData, type StudentData as RPStudentData } from '@/components/smart-allocation/ReassignmentPanel';
import { useToast } from '@/contexts/toast-context';
import { invalidateCollectionCache } from '@/hooks/usePaginatedCollection';
import { downloadFile } from '@/lib/download-utils';
import { safeImageSrc, safeMailtoHref, safeTelHref } from '@/lib/security/url-sanitizer';
import { Application } from '@/lib/types/application';
import { cn } from '@/lib/utils';
import { isUpcomingApplication } from '@/lib/utils/application-eligibility';
import { deriveAcademicLifecycle } from '@/lib/utils/deadline-computation';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Briefcase,
  Bus as BusIcon,
  Calendar,
  CalendarDays,
  CheckCircle,
  Clock,
  Copy,
  CreditCard,
  Download,
  FileText,
  Hash,
  Loader2,
  Mail,
  Phone,
  RefreshCw,
  ShieldCheck,
  User as UserIcon,
  XCircle
} from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';


export default function AdminApplicationDetailPage() {
  const { currentUser, userData, loading } = useAuth();
  const router = useRouter();
  const params = useParams();
  const { showToast } = useToast();
  const applicationId = params?.id as string;

  const [application, setApplication] = useState<Application | null>(null);
  const [loadingApp, setLoadingApp] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [rejectDialogOpen, setRejectDialogOpen] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [receiptModalOpen, setReceiptModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busData, setBusData] = useState<any>(null);
  const [routeData, setRouteData] = useState<any>(null);
  const [downloadingReceipt, setDownloadingReceipt] = useState(false);
  const [yearlyBusFee, setYearlyBusFee] = useState<number>(1200);
  const [driverData, setDriverData] = useState<any>(null);
  const [verifierData, setVerifierData] = useState<any>(null);
  const [routeError, setRouteError] = useState(false);
  const [paymentData, setPaymentData] = useState<any>(null);
  const [fetchingPayment, setFetchingPayment] = useState(false);
  const [verifyingPayment, setVerifyingPayment] = useState(false);

  const [sessionStartYear, setSessionStartYear] = useState<number>(0);
  const [sessionEndYear, setSessionEndYear] = useState<number>(0);
  const [pendingStartYear, setPendingStartYear] = useState<number | null>(null);
  const [startYearCountdown, setStartYearCountdown] = useState<number>(0);
  const [showWorstCaseDialog, setShowWorstCaseDialog] = useState(false);
  const [approveConfirmOpen, setApproveConfirmOpen] = useState(false);

  useEffect(() => {
    if (pendingStartYear === null || startYearCountdown <= 0) return;
    const timer = setTimeout(() => {
      setStartYearCountdown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearTimeout(timer);
  }, [pendingStartYear, startYearCountdown]);
  const [deadlineConfig, setDeadlineConfig] = useState<any>(null);
  const [stagedBus, setStagedBus] = useState<{ busId: string; busNumber: string; routeId: string; routeName: string } | null>(null);

  useEffect(() => {
    if (applicationId) {
      const staged = sessionStorage.getItem(`staged_bus_${applicationId}`);
      if (staged) {
        try {
          setStagedBus(JSON.parse(staged));
        } catch (e) {
          console.error('Failed to parse staged bus', e);
        }
      }
    }
  }, [applicationId]);

  const [reassignmentTarget, setReassignmentTarget] = useState<{
    item: any;
    busId: string;
    busData: RPBusData;
    busStudents: RPStudentData[];
    isApplicantMode?: boolean;
  } | null>(null);
  const [showAlternateBusDialog, setShowAlternateBusDialog] = useState(false);
  const [alternateBuses, setAlternateBuses] = useState<RPBusData[]>([]);
  const [reassigningApplicant, setReassigningApplicant] = useState<string | null>(null);
  const [allBuses, setAllBuses] = useState<RPBusData[]>([]);
  const [allRoutes, setAllRoutes] = useState<any[]>([]);
  const [loadingReassignmentData, setLoadingReassignmentData] = useState(false);

  const capacityStatus = useMemo(() => {
    if (!application || !busData) {
      return { needsCapacityReview: false, reassignmentReason: 'no_issue' as const };
    }

    if (stagedBus) {
      return { needsCapacityReview: false, reassignmentReason: 'no_issue' as const };
    }

    // Future-session applications do not consume a seat on the current year's bus;
    // their seat availability is checked automatically when the new session activates.
    if (sessionStartYear > 0 && deadlineConfig) {
      const ref = new Date();
      const curYear = ref.getFullYear();
      const sMonth = deadlineConfig.academicSessionStart?.month ?? 6;
      const sDay = deadlineConfig.academicSessionStart?.day ?? 1;
      const curSessionStart = new Date(curYear, sMonth, sDay, 0, 0, 0, 0);
      const baseYear = ref.getTime() >= curSessionStart.getTime() ? curYear : curYear - 1;
      if (sessionStartYear > baseYear) {
        return { needsCapacityReview: false, reassignmentReason: 'no_issue' as const };
      }
    }

    const studentShift = (application.formData?.shift || 'Morning').toLowerCase();
    const totalCapacity = busData.totalCapacity || busData.capacity || 50;

    let shiftLoad = 0;
    if (studentShift === 'morning') {
      shiftLoad = busData.load?.morningCount ?? busData.morningLoad ?? 0;
    } else if (studentShift === 'evening') {
      shiftLoad = busData.load?.eveningCount ?? busData.eveningLoad ?? 0;
    } else {
      const morningLoad = busData.load?.morningCount ?? busData.morningLoad ?? 0;
      const eveningLoad = busData.load?.eveningCount ?? busData.eveningLoad ?? 0;
      shiftLoad = Math.max(morningLoad, eveningLoad);
    }

    const availableSeats = totalCapacity - shiftLoad;
    const isFull = availableSeats <= 0;

    if (!isFull) {
      return { needsCapacityReview: false, reassignmentReason: 'no_issue' as const };
    }

    // Bus is full, check for alternative buses serving this stop in the same shift
    const stop_name = application.formData?.stop_name || '';
    const normalizedStopName = stop_name.toLowerCase().trim();

    // Find routes that serve this stop
    const matchingRouteIds: string[] = [];
    allRoutes.forEach((route: any) => {
      const route_stops = route.stops || [];
      const hasStop = route_stops.some((stop: any) => {
        const routeStopId = (stop.stop_name || stop.id || stop.name || '').toLowerCase().trim();
        const routeStopName = (stop.name || stop.stop_name || '').toLowerCase().trim();
        return routeStopId === normalizedStopName || routeStopName === normalizedStopName;
      });
      if (hasStop) {
        matchingRouteIds.push(route.routeId || route.id);
      }
    });

    // Find alternative buses
    const alternativeBuses = allBuses.filter((bus: any) => {
      const busIdVal = bus.id || bus.busId;
      const currentBusIdVal = busData.id || busData.busId;
      if (busIdVal === currentBusIdVal) return false;
      if (!matchingRouteIds.includes(bus.routeId)) return false;

      // Check shift compatibility
      const busShift = (bus.shift || 'Both').toLowerCase();
      if (studentShift === 'morning' && busShift !== 'morning' && busShift !== 'both') return false;
      if (studentShift === 'evening' && busShift !== 'evening' && busShift !== 'both') return false;

      // Check capacity
      const altTotalCapacity = bus.capacity || bus.totalCapacity || 50;
      let altShiftLoad = 0;
      if (studentShift === 'morning') {
        altShiftLoad = bus.load?.morningCount ?? bus.morningLoad ?? 0;
      } else if (studentShift === 'evening') {
        altShiftLoad = bus.load?.eveningCount ?? bus.eveningLoad ?? 0;
      } else {
        const morningLoad = bus.load?.morningCount ?? bus.morningLoad ?? 0;
        const eveningLoad = bus.load?.eveningCount ?? bus.eveningLoad ?? 0;
        altShiftLoad = Math.max(morningLoad, eveningLoad);
      }
      const altAvailableSeats = altTotalCapacity - altShiftLoad;
      return altAvailableSeats > 0;
    });

    if (alternativeBuses.length > 0) {
      return { needsCapacityReview: true, reassignmentReason: 'bus_full_alternatives_exist' as const };
    } else {
      return { needsCapacityReview: true, reassignmentReason: 'bus_full_only_option' as const };
    }
  }, [application, busData, allBuses, allRoutes, stagedBus, sessionStartYear, deadlineConfig]);

  const isReassignmentRequired = capacityStatus.needsCapacityReview;

  const openReassignment = async () => {
    if (!application || !busData) return;
    setLoadingReassignmentData(true);
    try {
      const studentAssignedBusId = application.formData?.busId || application.formData?.busId || application.formData?.routeId?.replace('route_', 'bus_') || '';

      const authToken = await currentUser?.getIdToken();
      const studentsRes = await fetch('/api/students?busId=' + encodeURIComponent(studentAssignedBusId), {
        headers: { 'Authorization': `Bearer ${authToken}` }
      });
      const studentsJson = await studentsRes.json();
      const busStudents: RPStudentData[] = (Array.isArray(studentsJson) ? studentsJson : []).map((s: any) => ({
        id: s.id || '',
        fullName: s.name || s.id || '',
        enrollmentId: s.enrollmentId,
        stop_name: s.stop_name || '',
        busId: s.busId || s.busId || studentAssignedBusId,
        shift: s.shift,
        semester: s.semester,
        phone: s.phone,
        photoURL: s.profilePhotoUrl,
      }));

      let rpBuses = allBuses;
      if (rpBuses.length === 0) {
        const [routesRes, busesRes] = await Promise.all([
          fetch('/api/routes', { headers: { 'Authorization': `Bearer ${authToken}` } }),
          fetch('/api/buses', { headers: { 'Authorization': `Bearer ${authToken}` } })
        ]);
        const routesJson = routesRes.ok ? await routesRes.json().catch(() => ([])) : [];
        const routesList = Array.isArray(routesJson) ? routesJson : (routesJson.routes || []);
        const busesJson = busesRes.ok ? await busesRes.json().catch(() => ({})) : {};
        const busesList = Array.isArray(busesJson) ? busesJson : (busesJson.buses || []);
        rpBuses = busesList.map((b: any) => {
          const matchedRoute = routesList.find((r: any) => r.routeId === b.routeId || r.id === b.routeId);
          const rawStops = matchedRoute?.stops || b.route?.stops || b.stops || [];
          const stops = rawStops.map((s: any) => ({
            id: s.id || s.stop_name || s.name || '',
            name: s.name || s.stop_name || s.id || '',
            sequence: s.sequence ?? 0,
          }));
          return {
            id: b.id || '',
            busNumber: b.busNumber || b.id || '',
            routeId: b.routeId,
            routeName: b.routeName || matchedRoute?.routeName || (b.route?.routeName) || '',
            currentMembers: b.currentMembers || 0,
            capacity: b.capacity || b.totalCapacity || 55,
            shift: b.shift || 'both',
            stops,
            load: b.load || { morningCount: 0, eveningCount: 0 },
            route: matchedRoute || b.route || null,
          };
        });
        setAllBuses(rpBuses);
      }

      const currentBusRpb = rpBuses.find(b => b.id === studentAssignedBusId) || {
        id: studentAssignedBusId,
        busNumber: busData.busNumber || `Bus-${studentAssignedBusId}`,
        capacity: busData.capacity || busData.totalCapacity || 55,
        currentMembers: busData.currentMembers || 0,
        shift: busData.shift || 'both',
        stops: [],
        load: busData.load || { morningCount: 0, eveningCount: 0 },
      };

      // Always open the standard ReassignmentPanel UI with the applicant only,
      // so the admin can change the applicant's bus, shift, or stop without
      // disrupting any already-enrolled students.
      const rawApplicantStop =
        application.formData?.stop_name ||
        (application.formData as any)?.stopName ||
        (application.formData as any)?.pickupPoint ||
        (application as any)?.stop_name ||
        '';
      let resolvedApplicantStop = rawApplicantStop;
      if (rawApplicantStop && routeData?.stops?.length) {
        const matched = routeData.stops.find((s: any) =>
          s.id === rawApplicantStop || s.stop_name === rawApplicantStop || s.name === rawApplicantStop
        );
        if (matched) resolvedApplicantStop = matched.name || matched.stop_name || rawApplicantStop;
      }

      const applicantStudent: RPStudentData = {
        id: application.applicationId || application.applicantUid || 'applicant',
        fullName: application.formData?.fullName || application.applicantEmail || 'Applicant',
        enrollmentId: application.formData?.enrollmentId,
        stop_name: resolvedApplicantStop,
        busId: studentAssignedBusId,
        shift: application.formData?.shift || 'Morning',
        semester: application.formData?.semester,
        phone: application.formData?.phoneNumber,
        photoURL: application.formData?.profilePhotoUrl,
      };

      setReassignmentTarget({
        item: application,
        busId: studentAssignedBusId,
        busData: currentBusRpb,
        busStudents: [applicantStudent],
        isApplicantMode: true,
      });
    } catch (err: any) {
      showToast(err?.message || 'Failed to load reassignment data', 'error');
    } finally {
      setLoadingReassignmentData(false);
    }
  };

  const handleApplicantReassign = async (assignment: {
    busId: string;
    routeId?: string;
    stopName?: string;
    shift?: string;
    busNumber: string;
  }) => {
    if (!applicationId || !currentUser) return;
    const token = await currentUser.getIdToken();
    const res = await fetch(`/api/applications/${encodeURIComponent(String(applicationId))}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        busId: assignment.busId,
        routeId: assignment.routeId,
        stopName: assignment.stopName,
        shift: assignment.shift,
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(json?.error || 'Failed to reassign applicant');
    }
    showToast(`Applicant reassigned to ${assignment.busNumber}`, 'success');
    window.location.reload();
  };

  const handleReassignmentSuccess = async () => {
    setReassignmentTarget(null);
    showToast('Reassignment completed successfully.', 'success');
    invalidateCollectionCache('applications');
    invalidateCollectionCache('buses');
    await loadApplication();
  };


      useEffect(() => {
        const fetchDeadlineConfig = async () => {
          try {
            const response = await fetch('/api/settings/deadline-config');
            if (response.ok) {
              const data = await response.json();
              setDeadlineConfig(data.config);
            }
          } catch (error) {
            console.error('Error fetching deadline config:', error);
          }
        };
        fetchDeadlineConfig();
      }, []);

      const getCurrentAcademicSessionStartYear = () => {
        if (!deadlineConfig) return new Date().getFullYear();
        const referenceDate = new Date();
        const currentYear = referenceDate.getFullYear();
        const startMonth = deadlineConfig.academicSessionStart?.month ?? 6;
        const startDay = deadlineConfig.academicSessionStart?.day ?? 1;
        const anchorDate = new Date(currentYear, startMonth, startDay, 0, 0, 0, 0);
        if (referenceDate.getTime() >= anchorDate.getTime()) {
          return currentYear;
        } else {
          return currentYear - 1;
        }
      };

      const sessionStartYearBase = getCurrentAcademicSessionStartYear();
      const nextSessionStartYear = sessionStartYearBase + 1;

      const getDerivedValidUntilText = () => {
        if (!deadlineConfig) return 'Loading...';
        const startMonth = deadlineConfig.academicSessionStart?.month ?? 6;
        const startDay = deadlineConfig.academicSessionStart?.day ?? 1;
        const lifecycle = deriveAcademicLifecycle(startMonth, startDay, sessionEndYear);
        const date = lifecycle.expiry;

        const day = date.getUTCDate();
        const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
        const month = monthNames[date.getUTCMonth()];
        const year = date.getUTCFullYear();

        let hours = date.getUTCHours();
        const minutes = date.getUTCMinutes();
        const ampm = hours >= 12 ? 'PM' : 'AM';
        hours = hours % 12;
        hours = hours ? hours : 12;
        const minutesStr = minutes < 10 ? '0' + minutes : minutes;

        return `${day} ${month} ${year}, ${hours}:${minutesStr} ${ampm}`;
      };

      const originalStartYear = application?.formData?.sessionInfo?.sessionStartYear || 0;
      const originalEndYear = application?.formData?.sessionInfo?.sessionEndYear || 0;
      const hasUnsavedChanges = application ? (
        (sessionStartYear !== 0 && sessionStartYear !== Number(originalStartYear)) ||
        (sessionEndYear !== 0 && sessionEndYear !== Number(originalEndYear))
      ) : false;


      const copyToClipboard = async (text: string) => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        showToast('Copied to clipboard!', 'success');
        setTimeout(() => setCopied(false), 2000);
      };

      const handleDownloadReceipt = async () => {
        // Priority 1: Professional PDF Receipt from Supabase
        if (paymentData?.paymentId && application?.formData?.paymentInfo?.paymentMode?.toLowerCase() === 'online') {
          try {
            setDownloadingReceipt(true);
            const token = await currentUser?.getIdToken();
            const response = await fetch(`/api/payment/receipt/${paymentData.paymentId}`, {
              headers: { 'Authorization': `Bearer ${token}` }
            });

            if (response.ok) {
              const blob = await response.blob();
              const url = window.URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `Receipt_${application?.formData?.fullName.replace(/\s+/g, '_') || 'Student'}_${paymentData.paymentId}.pdf`;
              document.body.appendChild(a);
              a.click();
              window.URL.revokeObjectURL(url);
              showToast('Payment Receipt downloaded!', 'success');
              setReceiptModalOpen(false);
            } else {
              throw new Error('Failed to generate PDF receipt');
            }
          } catch (error) {
            console.error('Error downloading PDF receipt:', error);
            showToast('Failed to generate Payment Receipt', 'error');
          } finally {
            setDownloadingReceipt(false);
          }
          return;
        }

        // Priority 2: Original Payment Evidence Image
        if (!application?.formData?.paymentInfo?.paymentEvidenceUrl) {
          showToast('No receipt available for this application', 'error');
          return;
        }

        try {
          setDownloadingReceipt(true);
          const evidenceUrl = application.formData.paymentInfo.paymentEvidenceUrl;
          const filename = `${application.formData.fullName.replace(/\s+/g, '_')}_evidence.${evidenceUrl.split('.').pop()?.split('?')[0] || 'jpg'}`;
          await downloadFile(evidenceUrl, filename);
          showToast('Payment evidence downloaded!', 'success');
          setReceiptModalOpen(false);
        } catch (error) {
          console.error('Error downloading evidence:', error);
          showToast('Failed to download payment evidence', 'error');
        } finally {
          setDownloadingReceipt(false);
        }
      };

      useEffect(() => {
        const fetchBusFee = async () => {
          try {
            const response = await fetch('/api/settings/bus-fees');
            if (response.ok) {
              const data = await response.json();
              setYearlyBusFee(data.amount || 1200);
            }
          } catch (error) {
            console.error('Error fetching bus fee:', error);
          }
        };
        fetchBusFee();
      }, []);

      useEffect(() => {
        if (!loading) {
          if (!currentUser || !userData || !['admin', 'moderator'].includes(userData.role)) {
            router.push('/login');
            return;
          }
          loadApplication();
        }
      }, [loading, currentUser, userData, router, applicationId]);

      const fetchPaymentData = async (studentUid: string, token: string) => {
        try {
          setFetchingPayment(true);
          // Use the transactions API to find payments for this student UID
          const response = await fetch(`/api/payment/transactions?studentUid=${studentUid}`, {
            headers: { 'Authorization': `Bearer ${token}` }
          });

          if (response.ok) {
            const data = await response.json();
            // Look for the most recent completed payment
            if (data.transactions && data.transactions.length > 0) {
              const mainPayment = data.transactions.find((t: any) => (t.status || '').toLowerCase() === 'completed') || data.transactions[0];
              setPaymentData(mainPayment);
              console.log('✅ Linked payment record found:', mainPayment.paymentId);
            }
          }
        } catch (error) {
          console.error('Error fetching payment data:', error);
        } finally {
          setFetchingPayment(false);
        }
      };

      const loadApplication = async () => {
        try {
          const token = await currentUser?.getIdToken();
          if (!token) return;

          const response = await fetch(`/api/applications/${applicationId}`, {
            headers: { 'Authorization': `Bearer ${token}` }
          });

          if (response.ok) {
            const data = await response.json();
            setApplication(data.application);
            if (data.application?.formData?.sessionInfo) {
              setSessionStartYear(Number(data.application.formData.sessionInfo.sessionStartYear) || new Date().getFullYear());
              setSessionEndYear(Number(data.application.formData.sessionInfo.sessionEndYear) || (Number(data.application.formData.sessionInfo.sessionStartYear) || new Date().getFullYear()) + 1);
            }


            // Fetch bus, route, and verifier data in parallel
            const promises = [];
            const studentAssignedBusId = data.application.formData?.busId || data.application.formData?.busId;
            const routeId = data.application.formData?.routeId || data.application.formData?.routeId;
            if ((routeId || studentAssignedBusId) && token) {
              promises.push(fetchBusAndRouteData(routeId, studentAssignedBusId, token));
            }

            const verifiedById = data.application.verifiedById || data.application.verifiedBy;
            if (verifiedById && token) {
              promises.push(fetchVerifierData(verifiedById, token));
            }

            // Prefetch buses and routes for capacity check
            const loadBusesAndRoutes = async () => {
              try {
                const authToken = await currentUser?.getIdToken();
                const [busesRes, routesRes] = await Promise.all([
                  fetch('/api/buses', { headers: { 'Authorization': `Bearer ${authToken}` } }),
                  fetch('/api/routes', { headers: { 'Authorization': `Bearer ${authToken}` } })
                ]);
                const busesJson = busesRes.ok ? await busesRes.json().catch(() => ({})) : {};
                const routesJson = routesRes.ok ? await routesRes.json().catch(() => ([])) : [];
                const busesList = Array.isArray(busesJson) ? busesJson : (busesJson.buses || []);
                const routesList = Array.isArray(routesJson) ? routesJson : (routesJson.routes || []);
                const rpBuses: RPBusData[] = busesList.map((bdata: any) => {
                  const route = routesList.find((r: any) => r.id === bdata.routeId);
                  const rawStops = route?.stops || bdata.route?.stops || bdata.stops || [];
                  const stops = rawStops.map((s: any) => ({
                    id: s.id || s.stop_name || s.name || '',
                    name: s.name || s.stop_name || s.id || '',
                    sequence: s.sequence ?? 0,
                  }));
                  return {
                    id: bdata.id || '',
                    busNumber: bdata.busNumber || bdata.id || '',
                    routeId: bdata.routeId || '',
                    routeName: bdata.routeName || route?.routeName || route?.name || '',
                    currentMembers: bdata.currentMembers || 0,
                    capacity: bdata.capacity || bdata.totalCapacity || 55,
                    shift: bdata.shift || 'both',
                    stops,
                    load: bdata.load || { morningCount: 0, eveningCount: 0 },
                    route: route || bdata.route || null,
                  };
                });
                setAllBuses(rpBuses);
                setAllRoutes(routesList);
              } catch (e) {
                console.error('Error prefetching buses and routes:', e);
              }
            };
            promises.push(loadBusesAndRoutes());

            await Promise.all(promises);

            // Fetch payment data from Supabase separately
            fetchPaymentData(data.application.applicantUid, token);
          } else {
            showToast('Application not found', 'error');
            router.push('/admin/applications');
          }
        } catch (error) {
          console.error('Error loading application:', error);
          showToast('Failed to load application', 'error');
        } finally {
          setLoadingApp(false);
        }
      };

      const handleVerifyPayment = async () => {
        setVerifyingPayment(true);
        try {
          const token = await currentUser?.getIdToken();
          if (!token) return;

          const response = await fetch(`/api/payment/recover?studentUid=${application?.applicantUid || applicationId}`, {
            headers: { 'Authorization': `Bearer ${token}` }
          });

          if (response.ok) {
            const data = await response.json();
            if (data.success && (data.status === 'success' || data.status === 'already_processed')) {
              showToast('Payment verified successfully!', 'success');
              loadApplication();
            } else {
              showToast(data.message || 'Payment status could not be verified.', 'info');
            }
          } else {
            showToast('Failed to contact verification gateway.', 'error');
          }
        } catch (error) {
          console.error('Error verifying payment:', error);
          showToast('An error occurred during verification.', 'error');
        } finally {
          setVerifyingPayment(false);
        }
      };

      const fetchBusAndRouteData = async (routeId: string | undefined, busId: string | undefined, token: string) => {
        try {
          // Fetch bus and route data in parallel if we have IDs
          const promises: Promise<Response | null>[] = [];

          if (busId) {
            promises.push(fetch(`/api/buses/${busId}`, {
              headers: { 'Authorization': `Bearer ${token}` }
            }).catch(() => null));
          } else if (routeId) {
            promises.push(fetch(`/api/buses?routeId=${routeId}`, {
              headers: { 'Authorization': `Bearer ${token}` }
            }).catch(() => null));
          } else {
            promises.push(Promise.resolve(null));
          }

          if (routeId) {
            promises.push(fetch(`/api/routes/${routeId}`, {
              headers: { 'Authorization': `Bearer ${token}` }
            }).catch(() => null));
          } else {
            promises.push(Promise.resolve(null));
          }

          const [busResponse, routeResponse] = await Promise.all(promises);

          if (busResponse?.ok) {
            const busResult = await busResponse.json();
            // Handle both point endpoints and list endpoints
            // Bus API can return { bus: ... }, { buses: [...] }, or the bus object directly
            const bus = busResult.bus || (busResult.buses && busResult.buses.length > 0 ? busResult.buses[0] : (busResult.busId ? busResult : null));
            if (bus) {
              setBusData(bus);

              // Fetch driver data if assignedDriverId or activeDriverId exists
              const driverId = bus.assignedDriverId || bus.activeDriverId;
              if (driverId) {
                await fetchDriverData(driverId, token);
              }
            }
          }

          if (routeResponse?.ok) {
            const routeResult = await routeResponse.json();
            setRouteData(routeResult.route);
            setRouteError(false);
          } else if (routeId) {
            console.warn(`Route ${routeId} not found (Status: ${routeResponse?.status})`);
            setRouteError(true);
          }
        } catch (error) {
          console.error('Error fetching bus/route data:', error);
          // Determine if this was a route error vs network error
          setRouteError(true);
        }
      };

      const fetchDriverData = async (driverId: string, token: string) => {
        try {
          const driverResponse = await fetch(`/api/drivers/${driverId}`, {
            headers: { 'Authorization': `Bearer ${token}` }
          });

          if (driverResponse.ok) {
            const driverResult = await driverResponse.json();
            setDriverData(driverResult.driver);
          }
        } catch (error) {
          console.error('Error fetching driver data:', error);
        }
      };

      const fetchVerifierData = async (verifiedById: string, token: string) => {
        if (!verifiedById) return;

        // Special handling for system-verified applications (online payments)
        if (verifiedById === 'system_online_payment') {
          setVerifierData({
            name: 'Automated System',
            employeeId: 'ONLINE-PAY',
            role: 'system'
          });
          return;
        }

        // Special handling for offline submission bypass
        if (verifiedById === 'system_offline_submission_bypass') {
          setVerifierData({
            name: 'Offline Submission Bypass',
            employeeId: 'SYSTEM-BYPASS',
            role: 'system'
          });
          return;
        }

        try {
          console.log('🔍 Fetching verifier with ID:', verifiedById);
          // Look up in moderators collection
          const verifierResponse = await fetch(`/api/moderators/${verifiedById}`, {
            headers: { 'Authorization': `Bearer ${token}` }
          });

          if (verifierResponse.ok) {
            const verifierResult = await verifierResponse.json();
            console.log('✅ Verifier API Response:', verifierResult);
            // Moderator API returns the moderator object directly
            setVerifierData(verifierResult);
          } else {
            console.warn('⚠️ Verifier API failed:', verifierResponse.status);
          }
        } catch (error) {
          console.error('❌ Error fetching verifier data:', error);
        }
      };

      const [capacityWarningOpen, setCapacityWarningOpen] = useState(false);
      const [warningType, setWarningType] = useState<'yellow' | 'red' | null>(null);
      const [pendingUseModified, setPendingUseModified] = useState(false);

      const checkCapacityAndApprove = (useModified: boolean) => {
        if (stagedBus) {
          // Staged bus chosen, bypass original capacity check
          handleApprove(useModified);
          return;
        }
        const effectiveStartYear = useModified ? sessionStartYear : Number(originalStartYear);
        if (effectiveStartYear > 0 && effectiveStartYear > sessionStartYearBase) {
          // Future-session application does not occupy a seat on today's bus
          handleApprove(useModified);
          return;
        }
        if (busData) {
          const capacity = Number(busData.capacity || 0);
          const current = Number(busData.currentMembers || 0);
          const freeSeats = capacity - current;

          if (capacity <= current) {
            setWarningType('red');
            setPendingUseModified(useModified);
            setCapacityWarningOpen(true);
            return;
          } else if (freeSeats > 0 && freeSeats <= 5) {
            setWarningType('yellow');
            setPendingUseModified(useModified);
            setCapacityWarningOpen(true);
            return;
          }
        }
        handleApprove(useModified);
      };

      const handleApprove = async (useModified = false) => {
        if (!userData) return;

        // If we have bus data but routeError is true, it's a minor inconsistency
        // We only block if BOTH are missing and it's a new assignment
        if (routeError && !busData && !stagedBus) {
          showToast('Cannot approve: The assigned route does not exist. Please reassign the route first.', 'error');
          return;
        }

        setProcessing(true);
        try {
          const token = await currentUser?.getIdToken();

          const body: any = {
            applicationId,
            studentUid: applicationId
          };

          if (stagedBus) {
            body.overrideBusId = stagedBus.busId;
          }

          if (useModified) {
            body.sessionStartYear = sessionStartYear;
            body.sessionEndYear = sessionEndYear;
          }

          // Use the standard approve endpoint that includes email notification
          const response = await fetch('/api/applications/approve-unauth', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify(body)
          });

          if (response.ok) {
            // Clear staged bus selection if any
            sessionStorage.removeItem(`staged_bus_${applicationId}`);

            let busLabel = '';
            let routeLabel = '';
            if (stagedBus) {
              const busNum = stagedBus.busId.replace(/[^0-9]/g, '');
              busLabel = `Bus-${busNum || stagedBus.busId} (${stagedBus.busNumber})`;
              const routeNum = stagedBus.routeId.replace(/[^0-9]/g, '');
              routeLabel = `Route-${routeNum || stagedBus.routeId}`;
            } else if (busData) {
              const busId = busData.id || busData.busId || '';
              const busNum = busId.replace(/[^0-9]/g, '');
              busLabel = `Bus-${busNum || busId} (${busData.busNumber})`;
              const routeId = application?.formData?.routeId || routeData?.routeId || '';
              const routeNum = routeId.replace(/[^0-9]/g, '');
              routeLabel = `Route-${routeNum || routeId}`;
            }

            const msg = busLabel
              ? `Application approved successfully with ${busLabel}${routeLabel ? ` on ${routeLabel}` : ''}! Student notified via email.`
              : 'Application approved successfully! Student notified via email.';

            showToast(msg, 'success');
            invalidateCollectionCache('applications');
            invalidateCollectionCache('buses');
            router.push('/admin/applications');
          } else {
            const errorData = await response.json();
            throw new Error(errorData.error || 'Failed to approve application');
          }
        } catch (error: any) {
          console.error('Error approving application:', error);
          showToast(error.message || 'Failed to approve application', 'error');
        } finally {
          setProcessing(false);
        }
      };

      const handleReject = async () => {
        if (!userData) return;

        if (!rejectionReason.trim()) {
          showToast('Please provide a reason for rejection', 'error');
          return;
        }

        setProcessing(true);
        try {
          const token = await currentUser?.getIdToken();

          // Use the standard reject endpoint that includes email notification with reason
          const response = await fetch('/api/applications/reject-unauth', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({
              applicationId,
              studentUid: applicationId,
              reason: rejectionReason
            })
          });

          if (response.ok) {
            // Clear staged bus selection if any
            sessionStorage.removeItem(`staged_bus_${applicationId}`);

            showToast('Application rejected and student notified.', 'success');
            setRejectDialogOpen(false);
            setRejectionReason('');
            invalidateCollectionCache('applications');
            invalidateCollectionCache('buses');
            router.push('/admin/applications');
          } else {
            const errorData = await response.json();
            throw new Error(errorData.error || 'Failed to reject application');
          }
        } catch (error: any) {
          console.error('Error rejecting application:', error);
          showToast(error.message || 'Failed to reject application', 'error');
        } finally {
          setProcessing(false);
        }
      };

      if (loading && !currentUser) {
        return (
          <div className="itms-admin-container space-y-6 animate-pulse">
            <div className="h-9 w-44 bg-zinc-800 rounded-lg mb-6" />
            <div className="h-64 bg-zinc-900/50 border border-zinc-800 rounded-xl" />
          </div>
        );
      }

      if (loadingApp) {
        return (
          <div className="itms-admin-container space-y-6">
            <div className="itms-page-header-container max-w-7xl mx-auto">
              <div className="flex justify-between items-center mb-6">
                <Link href="/admin/applications">
                  <Button variant="ghost" size="sm" className="gap-2 bg-secondary/80 hover:bg-secondary text-secondary-foreground border border-border/50 rounded-lg transition-colors shadow-sm">
                    <ArrowLeft className="h-4 w-4" />
                    Back to Applications
                  </Button>
                </Link>
              </div>
            </div>
            <div className="max-w-7xl mx-auto pb-20">
              <div className="bg-white dark:bg-[#12131A] rounded-[20px] shadow-lg dark:shadow-2xl border border-slate-200 dark:border-white/5 p-8 space-y-6 animate-pulse">
                <div className="h-20 bg-white/5 rounded-xl" />
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="h-48 bg-white/5 rounded-xl" />
                  <div className="h-48 bg-white/5 rounded-xl" />
                </div>
                <div className="h-64 bg-white/5 rounded-xl" />
              </div>
            </div>
          </div>
        );
      }

      if (!application) {
        return (
          <div className="mt-15 text-center py-12">
            <p className="text-gray-600 dark:text-gray-400">Application not found</p>
          </div>
        );
      }

      return (
        <div className="itms-admin-container space-y-6">
          {/* Header */}
          <div className="itms-page-header-container max-w-7xl mx-auto">
            <div className="flex justify-between items-center mb-6">
              <Link href={userData?.role === 'moderator' ? '/moderator/applications' : '/admin/applications'}>
                <Button variant="ghost" size="sm" className="gap-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 dark:bg-white/5 dark:hover:bg-white/10 dark:text-zinc-200 dark:border-white/10 rounded-lg transition-colors shadow-sm cursor-pointer">
                  <ArrowLeft className="h-4 w-4" />
                  Back to Applications
                </Button>
              </Link>
            </div>
          </div>

          <div className="max-w-7xl mx-auto pb-20">
            {/* ONE Single Large Container */}
            <div className="bg-white dark:bg-[#12131A] rounded-[20px] shadow-lg dark:shadow-2xl border border-slate-200 dark:border-white/5 overflow-hidden">

              {/* SECTION 1 — TOP HERO CARD */}
              <div className="p-1">
                <div className="overflow-hidden">
                  <div className="p-8">
                    <div className="flex flex-col md:flex-row gap-8">
                      {/* Premium Profile Photo */}
                      <div className="flex justify-center md:justify-start">
                        <div className="relative w-32 h-32">
                          {/* Multi-layered glow effect */}
                          <div className="absolute inset-[-8px] rounded-full bg-gradient-to-tr from-purple-500/30 via-indigo-500/20 to-blue-500/30 blur-xl opacity-60 transition-opacity"></div>
                          <div className="absolute inset-[-2px] rounded-full bg-gradient-to-tr from-purple-400/50 via-indigo-400/40 to-blue-400/50 opacity-70"></div>

                          {/* Glass-morphism container */}
                          <div className="relative w-full h-full rounded-full bg-gradient-to-br from-white/10 to-white/5 border-[3px] border-white/20 p-1 flex items-center justify-center overflow-hidden z-10 shadow-2xl">
                            {(() => {
                              const validPhotoUrl = safeImageSrc(application.formData?.profilePhotoUrl, '');
                              if (validPhotoUrl) {
                                return (
                                  <div className="w-full h-full rounded-full overflow-hidden ring-2 ring-white/10">
                                    <img
                                      src={validPhotoUrl}
                                      alt={application.formData?.fullName}
                                      className="w-full h-full object-cover rounded-full"
                                    />
                                  </div>
                                );
                              }
                              const name = (application.formData?.fullName || 'S').trim();
                              const initial = name.charAt(0).toUpperCase() || 'S';
                              const palettes = [
                                'from-blue-500 to-blue-700',
                                'from-emerald-500 to-teal-700',
                                'from-amber-500 to-orange-600',
                                'from-sky-500 to-cyan-700',
                                'from-rose-500 to-red-600',
                                'from-teal-500 to-emerald-700',
                              ];
                              const bgGradient = palettes[initial.charCodeAt(0) % palettes.length];
                              return (
                                <div
                                  className={`w-full h-full rounded-full bg-gradient-to-br ${bgGradient} flex items-center justify-center select-none shadow-inner`}
                                  aria-label={name}
                                >
                                  <span className="text-4xl font-bold text-white tracking-tight">
                                    {initial}
                                  </span>
                                </div>
                              );
                            })()}
                          </div>

                          {/* Verified/Status badge - positioned more centered */}
                          <div className={`absolute bottom-0 right-1 w-9 h-9 rounded-full border-4 border-[#12131A] flex items-center justify-center shadow-xl z-20 ${application.state === 'rejected' ? 'bg-gradient-to-br from-red-500 to-rose-600' : 'bg-gradient-to-br from-emerald-400 to-teal-500'
                            }`}>
                            {application.state === 'rejected' ? <AlertTriangle className="h-5 w-5 text-white" /> : <ShieldCheck className="h-5 w-5 text-white" />}
                          </div>
                        </div>
                      </div>

                      {/* Student Info */}
                      <div className="flex-1 space-y-4">
                        <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                          <h1 className="text-3xl font-bold text-slate-900 dark:text-white tracking-tight">
                            {application.formData?.fullName}
                          </h1>
                          <StatusBadge status={
                            application.state === 'approved' ? 'approved' :
                              application.state === 'rejected' ? 'rejected' :
                                application.state === 'submitted' ? 'submitted' :
                                  'pending'
                          } />
                        </div>

                        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 text-slate-700 dark:text-zinc-400 text-[13px] font-medium">
                          <div className="flex items-center gap-2 bg-slate-100 dark:bg-white/5 px-2.5 py-1 rounded-md border border-slate-200 dark:border-white/5">
                            <Hash className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                            <span className="font-mono text-slate-800 dark:text-zinc-200">{application.formData?.enrollmentId}</span>
                            <button
                              onClick={() => copyToClipboard(application.formData?.enrollmentId)}
                              className="text-slate-500 hover:text-slate-900 dark:text-zinc-500 dark:hover:text-white transition-colors ml-1 cursor-pointer"
                            >
                              {copied ? <CheckCircle className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                            </button>
                          </div>
                          <div className="flex items-center gap-2">
                            <Phone className="h-3.5 w-3.5 text-slate-500 dark:text-zinc-500" />
                            <a href={safeTelHref(application.formData?.phoneNumber) ?? undefined} className="hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors">
                              {application.formData?.phoneNumber}
                            </a>
                          </div>
                          <div className="flex items-center gap-2">
                            <Mail className="h-3.5 w-3.5 text-slate-500 dark:text-zinc-500" />
                            <a href={safeMailtoHref(application.email || application.formData?.email) ?? undefined} className="hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors">
                              {(() => {
                                const email = application.email || application.formData?.email;
                                return (typeof email === 'string' && email.includes('@')) ? email : '—';
                              })()}
                            </a>
                          </div>
                        </div>

                        {/* Chips */}
                        <div className="flex flex-wrap gap-2 pt-1">
                          <Badge variant="outline" className="bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-300 dark:border-indigo-500/20 px-3 py-1 font-medium">
                            <Briefcase className="h-3 w-3 mr-2" />
                            {application.formData?.department}
                          </Badge>
                          <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/20 px-3 py-1 font-medium">
                            <Calendar className="h-3 w-3 mr-2" />
                            Semester {application.formData?.semester}
                          </Badge>
                          <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-500/10 dark:text-purple-300 dark:border-purple-500/20 px-3 py-1 font-medium capitalize">
                            <Clock className="h-3 w-3 mr-2" />
                            {application.formData?.shift || 'Flexible'} Shift
                          </Badge>
                        </div>
                      </div>

                      {/* Action Buttons */}
                      {application.state === 'verified_upcoming' ? (
                        <div className="flex flex-row md:flex-col gap-3 w-full md:w-auto self-center md:self-center mt-4 md:mt-0">
                          <Button
                            disabled
                            className="bg-indigo-600/40 text-white/70 cursor-not-allowed gap-2 h-11 px-6 md:min-w-[140px]"
                            title={application.eligibleApproval ? `Activates on ${new Date(application.eligibleApproval).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}` : 'Awaiting new academic session'}
                          >
                            <Calendar className="h-4 w-4" />
                            Awaiting Activation
                          </Button>
                        </div>
                      ) : application.state === 'submitted' && (
                        <div className="flex flex-row md:flex-col gap-3 w-full md:w-auto self-center md:self-center mt-4 md:mt-0">
                          <Button
                            onClick={() => {
                              if (hasUnsavedChanges) {
                                setApproveConfirmOpen(true);
                              } else {
                                checkCapacityAndApprove(false);
                              }
                            }}
                            disabled={processing || (capacityStatus.needsCapacityReview && !stagedBus)}
                            className={cn(
                              "flex-1 md:flex-none gap-2 h-11 px-6 md:min-w-[120px]",
                              (capacityStatus.needsCapacityReview && !stagedBus)
                                ? "bg-emerald-600/50 text-white/50 cursor-not-allowed shadow-lg shadow-emerald-900/20"
                                : "bg-emerald-600 hover:bg-emerald-700 text-white shadow-xl shadow-emerald-900/10"
                            )}
                          >
                            {processing ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle className="h-4 w-4" />}
                            {isUpcomingApplication(application) ? "Verify" : "Approve"}
                          </Button>
                          {application.formData?.paymentInfo?.paymentMode === 'online' && (
                            <Button
                              onClick={handleVerifyPayment}
                              disabled={verifyingPayment || processing}
                              className="flex-1 md:flex-none bg-indigo-600 hover:bg-indigo-700 text-white shadow-xl shadow-indigo-900/10 gap-2 h-11 px-6 md:min-w-[120px]"
                            >
                              {verifyingPayment ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                              Verify Payment Status
                            </Button>
                          )}
                          <Button
                            variant="destructive"
                            onClick={() => setRejectDialogOpen(true)}
                            disabled={processing}
                            className="flex-1 md:flex-none bg-red-500/10 hover:bg-red-500/20 text-red-500 border border-red-500/20 gap-2 h-11 px-6"
                          >
                            <XCircle className="h-4 w-4" />
                            Reject
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <div className="h-px bg-white/[0.08]" />

              {/* SECTION 2 — INFORMATION GRID (REDESIGNED WITH UNIFIED LAYOUT) */}
              {/* SECTION 2 — INFORMATION GRID (REDESIGNED WITH UNIFIED LAYOUT) */}
              <div className="p-10">
                <div className="grid grid-cols-1 md:grid-cols-[1fr_1px_1fr] gap-10">

                  {/* Column 1: Personal Information */}
                  <div className="flex flex-col gap-8">
                    {/* Title */}
                    <div className="flex items-center gap-2">
                      <div className="h-5 w-1 bg-indigo-500 rounded-full"></div>
                      <h3 className="text-[11px] font-bold text-zinc-500 uppercase tracking-[0.2em]">Personal Information</h3>
                    </div>

                    {/* Content */}
                    <div className="grid grid-cols-2 gap-x-8 gap-y-5">
                      <InfoRow label="Full Name" value={application.formData?.fullName} />
                      <InfoRow label="Enrollment ID" value={application.formData?.enrollmentId} isMono />
                      <InfoRow label="Email" value={(() => {
                        const email = application.email || application.formData?.email;
                        return (typeof email === 'string' && email.includes('@')) ? email : null;
                      })()} />
                      <InfoRow label="Phone" value={application.formData?.phoneNumber} />
                      <InfoRow label="DOB" value={application.formData?.dob} />
                      <InfoRow
                        label="Age"
                        value={(() => {
                          const dob = application.formData?.dob;
                          if (!dob) return '—';
                          const birthDate = new Date(dob);
                          if (isNaN(birthDate.getTime())) return '—';
                          const today = new Date();
                          let age = today.getFullYear() - birthDate.getFullYear();
                          const monthDiff = today.getMonth() - birthDate.getMonth();
                          if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) {
                            age--;
                          }
                          return age.toString();
                        })()}
                      />
                      <InfoRow label="Blood Group" value={application.formData?.bloodGroup} />
                      <InfoRow label="Parent/Guardian" value={application.formData?.parentName} />
                      <InfoRow label="Emergency Contact" value={application.formData?.parentPhone} />
                    </div>
                  </div>

                  {/* Responsive Divider (Horizontal on Mobile, Vertical on Desktop) */}
                  <div className="h-px w-full md:h-auto md:w-px bg-white/[0.06]"></div>

                  {/* Column 2: Service Configuration */}
                  <div className="flex flex-col gap-8">
                    {/* Title */}
                    <div className="flex items-center gap-2 justify-between w-full">
                      <div className="flex items-center gap-2">
                        <div className="h-5 w-1 bg-emerald-500 rounded-full"></div>
                        <h3 className="text-[11px] font-bold text-zinc-500 uppercase tracking-[0.2em]">Service Configuration</h3>
                      </div>
                      {hasUnsavedChanges && (
                        <Badge variant="outline" className="bg-amber-500/10 text-amber-400 border-amber-500/20 text-[10px] py-0.5 px-2 font-medium animate-pulse">
                          Modified
                        </Badge>
                      )}
                    </div>


                    {/* Content */}
                    <div className="grid grid-cols-2 gap-x-8 gap-y-5">
                      <div className="flex flex-col gap-1 min-w-0">
                        <span className="text-sm font-semibold text-slate-500 dark:text-slate-400">Route assignment</span>
                        <div className="flex items-center gap-2">
                          <span className="text-[15px] font-semibold text-slate-900 dark:text-zinc-200">
                            {application.formData?.routeId ? `Route ${application.formData.routeId.replace('route_', '')}` : 'Not Assigned'}
                          </span>
                          {routeError && !application.formData?.busId && !application.formData?.busId && (
                            <Badge variant="destructive" className="h-5 text-[10px] px-1.5 py-0" title="The assigned route doesn't exist or was deleted">
                              <AlertTriangle className="h-3 w-3 mr-1" />
                              Missing
                            </Badge>
                          )}
                        </div>
                      </div>
                      <InfoRow label="Bus Number" value={busData?.busNumber || 'PENDING'} isMono />
                      <InfoRow label="Operating Shift" value={application.formData?.shift || 'Flexible'} />
                      <div className="flex flex-col gap-1.5 min-w-0">
                        <Label className="text-sm font-semibold text-slate-500 dark:text-slate-400">Start Year</Label>
                        <Select
                          value={sessionStartYear.toString()}
                          onValueChange={(value) => {
                            const start = parseInt(value, 10);
                            if (start === sessionStartYear) return;
                            setPendingStartYear(start);
                            setStartYearCountdown(7);
                          }}
                          disabled={application.state !== 'submitted'}
                        >
                          <SelectTrigger className="w-28 h-9 bg-slate-50 dark:bg-white/5 border-slate-300 dark:border-white/10 hover:bg-slate-100 dark:hover:bg-white/10 text-slate-900 dark:text-white text-xs rounded-lg transition-colors focus:ring-1 focus:ring-indigo-500">
                            <SelectValue placeholder="Start Year" />
                          </SelectTrigger>
                          <SelectContent className="bg-white dark:bg-[#12131A] border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white">
                            <SelectItem value={sessionStartYearBase.toString()}>{sessionStartYearBase}</SelectItem>
                            <SelectItem value={nextSessionStartYear.toString()}>{nextSessionStartYear}</SelectItem>
                            {sessionStartYear !== sessionStartYearBase && sessionStartYear !== nextSessionStartYear && sessionStartYear !== 0 && (
                              <SelectItem value={sessionStartYear.toString()}>{sessionStartYear}</SelectItem>
                            )}
                          </SelectContent>
                        </Select>
                      </div>

                      <InfoRow
                        label="End Year"
                        value={sessionEndYear ? sessionEndYear.toString() : '—'}
                      />

                      <InfoRow
                        label="Valid Until"
                        value={deadlineConfig ? getDerivedValidUntilText() : 'Loading...'}
                      />

                      <InfoRow
                        label="Bus Stop"
                        value={(() => {
                          const raw_stop_name = application.formData?.stop_name || (application.formData as any)?.pickupPoint;
                          if (!raw_stop_name) return '—';
                          let stop_display = raw_stop_name;
                          if (routeData?.stops) {
                            const stop = routeData.stops.find((s: any) => s.id === raw_stop_name || s.stop_name === raw_stop_name || s.name === raw_stop_name);
                            stop_display = stop ? stop.name || stop.stop_name || raw_stop_name : raw_stop_name;
                          }
                          return stop_display.charAt(0).toUpperCase() + stop_display.slice(1);
                        })()}
                      />

                      {stagedBus && (
                        <div className="col-span-2 mt-4 p-4 rounded-xl border border-purple-500/30 bg-purple-500/5 text-purple-200 shadow-lg shadow-purple-950/20">
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-start gap-2.5">
                              <BusIcon className="h-5 w-5 text-purple-400 shrink-0 mt-0.5" />
                              <div className="space-y-1">
                                <span className="text-[10px] font-bold uppercase tracking-wider text-purple-400">Staged Bus Assignment</span>
                                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                                  {stagedBus.busNumber}
                                </p>
                                {stagedBus.routeName && (
                                  <p className="text-xs text-zinc-400">
                                    Route: {stagedBus.routeName}
                                  </p>
                                )}
                              </div>
                            </div>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                sessionStorage.removeItem(`staged_bus_${applicationId}`);
                                setStagedBus(null);
                                showToast('Staged bus assignment cleared.', 'info');
                              }}
                              className="h-7 px-2.5 text-[10px] font-semibold text-purple-400 hover:text-purple-300 hover:bg-purple-500/10 border border-purple-500/20 transition-all"
                            >
                              Clear Staging
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                </div>
              </div>

              <div className="h-px bg-white/[0.08]" />

              {/* SECTION 3 — PAYMENT INFORMATION (SIMPLIFIED) */}
              <div className="p-10">
                <div className="flex items-center gap-2 mb-6">
                  <div className="h-5 w-1 bg-amber-500 rounded-full"></div>
                  <h3 className="text-[11px] font-bold text-zinc-500 uppercase tracking-[0.2em]">Payment Information</h3>
                </div>

                {/* Payment Strip */}
                <div className="flex flex-wrap items-center gap-y-8 gap-x-12 py-10 px-10 rounded-[18px] bg-slate-50 dark:bg-white/[0.02] border border-slate-200 dark:border-white/[0.05] relative overflow-hidden group">
                  <div className="absolute top-0 right-0 p-4 opacity-[0.04] group-hover:opacity-[0.06] transition-opacity">
                    <CreditCard className="h-20 w-20 text-slate-900 dark:text-white" />
                  </div>

                  <div className="flex flex-col gap-1.5 w-full sm:w-auto min-w-[140px] flex-grow">
                    <span className="text-sm font-semibold text-slate-500 dark:text-zinc-400">Amount collected</span>
                    <div className="flex items-baseline gap-2">
                      <span className="text-2xl font-black text-slate-900 dark:text-white">₹{application.formData?.paymentInfo?.amountPaid?.toLocaleString('en-IN')}</span>
                      <span className="text-xs font-bold text-emerald-700 bg-emerald-100 dark:text-emerald-400 dark:bg-emerald-500/10 px-1.5 py-0.5 rounded">Paid</span>
                    </div>
                  </div>

                  <div className="hidden md:block w-[2px] h-12 bg-slate-200 dark:bg-white/10 flex-shrink-0" />

                  <div className="flex flex-col gap-1.5 w-full sm:w-auto min-w-[100px] flex-grow">
                    <span className="text-sm font-semibold text-slate-500 dark:text-zinc-400">Payment mode</span>
                    <span className="text-[15px] font-bold text-slate-900 dark:text-white capitalize">{application.formData?.paymentInfo?.paymentMode}</span>
                  </div>

                  <div className="hidden md:block w-[2px] h-12 bg-slate-200 dark:bg-white/10 flex-shrink-0" />

                  <div className="flex flex-col gap-1.5 w-full sm:w-auto min-w-[100px] flex-grow">
                    <span className="text-sm font-semibold text-slate-500 dark:text-zinc-400">Subscription</span>
                    <span className="text-[15px] font-bold text-slate-900 dark:text-white">{application.formData?.sessionInfo?.durationYears || 1} Year Plan</span>
                  </div>

                  <div className="hidden md:block w-[2px] h-12 bg-slate-200 dark:bg-white/10 flex-shrink-0" />

                  <div className="flex flex-col gap-1.5 w-full sm:w-auto min-w-[120px] flex-grow">
                    <span className="text-sm font-semibold text-slate-500 dark:text-zinc-400">Gateway status</span>
                    <div className="flex items-center gap-2">
                      <span className="text-[15px] font-bold text-emerald-700 dark:text-emerald-400">Active</span>
                    </div>
                  </div>

                  {(paymentData?.paymentId || (application.formData?.paymentInfo?.paymentEvidenceUrl && application.formData?.paymentInfo?.paymentMode !== 'online')) && (
                    <div className="ml-auto w-full sm:w-auto mt-4 sm:mt-0 flex flex-wrap gap-2">
                      {paymentData?.paymentId && application.formData?.paymentInfo?.paymentMode?.toLowerCase() === 'online' && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="w-full sm:w-auto gap-2 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border-emerald-500/20 text-[11px] font-bold uppercase tracking-wider h-9"
                          onClick={handleDownloadReceipt}
                          disabled={downloadingReceipt || processing}
                        >
                          {downloadingReceipt ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              Processing
                            </>
                          ) : (
                            <>
                              <Download className="h-3.5 w-3.5" />
                              Payment Receipt
                            </>
                          )}
                        </Button>
                      )}
                      {application.formData?.paymentInfo?.paymentEvidenceUrl && application.formData?.paymentInfo?.paymentMode !== 'online' && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="w-full sm:w-auto gap-2 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-400 border border-indigo-500/20 text-[11px] font-bold uppercase tracking-wider h-9"
                          onClick={() => setReceiptModalOpen(true)}
                        >
                          <FileText className="h-3.5 w-3.5" />
                          Inspect Receipt
                        </Button>
                      )}
                    </div>
                  )}
                </div>

                {/* Sub-strip for metadata */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-6">
                  <div className="flex flex-col items-center text-center gap-1.5 p-4 rounded-xl bg-slate-50 dark:bg-white/[0.02] border border-slate-200 dark:border-white/[0.05] justify-center">
                    <span className="text-sm font-semibold text-slate-500 dark:text-zinc-400">Transaction / reference ID</span>
                    <span className="text-[15px] font-bold text-slate-900 dark:text-zinc-200 font-mono truncate max-w-full tracking-tight" title={application.formData?.paymentInfo?.razorpayPaymentId || application.formData?.paymentInfo?.paymentReference || 'N/A'}>
                      {application.formData?.paymentInfo?.razorpayPaymentId || application.formData?.paymentInfo?.paymentReference || 'N/A'}
                    </span>
                  </div>
                  <div className="flex flex-col items-center text-center gap-1.5 p-4 rounded-xl bg-slate-50 dark:bg-white/[0.02] border border-slate-200 dark:border-white/[0.05] justify-center">
                    <span className="text-sm font-semibold text-slate-500 dark:text-zinc-400">Payment made on</span>
                    <span className="text-[15px] font-bold text-slate-900 dark:text-zinc-200">
                      {paymentData?.timestamp || application.formData?.paymentInfo?.paymentTime || application.formData?.paymentInfo?.paidAt
                        ? new Date(paymentData?.timestamp || application.formData?.paymentInfo?.paymentTime || (application.formData?.paymentInfo?.paidAt as string)).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
                        : 'N/A'}
                    </span>
                  </div>
                  <div className="flex flex-col items-center text-center gap-1.5 p-4 rounded-xl bg-slate-50 dark:bg-white/[0.02] border border-slate-200 dark:border-white/[0.05] justify-center">
                    <span className="text-sm font-semibold text-slate-500 dark:text-zinc-400">Verification state</span>
                    <span className="text-[15px] font-bold text-slate-900 dark:text-zinc-200 truncate">
                      {application.formData?.paymentInfo?.paymentMode === 'online'
                        ? 'System Verified'
                        : (application.state === 'approved' ? 'Verified' : 'Pending Verification')}
                    </span>
                  </div>
                </div>
              </div>

              <div className="h-px bg-slate-200 dark:bg-white/[0.08]" />

              {/* SECTION 4 — FORM CONTEXT (FULL-WIDTH 3-COLUMN GRID) */}
              <div className="p-10 pb-16">
                <div className="flex items-center gap-2 mb-6">
                  <div className="h-5 w-1 bg-blue-500 rounded-full"></div>
                  <h3 className="text-base font-bold text-slate-800 dark:text-zinc-200">Form context</h3>
                </div>

                {/* Full-width equalized 3-column grid */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {/* Submission State Column */}
                  <div className="flex flex-col items-center text-center gap-1.5 p-4 rounded-xl bg-slate-50 dark:bg-white/[0.02] border border-slate-200 dark:border-white/[0.05] justify-center">
                    <span className="text-sm font-semibold text-slate-500 dark:text-zinc-400">Submission state</span>
                    <p className="text-[15px] font-bold text-slate-900 dark:text-zinc-200 capitalize">
                      {application.state === 'submitted' ? 'Pending Review' : (application.state || 'Submitted')}
                    </p>
                  </div>
                  {/* Reassignment Required Column */}
                  <div className="flex flex-col items-center text-center gap-2 p-4 rounded-xl bg-slate-50 dark:bg-white/[0.02] border border-slate-200 dark:border-white/[0.05] justify-center">
                    <span className="text-sm font-semibold text-slate-500 dark:text-zinc-400">Reassignment required</span>
                    <div className="flex items-center justify-center gap-2.5 flex-wrap">
                      <span className={cn(
                        "text-base font-bold",
                        isReassignmentRequired
                          ? (capacityStatus.reassignmentReason === 'bus_full_only_option' ? "text-red-500 dark:text-red-400" : "text-amber-600 dark:text-amber-400")
                          : "text-emerald-600 dark:text-emerald-400"
                      )}>
                        {isReassignmentRequired ? "Yes" : "No"}
                      </span>
                      {isReassignmentRequired && (
                        capacityStatus.reassignmentReason === 'bus_full_only_option' ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setShowWorstCaseDialog(true)}
                            className="h-8 px-3.5 text-xs font-semibold text-red-600 dark:text-red-400 hover:text-red-500 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 rounded-lg transition-all gap-1.5 cursor-pointer"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            Reassign
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={openReassignment}
                            disabled={loadingReassignmentData}
                            className="h-8 px-3.5 text-xs font-semibold text-amber-600 dark:text-amber-400 hover:text-amber-500 hover:bg-amber-500/10 border border-amber-500/30 rounded-lg transition-all gap-1.5 cursor-pointer"
                          >
                            {loadingReassignmentData ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <>
                                <RefreshCw className="h-3.5 w-3.5" />
                                Reassign
                              </>
                            )}
                          </Button>
                        )
                      )}
                    </div>
                  </div>
                  <div className="flex flex-col items-center text-center gap-1.5 p-4 rounded-xl bg-slate-50 dark:bg-white/[0.02] border border-slate-200 dark:border-white/[0.05] justify-center">
                    <span className="text-sm font-semibold text-slate-500 dark:text-zinc-400">Submitted on</span>
                    <p className="text-[15px] font-bold text-slate-900 dark:text-zinc-200 font-mono">
                      {(application as any).submittedAt
                        ? new Date((application as any).submittedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
                        : (application.formData?.paymentInfo?.paymentTime
                          ? new Date(application.formData.paymentInfo.paymentTime).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
                          : 'Real-time')}
                    </p>
                  </div>
                </div>


              </div>
            </div>

            {/* Receipt Modal */}
            {application.formData?.paymentInfo?.paymentEvidenceUrl && (
              <Dialog open={receiptModalOpen} onOpenChange={setReceiptModalOpen}>
                <DialogContent className="max-w-3xl w-full p-0 gap-0 bg-[#0E0F12] border border-white/10 text-white overflow-hidden shadow-2xl sm:rounded-2xl top-[5%] translate-y-0 data-[state=open]:slide-in-from-top-[5%] mt-7">
                  <div className="flex flex-col h-full max-h-[85vh]">
                    {/* Header */}
                    <DialogHeader className="p-6 pb-4 bg-gradient-to-r from-white/[0.03] to-transparent border-b border-white/5">
                      <div className="flex items-center justify-between">
                        <div className="flex flex-col gap-1">
                          <DialogTitle className="text-xl font-bold flex items-center gap-2">
                            <FileText className="h-5 w-5 text-indigo-400" />
                            Payment Receipt
                          </DialogTitle>
                          <DialogDescription className="text-zinc-400 text-xs">
                            Reference ID: <span className="font-mono text-zinc-300">{application.formData.paymentInfo.paymentReference || 'N/A'}</span>
                          </DialogDescription>
                        </div>
                      </div>
                    </DialogHeader>

                    {/* Content - Scrollable Image Area */}
                    <div className="flex-1 overflow-y-auto overflow-x-hidden p-6 bg-black/40 min-h-[300px] flex items-center justify-center relative">
                      {/* Checkerboard background for transparency */}
                      <div className="absolute inset-0 opacity-20"
                        style={{
                          backgroundImage: 'radial-gradient(#333 1px, transparent 1px)',
                          backgroundSize: '20px 20px'
                        }}
                      />

                      <div className="relative shadow-2xl rounded-lg overflow-hidden border border-white/10 bg-[#0E0F12]">
                        <Image
                          src={safeImageSrc(application.formData.paymentInfo.paymentEvidenceUrl)}
                          alt="Payment receipt"
                          width={800}
                          height={1000}
                          className="w-full h-auto max-h-[60vh] object-contain"
                          unoptimized // Important for external URLs to render correctly without optimization issues
                        />
                      </div>
                    </div>

                    {/* Footer */}
                    <DialogFooter className="p-6 pt-4 bg-[#0E0F12] border-t border-white/5 flex flex-row items-center justify-between gap-3">
                      <div className="text-xs text-zinc-500 font-mono hidden sm:block">
                        {application.formData.fullName} • {application.formData.enrollmentId}
                      </div>
                      <div className="flex items-center gap-3 ml-auto">
                        <Button
                          variant="ghost"
                          onClick={() => setReceiptModalOpen(false)}
                          className="text-zinc-400 hover:text-white hover:bg-white/5"
                        >
                          Close
                        </Button>
                        <Button
                          onClick={handleDownloadReceipt}
                          disabled={processing}
                          className="bg-indigo-600 hover:bg-indigo-700 text-white shadow-lg shadow-indigo-900/20"
                        >
                          {processing ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Download className="h-4 w-4 mr-2" />}
                          Download Receipt
                        </Button>
                      </div>
                    </DialogFooter>
                  </div>
                </DialogContent>
              </Dialog>
            )}

            {/* Approval Confirmation Dialog for Session Changes */}
            <Dialog open={approveConfirmOpen} onOpenChange={setApproveConfirmOpen}>
              <DialogContent className="max-w-md bg-white dark:bg-[#12131A] text-slate-900 dark:text-white border-slate-200 dark:border-white/10 shadow-2xl sm:rounded-2xl">
                <DialogHeader className="flex flex-col items-center text-center">
                  <div className="h-12 w-12 rounded-full bg-indigo-500/10 flex items-center justify-center border border-indigo-500/20 mb-3">
                    <CalendarDays className="h-6 w-6 text-indigo-600 dark:text-indigo-400" />
                  </div>
                  <DialogTitle className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                    Confirm Academic Year Update
                  </DialogTitle>
                  <DialogDescription className="text-slate-600 dark:text-zinc-400 text-sm mt-3 text-justify leading-relaxed">
                    You have updated the academic session details for this application. Please choose whether you want to save these modifications with the approval or proceed with the student's original session details.
                  </DialogDescription>
                </DialogHeader>
                <div className="bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 rounded-xl p-4 my-3 text-xs space-y-2">
                  <div className="flex justify-between">
                    <span className="font-medium text-slate-500 dark:text-slate-400">Original Start Year:</span>
                    <span className="font-semibold text-slate-900 dark:text-white">{originalStartYear}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="font-medium text-indigo-600 dark:text-indigo-400">Modified Start Year:</span>
                    <span className="font-bold text-indigo-600 dark:text-indigo-400">{sessionStartYear}</span>
                  </div>
                  <div className="h-px bg-slate-200 dark:bg-white/10 my-2" />
                  <div className="flex justify-between">
                    <span className="font-medium text-slate-500 dark:text-slate-400">Original End Year:</span>
                    <span className="font-semibold text-slate-900 dark:text-white">{originalEndYear}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="font-medium text-emerald-600 dark:text-emerald-400">Modified End Year:</span>
                    <span className="font-bold text-emerald-600 dark:text-emerald-400">{sessionEndYear}</span>
                  </div>
                </div>
                <div className="flex items-center justify-center mb-1">
                  <Badge className="bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/25 px-3 py-1 text-xs font-semibold">
                    Final Session: {sessionStartYear}–{sessionEndYear}
                  </Badge>
                </div>
                <DialogFooter className="flex flex-col sm:flex-col gap-2 mt-3">
                  <Button
                    onClick={async () => {
                      setApproveConfirmOpen(false);
                      checkCapacityAndApprove(true);
                    }}
                    disabled={processing}
                    className="w-full bg-blue-600 hover:bg-blue-500 text-white font-semibold h-10 rounded-lg shadow-lg shadow-blue-600/20 transition-all duration-200"
                  >
                    Update & Approve
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => setApproveConfirmOpen(false)}
                    disabled={processing}
                    className="w-full bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 border border-red-500/25 h-10 rounded-lg font-semibold transition-colors"
                  >
                    Cancel
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            {/* Bus Capacity Warning Dialog */}
            <Dialog open={capacityWarningOpen} onOpenChange={setCapacityWarningOpen}>
              <DialogContent className="max-w-md bg-white dark:bg-[#0B0C10] text-slate-900 dark:text-white border border-slate-200 dark:border-white/10 shadow-2xl sm:rounded-2xl p-6">
                <DialogHeader className="flex flex-col items-center text-center">
                  <div className={`h-12 w-12 rounded-full flex items-center justify-center border mb-3 ${warningType === 'red' ? "bg-red-500/10 border-red-500/20" : "bg-amber-500/10 border-amber-500/20"
                    }`}>
                    <AlertTriangle className={`h-6 w-6 ${warningType === 'red' ? "text-red-600 dark:text-red-400" : "text-amber-600 dark:text-amber-400"}`} />
                  </div>
                  <DialogTitle className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                    Bus Capacity Alert
                  </DialogTitle>
                  <DialogDescription className="text-slate-600 dark:text-zinc-400 text-xs mt-2 text-justify leading-relaxed">
                    Please review the capacity status of the assigned bus before confirming the approval.
                  </DialogDescription>
                </DialogHeader>

                <div className="my-4">
                  <div className={`p-4 rounded-xl border flex flex-col gap-2.5 ${warningType === 'red'
                    ? "bg-red-50 border-red-200 text-red-900 dark:bg-red-500/5 dark:border-red-500/20 dark:text-red-200"
                    : "bg-amber-50 border-amber-200 text-amber-900 dark:bg-amber-500/5 dark:border-amber-500/20 dark:text-amber-200"
                    }`}>
                    <p className="text-sm font-semibold">
                      {(() => {
                        const id = busData?.id || '';
                        const num = busData?.busNumber || '';
                        if (!id) return 'Bus';
                        const capId = (id.charAt(0).toUpperCase() + id.slice(1)).replace(/_/g, '-');
                        return `${capId} (${num})`;
                      })()} is {warningType === 'red' ? 'full' : 'low on capacity'}.
                    </p>
                    <p className="text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
                      {(() => {
                        const studentShift = (application?.formData?.shift || 'Morning').toLowerCase();
                        const capacity = Number(busData?.totalCapacity || busData?.capacity || 0);
                        const current = studentShift === 'morning'
                          ? Number(busData?.load?.morningCount ?? busData?.morningLoad ?? 0)
                          : studentShift === 'evening'
                            ? Number(busData?.load?.eveningCount ?? busData?.eveningLoad ?? 0)
                            : Math.max(
                              Number(busData?.load?.morningCount ?? busData?.morningLoad ?? 0),
                              Number(busData?.load?.eveningCount ?? busData?.eveningLoad ?? 0)
                            );
                        const remainingAfterApproval = Math.max(0, capacity - current - 1);
                        const shiftLabel = studentShift === 'morning' ? 'Morning shift' : studentShift === 'evening' ? 'Evening shift' : 'Shift';
                        if (remainingAfterApproval === 0) {
                          return `${shiftLabel} members: ${current}/${capacity}. Approving this student will leave no seats remaining.`;
                        }
                        return `${shiftLabel} members: ${current}/${capacity}. Approving this student will leave ${remainingAfterApproval} ${remainingAfterApproval === 1 ? 'seat' : 'seats'} remaining.`;
                      })()}
                    </p>
                  </div>

                  {/* Redirection to Reassignment Portal */}
                  <div className="mt-4 flex justify-center">
                    <Button
                      variant="link"
                      onClick={() => {
                        setCapacityWarningOpen(false);
                        router.push('/admin/smart-allocation');
                      }}
                      className="text-xs text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 underline underline-offset-4 p-0 h-auto"
                    >
                      Go to Student Reassignment Portal
                    </Button>
                  </div>
                </div>

                <DialogFooter className="flex justify-between items-center sm:justify-between w-full mt-4 gap-4">
                  <Button
                    variant="outline"
                    onClick={() => setCapacityWarningOpen(false)}
                    className="border-slate-300 dark:border-white/10 text-slate-700 dark:text-white hover:bg-slate-100 dark:hover:bg-white/5 h-10 rounded-lg px-4 order-first cursor-pointer"
                  >
                    Cancel
                  </Button>
                  <Button
                    onClick={async () => {
                      setCapacityWarningOpen(false);
                      await handleApprove(pendingUseModified);
                    }}
                    className="bg-blue-600 hover:bg-blue-700 text-white font-semibold h-10 rounded-lg px-6 order-last transition-colors cursor-pointer"
                  >
                    Approve
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            {/* Rejection Dialog */}
            <Dialog open={rejectDialogOpen} onOpenChange={(open) => {
              setRejectDialogOpen(open);
              if (!open) setRejectionReason(''); // Clear reason when closing
            }}>
              <DialogContent
                onInteractOutside={(e) => e.preventDefault()}
                onEscapeKeyDown={(e) => e.preventDefault()}
                className="max-w-md bg-white dark:bg-[#0E0F12] border border-slate-200 dark:border-white/10 text-slate-900 dark:text-white shadow-2xl sm:rounded-2xl"
              >
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2">
                    <XCircle className="h-5 w-5 text-red-600 dark:text-red-400" />
                    Reject Application
                  </DialogTitle>
                  <DialogDescription className="text-slate-600 dark:text-zinc-400">
                    Please provide a reason for rejecting this application. The student will receive an email with your explanation.
                  </DialogDescription>
                </DialogHeader>

                <div className="py-2">
                  <Textarea
                    id="rejectionReason"
                    aria-label="Reason for rejection"
                    value={rejectionReason}
                    onChange={(e) => setRejectionReason(e.target.value)}
                    placeholder="e.g., Incomplete documentation, Invalid payment proof, Incorrect information..."
                    className="h-[140px] resize-none bg-slate-50 dark:bg-white/5 border-slate-300 dark:border-white/10 text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:border-red-500/50"
                    required
                  />
                  <p className="text-xs text-slate-500 dark:text-zinc-500 mt-2">
                    This reason will be sent to {application.formData?.email || 'the student'}
                  </p>
                </div>

                <DialogFooter className="gap-2">
                  <Button
                    variant="outline"
                    onClick={() => {
                      setRejectDialogOpen(false);
                      setRejectionReason('');
                    }}
                    disabled={processing}
                    className="border-slate-300 dark:border-white/10 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-white/5"
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="destructive"
                    onClick={handleReject}
                    disabled={processing || !rejectionReason.trim()}
                    className="gap-2 bg-red-600 hover:bg-red-700 text-white border-none disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {processing ? <Loader2 className="h-4 w-4 animate-spin" /> : <XCircle className="h-4 w-4" />}
                    Confirm Rejection
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            {/* Worst-Case Full Bus Explanation Dialog */}
            <Dialog open={showWorstCaseDialog} onOpenChange={setShowWorstCaseDialog}>
              <DialogContent className="max-w-md bg-white dark:bg-zinc-900 border-red-200 dark:border-red-500/30">
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2 text-base font-bold text-slate-900 dark:text-white">
                    <AlertTriangle className="h-5 w-5 text-red-500 shrink-0" />
                    No Alternate Bus Available
                  </DialogTitle>
                  <DialogDescription className="text-sm text-slate-600 dark:text-zinc-300 leading-relaxed pt-2">
                    The selected bus (<strong>{busData?.busNumber || 'Selected Bus'}</strong>) is completely full for the{' '}
                    <strong className="capitalize">{application?.formData?.shift || 'selected'}</strong> shift, and no other bus currently serves this stop in this shift.
                    <br /><br />
                    To approve this applicant, visit the <strong>Reassignment Hub</strong> to move an existing student and free up a seat on this bus.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter className="flex flex-row items-center justify-between gap-3 pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setShowWorstCaseDialog(false)}
                    className="flex-1"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    onClick={() => {
                      const targetBusId = application?.formData?.busId || busData?.id || '';
                      const targetShift = String(application?.formData?.shift || 'morning').toLowerCase();
                      setShowWorstCaseDialog(false);
                      const rolePrefix = userData?.role === 'moderator' ? 'moderator' : 'admin';
                      router.push(`/${rolePrefix}/smart-allocation?busId=${encodeURIComponent(targetBusId)}&shift=${encodeURIComponent(targetShift)}`);
                    }}
                    className="flex-1 bg-blue-600 hover:bg-blue-500 text-white"
                  >
                    Visit Reassignment Hub
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            {/* Start Year Change Caution Dialog (7-second timer) */}
            <Dialog
              open={pendingStartYear !== null}
              onOpenChange={(open) => {
                if (!open) {
                  setPendingStartYear(null);
                  setStartYearCountdown(0);
                }
              }}
            >
              <DialogContent className="max-w-md bg-white dark:bg-zinc-900 border-amber-200 dark:border-amber-500/30">
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2 text-base font-bold text-slate-900 dark:text-white">
                    <AlertTriangle className="h-5 w-5 text-amber-500 shrink-0" />
                    Change Session Start Year?
                  </DialogTitle>
                  <DialogDescription className="text-sm text-slate-600 dark:text-zinc-300 leading-relaxed pt-2">
                    Changing the session start year from <strong>{sessionStartYear}</strong> to <strong>{pendingStartYear}</strong> will affect the student&apos;s access.
                    {pendingStartYear !== null && pendingStartYear > sessionStartYear ? (
                      <>
                        {' '}Until session <strong>{pendingStartYear}</strong> begins
                        {deadlineConfig?.academicYear?.anchorMonth !== undefined && deadlineConfig?.academicYear?.anchorDay !== undefined
                          ? (() => {
                              const day = Number(deadlineConfig.academicYear.anchorDay);
                              const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
                              const month = monthNames[Number(deadlineConfig.academicYear.anchorMonth)] || '';
                              const suffix = day % 10 === 1 && day !== 11 ? 'st' : day % 10 === 2 && day !== 12 ? 'nd' : day % 10 === 3 && day !== 13 ? 'rd' : 'th';
                              return ` (${day}${suffix} ${month} ${pendingStartYear})`;
                            })()
                          : ''}
                        , the student&apos;s access to <strong>ADTU ITMS</strong> will remain restricted and will be restored based on the dates configured in Admin Deadline Configuration (including soft/hard block dates).
                      </>
                    ) : (
                      <> The student&apos;s validity period and access dates will follow the configured deadlines for session <strong>{pendingStartYear}</strong>.</>
                    )}
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter className="flex flex-row items-center justify-between gap-3 pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setPendingStartYear(null);
                      setStartYearCountdown(0);
                    }}
                    className="flex-1"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    disabled={startYearCountdown > 0}
                    onClick={() => {
                      if (pendingStartYear !== null) {
                        setSessionStartYear(pendingStartYear);
                        setSessionEndYear(pendingStartYear + 1);
                      }
                      setPendingStartYear(null);
                      setStartYearCountdown(0);
                    }}
                    className="flex-1 bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-60"
                  >
                    {startYearCountdown > 0 ? `Confirm (${startYearCountdown}s)` : 'Confirm'}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            {reassignmentTarget && (
              <ReassignmentPanel
                selectedStudents={reassignmentTarget.busStudents}
                allBuses={allBuses}
                currentBus={reassignmentTarget.busData}
                onClose={() => setReassignmentTarget(null)}
                onSuccess={handleReassignmentSuccess}
                onApplicantReassign={reassignmentTarget.isApplicantMode ? handleApplicantReassign : undefined}
              />
            )}
          </div>
        </div>
      );
    }

    // Helper components
    function InfoRow({ label, value, isMono = false }: { label: string; value: string | undefined | null; isMono?: boolean }) {
      return (
        <div className="flex flex-col gap-1 min-w-0">
          <span className="text-sm font-semibold text-slate-500 dark:text-slate-400">{label}</span>
          <span
            className={cn(
              "text-[15px] font-semibold text-slate-900 dark:text-zinc-200 truncate leading-tight",
              isMono && "font-mono tracking-tight"
            )}
            title={value || '—'}
          >
            {value || '—'}
          </span>
        </div>
      );
    }
