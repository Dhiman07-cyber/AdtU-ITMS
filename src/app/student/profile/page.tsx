"use client";

import dynamic from "next/dynamic";
import { InfoRow } from "@/components/profile/ProfileComponents";
import SessionStatusBanner from "@/components/student/SessionStatusBanner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuth } from "@/contexts/auth-context";
import { useToast } from "@/contexts/toast-context";
import { hasTransportEntitlement } from "@/lib/entitlement/transport-entitlement";
import { safeImageSrc } from "@/lib/security/url-sanitizer";
import { getCachedStudentDashboard, setCachedStudentDashboard } from "@/lib/student-cache";
import { formatDateFlexible } from "@/lib/utils/date-utils";
import {
  AlertTriangle,
  BookOpen,
  Building,
  Calendar,
  Clock,
  GraduationCap,
  Hash,
  Heart,
  Home,
  IndianRupee,
  Mail,
  Phone,
  QrCode,
  Shield,
  ShieldCheck,
  User,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

const StudentQRDisplay = dynamic(
  () => import("@/components/bus-pass/StudentQRDisplay"),
  { ssr: false }
);

const ProfileImageUpdateModal = dynamic(
  () => import("@/components/ProfileImageUpdateModal"),
  { ssr: false }
);

export default function StudentProfilePage() {
  const { currentUser, userData } = useAuth();
  const router = useRouter();
  const { addToast } = useToast();
  const [showQRModal, setShowQRModal] = useState(false);
  const [showProfileUpdateModal, setShowProfileUpdateModal] = useState(false);
  const [studentDataFirestore, setStudentDataFirestore] = useState<any>(() => {
    const cachedStudent = typeof window !== 'undefined' ? getCachedStudentDashboard(currentUser?.uid || userData?.uid)?.data?.student : null;
    const base = cachedStudent || userData;
    if (base) {
      return {
        ...base,
        fullName: base.fullName || base.name,
        busId: base.busId || base.bus_id,
        routeId: base.routeId || base.bus_route,
        status: base.status || "active",
        shift: base.shift || "Not Set",
        stop_name: base.stop_name || "Not Set",
        paymentAmount: base.paymentAmount || base.amountPaid || 0,
        paid_on: base.paid_on,
        paymentInfo: base.paymentInfo || {
          amountPaid: base.amountPaid || 0,
          paymentVerified: base.paymentVerified || false,
          currency: "INR",
        },
      };
    }
    return null;
  });
  const [studentDataLoading, setStudentDataLoading] = useState(() => !studentDataFirestore);
  const [imageError, setImageError] = useState(false);
  const [hasPendingProfileUpdate, setHasPendingProfileUpdate] = useState(false);

  // Fetch student data with UID cache + background revalidation
  useEffect(() => {
    const fetchStudentData = async () => {
      if (!currentUser?.uid) return;

      const cached = getCachedStudentDashboard(currentUser.uid);
      if (cached?.data?.student && !studentDataFirestore) {
        const d = cached.data.student;
        setStudentDataFirestore({
          ...d,
          fullName: d.fullName || d.name,
          busId: d.busId || d.bus_id,
          routeId: d.routeId || d.route_id,
          status: d.status || "pending",
          shift: d.shift || "Not Set",
          stop_name: d.stop_name || "Not Set",
          paymentAmount: d.paymentAmount,
          paid_on: d.paid_on,
          paymentInfo: d.paymentInfo || {
            amountPaid: d.amountPaid || 0,
            paymentVerified: d.paymentVerified || false,
            currency: "INR",
          },
        });
        setStudentDataLoading(false);
      }

      try {
        const { getStudentByUid } = await import("@/lib/dataService");
        const data = await getStudentByUid(currentUser.uid);

        if (data) {
          setCachedStudentDashboard(currentUser.uid, {
            ...(cached?.data || {}),
            student: data,
          });
          setStudentDataFirestore({
            ...data,
            fullName: data.fullName || data.name,
            busId: data.busId || data.busId,
            routeId: data.routeId || data.routeId,
            status: data.status || "pending",
            shift: data.shift || "Not Set",
            stop_name: data.stop_name || "Not Set",
            paymentAmount: data.paymentAmount,
            paid_on: data.paid_on,
            paymentInfo: data.paymentInfo || {
              amountPaid: data.amountPaid || 0,
              paymentVerified: data.paymentVerified || false,
              currency: "INR",
            },
          });
          setImageError(false);

          if (data.pendingProfileUpdate && currentUser) {
            try {
              const idToken = await currentUser.getIdToken();
              const response = await fetch("/api/student/check-pending-status", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  idToken,
                  requestId: data.pendingProfileUpdate,
                }),
              });

              const result = await response.json();

              if (result.success && result.exists && result.status === "pending") {
                setHasPendingProfileUpdate(true);
              } else {
                setHasPendingProfileUpdate(false);
              }
            } catch (error) {
              console.error("Error checking pending profile update:", error);
              setHasPendingProfileUpdate(false);
            }
          } else {
            setHasPendingProfileUpdate(false);
          }
        }
      } catch (error) {
        console.error("Error fetching student data:", error);
      } finally {
        setStudentDataLoading(false);
      }
    };

    fetchStudentData();
  }, [currentUser]);

  const studentData = studentDataFirestore;

  useEffect(() => {
    if (userData && userData.role !== "student") {
      router.push(`/${userData.role}`);
    }
  }, [userData, router]);

  const formatDate = formatDateFlexible;

  const formatCurrency = (amount: number | undefined) => {
    if (amount === undefined || amount === null) return "₹0";
    return `₹${amount.toLocaleString()}`;
  };

  const handleProfileImageUpdate = async (newImageUrl: string) => {
    if (!currentUser) {
      addToast("Please log in to update your profile", "error");
      return;
    }

    try {
      const idToken = await currentUser.getIdToken();

      const response = await fetch("/api/student/request-profile-update", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          idToken,
          newImageUrl,
          fullName: studentData?.fullName,
        }),
      });

      const result = await response.json();

      if (response.ok && result.success) {
        addToast(
          "Profile update request sent to your driver for approval",
          "success"
        );
        setHasPendingProfileUpdate(true);
      } else {
        throw new Error(result.error || "Failed to submit request");
      }
    } catch (error: any) {
      console.error("Error requesting profile update:", error);
      addToast(
        error.message || "Failed to submit profile update request",
        "error"
      );
      throw error;
    }
  };

  if (studentDataLoading) {
    return (
      <div className="flex-1 min-h-[calc(100dvh-120px)] bg-[#FFF6F3] dark:bg-[#0a0f1f] text-slate-800 dark:text-white relative overflow-hidden transition-colors duration-200">
        <div
          className="absolute inset-0 pointer-events-none -z-10"
          style={{
            background:
              'radial-gradient(600px circle at 15% 10%, rgba(251,113,133,0.10), transparent 60%), radial-gradient(600px circle at 85% 25%, rgba(251,191,36,0.08), transparent 60%)',
          }}
        />
        <div className="max-w-7xl mx-auto px-3 sm:px-4 lg:px-6 pt-20 pb-4 md:pt-24 md:pb-6 space-y-6">
          <div className="rounded-2xl p-8 bg-white/80 dark:bg-white/5 border border-rose-200/70 dark:border-white/10 animate-pulse flex flex-col md:flex-row items-center gap-6 shadow-sm">
            <div className="w-24 h-24 md:w-32 md:h-32 rounded-full bg-rose-100/70 dark:bg-white/10 shrink-0" />
            <div className="space-y-3 flex-1 text-center md:text-left">
              <div className="h-8 w-48 bg-rose-100/70 dark:bg-white/10 rounded-lg mx-auto md:mx-0" />
              <div className="h-4 w-64 bg-rose-100/50 dark:bg-white/5 rounded mx-auto md:mx-0" />
            </div>
          </div>
          <div className="grid md:grid-cols-2 gap-6">
            <div className="h-64 rounded-2xl bg-white/80 dark:bg-white/5 border border-rose-200/70 dark:border-white/10 animate-pulse p-6 shadow-sm" />
            <div className="h-64 rounded-2xl bg-white/80 dark:bg-white/5 border border-rose-200/70 dark:border-white/10 animate-pulse p-6 shadow-sm" />
          </div>
        </div>
      </div>
    );
  }

  if (!studentData) {
    return (
      <div className="flex-1 min-h-[calc(100dvh-120px)] flex items-center justify-center bg-[#FFF6F3] dark:bg-[#0a0f1f] text-slate-800 dark:text-white relative overflow-hidden transition-colors duration-200">
        <div
          className="absolute inset-0 pointer-events-none -z-10"
          style={{
            background:
              'radial-gradient(600px circle at 15% 10%, rgba(251,113,133,0.10), transparent 60%), radial-gradient(600px circle at 85% 25%, rgba(251,191,36,0.08), transparent 60%)',
          }}
        />
        <Card className="max-w-md mx-4 bg-white/90 dark:bg-gray-900/90 border-rose-200/80 dark:border-white/10 text-slate-900 dark:text-white shadow-xl">
          <CardContent className="pt-6 text-center">
            <User className="h-16 w-16 mx-auto mb-4 text-slate-400" />
            <h2 className="text-xl font-bold mb-2">Profile Not Found</h2>
            <p className="text-slate-500 dark:text-gray-400 mb-4">
              Your profile data could not be loaded. Please contact support.
            </p>
            <Button
              onClick={() => router.push("/student")}
              className="bg-rose-500 hover:bg-rose-600 text-white font-semibold rounded-xl"
            >
              Go to Dashboard
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const sessionExpired = studentData?.validUntil
    ? new Date(studentData.validUntil) < new Date()
    : false;

  return (
    <div className="flex-1 min-h-[calc(100dvh-120px)] bg-[#FFF6F3] dark:bg-[#0a0f1f] text-slate-800 dark:text-white relative overflow-hidden transition-colors duration-200">
      <div
        className="absolute inset-0 pointer-events-none -z-10"
        style={{
          background:
            'radial-gradient(600px circle at 15% 10%, rgba(251,113,133,0.10), transparent 60%), radial-gradient(600px circle at 85% 25%, rgba(251,191,36,0.08), transparent 60%)',
        }}
      />
      <div className="max-w-7xl mx-auto px-3 sm:px-4 lg:px-6 pt-20 pb-4 md:pt-24 md:pb-6">
        {/* Student ID Card */}
        <Card className="mb-6 sm:mb-8 overflow-hidden border border-slate-200 dark:border-white/10 shadow-md bg-white dark:bg-gray-900 p-0 gap-0 rounded-2xl">
          {/* Top Campus Header Strip (clear campus image in light & dark mode) */}
          <div className="relative h-24 sm:h-28 bg-gradient-to-r from-sky-50 via-blue-50 to-white dark:from-slate-900 dark:via-blue-950/60 dark:to-slate-900 border-b border-slate-200/80 dark:border-white/10 overflow-hidden">
            <img
              src="/bg/theme-bg.png"
              alt="University Campus"
              className="absolute inset-0 w-full h-full object-cover object-center opacity-55 dark:opacity-35"
            />
            <div className="absolute inset-0 bg-gradient-to-r from-white/85 via-white/45 to-white/15 dark:from-slate-950/85 dark:via-slate-950/50 dark:to-slate-950/20" />
            <div className="relative z-10 h-full px-4 sm:px-6 flex items-start justify-between pt-3 sm:pt-4 gap-2">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-lg bg-blue-600/10 border border-blue-600/20 text-blue-700 dark:bg-white/15 dark:border-white/25 dark:text-white backdrop-blur-xs">
                  <GraduationCap className="h-4 w-4" />
                </div>
                <div className="leading-tight">
                  <p className="text-[11px] sm:text-xs font-bold tracking-wide text-slate-900 dark:text-white">
                    ADTU ITMS
                  </p>
                  <p className="text-[10px] font-medium text-slate-600 dark:text-blue-100">
                    Student ID Card
                  </p>
                </div>
              </div>

              <Badge className="bg-blue-600 hover:bg-blue-600 text-white border-0 text-[11px] font-semibold px-2.5 py-0.5 rounded-full shadow-xs shrink-0">
                Student
              </Badge>
            </div>
          </div>

          {/* ID Body */}
          <div className="px-5 sm:px-8 pb-6">
            {/* Centered Circular Portrait overlapping banner + Name & Enrollment ID */}
            <div className="flex flex-col items-center text-center -mt-12 sm:-mt-14 relative z-10">
              <div className="relative h-24 w-24 sm:h-28 sm:w-28 rounded-full bg-white dark:bg-slate-800 border-4 border-white dark:border-gray-900 shadow-md overflow-hidden flex items-center justify-center">
                {studentData.profilePhotoUrl && !imageError && safeImageSrc(studentData.profilePhotoUrl, '') ? (
                  <img
                    src={safeImageSrc(studentData.profilePhotoUrl, '')}
                    alt={studentData.fullName || "Student"}
                    loading="eager"
                    fetchPriority="high"
                    decoding="async"
                    className="w-full h-full object-cover rounded-full"
                    onError={() => {
                      console.warn("Profile image failed to load");
                      setImageError(true);
                    }}
                  />
                ) : (
                  <div className="w-full h-full rounded-full bg-blue-50 dark:bg-white/10 flex items-center justify-center">
                    <User className="w-10 h-10 sm:w-12 sm:h-12 text-blue-600 dark:text-white/70" />
                  </div>
                )}

                {/* Pending indicator */}
                {hasPendingProfileUpdate && (
                  <div className="absolute inset-0 rounded-full bg-amber-500/40 flex items-center justify-center">
                    <span className="text-[10px] font-semibold text-white bg-amber-600 px-2 py-0.5 rounded-full">
                      Pending
                    </span>
                  </div>
                )}
              </div>

              <h1 className="mt-3 text-xl sm:text-2xl font-bold text-slate-900 dark:text-white leading-tight">
                {studentData.fullName || "Student Name"}
              </h1>
              <span className="mt-1.5 text-xs font-mono font-semibold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-500/15 px-3 py-0.5 rounded-full">
                {studentData.enrollmentId || "No ID"}
              </span>
            </div>
          </div>

          {/* ID Footer Strip */}
          <div className="px-4 sm:px-6 py-2.5 bg-slate-50/90 dark:bg-white/[0.02] border-t border-slate-200/80 dark:border-white/10 flex items-center justify-between gap-2 text-[11px]">
            <span className="text-slate-500 dark:text-slate-400 truncate">
              DOB: <span className="font-semibold text-slate-700 dark:text-slate-200">{formatDate(studentData.dob || studentData.dateOfBirth)}</span>
            </span>
            <span className="text-slate-500 dark:text-slate-400 truncate">
              {studentData.sessionStartYear && studentData.sessionEndYear ? (
                <>
                  Session: <span className="font-semibold text-slate-700 dark:text-slate-200">{studentData.sessionStartYear}-{studentData.sessionEndYear}</span>
                </>
              ) : (
                <>
                  Valid until: <span className="font-semibold text-slate-700 dark:text-slate-200">{formatDate(studentData.validUntil)}</span>
                </>
              )}
            </span>
          </div>
        </Card>

        {/* Compact Session Status Banner */}
        <div className="mb-6 sm:mb-8">
          <SessionStatusBanner
            validUntil={studentData.validUntil}
            onRenewClick={() => {
              alert("Please contact the administration to renew your bus service.");
            }}
          />
        </div>

        {/* Content Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 sm:gap-8">
          {/* Left Column */}
          <div className="lg:col-span-2 space-y-6 sm:space-y-8">
            {/* Personal Information */}
            <Card className="group relative overflow-hidden border border-slate-200/80 dark:border-white/10 shadow-sm hover:shadow-md transition-shadow duration-200 bg-white dark:bg-gray-900 pt-0 gap-0 rounded-2xl">
              <div className="bg-amber-50/70 dark:bg-amber-950/20 border-b border-amber-200/60 dark:border-amber-800/30 p-4 sm:p-5">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-amber-100/80 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400">
                    <User className="h-4 w-4 sm:h-5 sm:w-5" />
                  </div>
                  <div>
                    <h3 className="text-base sm:text-lg font-semibold text-slate-900 dark:text-white">Personal information</h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Basic personal details</p>
                  </div>
                </div>
              </div>
              <CardContent className="p-4 sm:p-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1">
                  <InfoRow label="Email" value={studentData.email || studentData.emailAddress || "Not provided"} icon={Mail} valueClassName="truncate" />
                  <InfoRow label="Phone" value={studentData.phoneNumber || studentData.phone || "Not provided"} icon={Phone} />
                  <InfoRow label="Date of birth" value={formatDate(studentData.dob || studentData.dateOfBirth)} icon={Calendar} />
                  <InfoRow
                    label="Gender"
                    value={
                      studentData.gender
                        ? studentData.gender.charAt(0).toUpperCase() + studentData.gender.slice(1).toLowerCase()
                        : "Not provided"
                    }
                    icon={User}
                  />
                  <InfoRow label="Blood group" value={studentData.bloodGroup || "Not provided"} icon={Heart} />
                  <InfoRow label="Address" value={studentData.address || studentData.location || "Not provided"} icon={Home} valueClassName="line-clamp-2" />
                </div>
              </CardContent>
            </Card>

            {/* Academic Information */}
            <Card className="group relative overflow-hidden border border-slate-200/80 dark:border-white/10 shadow-sm hover:shadow-md transition-shadow duration-200 bg-white dark:bg-gray-900 pt-0 gap-0 rounded-2xl">
              <div className="bg-sky-50/70 dark:bg-sky-950/20 border-b border-sky-200/60 dark:border-sky-800/30 p-4 sm:p-5">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-sky-100/80 text-sky-700 dark:bg-sky-500/15 dark:text-sky-400">
                    <GraduationCap className="h-4 w-4 sm:h-5 sm:w-5" />
                  </div>
                  <div>
                    <h3 className="text-base sm:text-lg font-semibold text-slate-900 dark:text-white">Academic information</h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Enrollment and shift details</p>
                  </div>
                </div>
              </div>
              <CardContent className="p-4 sm:p-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1">
                  <InfoRow label="Enrollment ID" value={studentData.enrollmentId || "Not provided"} icon={Hash} valueClassName="font-mono" />
                  <InfoRow label="Semester" value={studentData.semester || "Not provided"} icon={GraduationCap} />
                  <InfoRow label="Shift" value={studentData.shift || "Not set"} icon={Clock} />
                  <InfoRow label="Faculty" value={studentData.faculty || "Not provided"} icon={Building} valueClassName="break-words" />
                  <InfoRow label="Department" value={studentData.department || "Not provided"} icon={BookOpen} valueClassName="break-words leading-snug" />
                  <InfoRow
                    label="Session"
                    value={
                      studentData.sessionStartYear && studentData.sessionEndYear
                        ? `${studentData.sessionStartYear}-${studentData.sessionEndYear}`
                        : "Not set"
                    }
                    icon={Calendar}
                  />
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Right Column */}
          <div className="space-y-6 sm:space-y-8">
            {/* Account Information */}
            <Card className="group relative overflow-hidden border border-slate-200/80 dark:border-white/10 shadow-sm hover:shadow-md transition-shadow duration-200 bg-white dark:bg-gray-900 p-0 gap-0 rounded-2xl">
              <div className="bg-slate-50/90 dark:bg-white/[0.03] border-b border-slate-200/80 dark:border-white/10 p-4 sm:p-5">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-blue-100/70 text-blue-700 dark:bg-blue-500/15 dark:text-blue-400">
                    <Shield className="h-4 w-4 sm:h-5 sm:w-5" />
                  </div>
                  <div>
                    <h3 className="text-base sm:text-lg font-semibold text-slate-900 dark:text-white">Account information</h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Membership validity</p>
                  </div>
                </div>
              </div>
              <CardContent className="p-5 sm:p-6">
                <div className="grid grid-cols-2 gap-4 md:gap-6">
                  <div>
                    <p className="text-[11px] sm:text-xs font-medium text-muted-foreground mb-1">
                      Status
                    </p>
                    <p className="text-xs sm:text-sm font-medium text-emerald-600 dark:text-emerald-400 capitalize">
                      {studentData.status || "Active"}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] sm:text-xs font-medium text-muted-foreground mb-1">
                      Valid until
                    </p>
                    <p className="text-xs sm:text-sm font-normal text-gray-900 dark:text-white">
                      {formatDate(studentData.validUntil)}
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      {/* Bus Pass QR Modal */}
      {showQRModal && (
        <StudentQRDisplay
          isOpen={showQRModal}
          onClose={() => setShowQRModal(false)}
          studentUid={studentData.uid || currentUser?.uid || ""}
          studentName={studentData.fullName || studentData.name || "Student"}
          enrollmentId={studentData.enrollmentId}
          busNumber={studentData.busId || studentData.busId}
          routeName={studentData.routeId || studentData.routeId}
          validUntil={studentData.validUntil}
          isActive={hasTransportEntitlement(studentData)}
        />
      )}

      {/* Profile Image Update Modal — lazily mounted only when opened */}
      {showProfileUpdateModal && (
        <ProfileImageUpdateModal
          isOpen={showProfileUpdateModal}
          onClose={() => setShowProfileUpdateModal(false)}
          currentImageUrl={studentData.profilePhotoUrl}
          onConfirm={handleProfileImageUpdate}
          requiresApproval={true}
        />
      )}
    </div>
  );
}
