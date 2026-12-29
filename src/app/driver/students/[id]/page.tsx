"use client";

import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/auth-context";
import { getStudentById as getStudentByUid } from "@/lib/dataService";
import { safeImageSrc } from "@/lib/security/url-sanitizer";
import { formatDateFlexible } from "@/lib/utils/date-utils";
import {
  AlertCircle,
  ArrowLeft,
  Bus,
  Calendar,
  Hash,
  MapPin,
  Navigation,
  Users,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { use, useEffect, useState } from "react";

const StatusBadge = ({ status }: { status: string }) => {
  const statusConfig: Record<string, { bg: string; text: string; dot: string }> = {
    active: {
      bg: "bg-emerald-50 border-emerald-200 dark:bg-emerald-500/10 dark:border-emerald-500/30",
      text: "text-emerald-700 dark:text-emerald-400",
      dot: "bg-emerald-500",
    },
    inactive: {
      bg: "bg-slate-100 border-slate-200 dark:bg-slate-500/10 dark:border-slate-500/30",
      text: "text-slate-600 dark:text-slate-400",
      dot: "bg-slate-400",
    },
    expired: {
      bg: "bg-red-50 border-red-200 dark:bg-red-500/10 dark:border-red-500/30",
      text: "text-red-700 dark:text-red-400",
      dot: "bg-red-500",
    },
  };
  const config = statusConfig[status?.toLowerCase()] || statusConfig.active;
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border ${config.bg} ${config.text}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${config.dot}`} />
      <span className="text-xs font-medium capitalize">{status || "Active"}</span>
    </span>
  );
};

const formatId = (id: string | undefined) => {
  if (!id) return "Not assigned";
  return id.replace(/^(\w+)_(\d+)$/i, (_match, prefix, number) => {
    return `${prefix.charAt(0).toUpperCase() + prefix.slice(1)}-${number}`;
  });
};

export default function DriverStudentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { currentUser, userData } = useAuth();
  const router = useRouter();
  const { id: studentId } = use(params);

  const [student, setStudent] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const fetchData = async () => {
      if (!currentUser?.uid || !studentId) return;

      try {
        const studentData = await getStudentByUid(studentId as string);
        if (studentData) {
          setStudent(studentData);
        } else {
          setError("Student data not found");
        }
      } catch (err) {
        console.error("Error fetching student:", err);
        setError("Failed to load student details");
      } finally {
        setLoading(false);
      }
    };

    void fetchData();
  }, [currentUser, studentId]);

  useEffect(() => {
    if (userData && userData.role !== "driver") {
      router.push(`/${userData.role}`);
    }
  }, [userData, router]);

  if (loading) {
    return (
      <div className="flex-1 min-h-[calc(100dvh-120px)] pb-12 bg-[#F8FAFC] dark:bg-[#0A0D16]">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 pt-6 pb-8 space-y-5">
          <div className="h-44 rounded-2xl bg-white dark:bg-gray-900 border border-slate-200 dark:border-white/10 animate-pulse" />
          <div className="h-56 rounded-2xl bg-white dark:bg-gray-900 border border-slate-200 dark:border-white/10 animate-pulse" />
        </div>
      </div>
    );
  }

  if (error || !student) {
    return (
      <div className="flex-1 min-h-[calc(100dvh-120px)] flex items-center justify-center bg-[#F8FAFC] dark:bg-[#0A0D16] px-4">
        <div className="text-center max-w-md mx-auto">
          <div className="mb-6 inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/20 text-red-600 dark:text-red-400">
            <AlertCircle className="w-8 h-8" />
          </div>
          <h1 className="text-2xl font-semibold text-slate-900 dark:text-white mb-2">
            Student not found
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mb-6">
            The student profile you are looking for does not exist or is not assigned to your bus.
          </p>
          <Button
            onClick={() => router.push("/driver/students")}
            className="bg-blue-600 hover:bg-blue-500 text-white rounded-xl px-6 h-10 text-sm font-medium"
          >
            <ArrowLeft className="w-4 h-4 mr-2" />
            Back to students
          </Button>
        </div>
      </div>
    );
  }

  const studentName = student.fullName || student.name || "Student";
  const pickupStop = student.stop_name || student.pickupPoint || "Assigned stop";
  const validUntilLabel = student.validUntil
    ? formatDateFlexible(student.validUntil, "Not set")
    : "Not set";

  return (
    <div className="flex-1 min-h-[calc(100dvh-120px)] pb-12 bg-[#F8FAFC] dark:bg-[#0A0D16]">
      {/* Desktop Header */}
      <div className="hidden md:block bg-white dark:bg-[#0c101d] border-b border-slate-200 dark:border-white/10">
        <div className="max-w-4xl mx-auto px-6 py-3 flex items-center gap-3">
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 rounded-lg hover:bg-slate-100 dark:hover:bg-white/10"
            onClick={() => router.push("/driver/students")}
            aria-label="Back to students"
          >
            <ArrowLeft className="w-4 h-4" />
          </Button>
          <div>
            <h1 className="text-base font-semibold text-slate-900 dark:text-white">
              Student profile
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Boarding and route details
            </p>
          </div>
        </div>
      </div>

      <main className="max-w-4xl mx-auto px-4 sm:px-6 pt-4 sm:pt-6 pb-8 space-y-5">
        {/* Identity Card */}
        <div className="rounded-2xl md:rounded-3xl bg-white dark:bg-gray-900 border border-slate-200 dark:border-white/10 shadow-sm p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row items-center sm:items-start gap-5">
            <div className="shrink-0">
              {student.profilePhotoUrl || student.profilePicture ? (
                <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-full overflow-hidden border-2 border-slate-200 dark:border-white/15 bg-slate-100 dark:bg-slate-800 shadow-sm">
                  <img
                    src={safeImageSrc(student.profilePhotoUrl || student.profilePicture)}
                    alt={studentName}
                    className="w-full h-full object-cover"
                  />
                </div>
              ) : (
                <Avatar className="w-24 h-24 sm:w-28 sm:h-28 border-2 border-slate-200 dark:border-white/15">
                  <AvatarFallback className="text-3xl font-semibold bg-blue-50 dark:bg-blue-500/15 text-blue-600 dark:text-blue-400">
                    {studentName.charAt(0).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
              )}
            </div>

            <div className="flex-1 min-w-0 text-center sm:text-left space-y-2">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white tracking-tight truncate">
                  {studentName}
                </h2>
                <div className="flex justify-center sm:justify-end">
                  <StatusBadge status={student.status} />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-1">
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200/70 dark:border-emerald-500/20 text-xs text-slate-800 dark:text-slate-100">
                  <Hash className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span className="font-medium font-mono">
                    {student.enrollmentId || "Not set"}
                  </span>
                </span>

                {student.gender && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-white/[0.05] border border-slate-200/80 dark:border-white/10 text-xs text-slate-700 dark:text-slate-200 capitalize">
                    <Users className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                    <span className="font-medium">{student.gender}</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* 4 Quick Boarding Tiles */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-5 pt-5 border-t border-slate-100 dark:border-white/10">
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/10 text-center space-y-1">
              <Bus className="w-4 h-4 mx-auto text-blue-600 dark:text-blue-400" />
              <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                {formatId(student.busId)}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Bus</p>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/10 text-center space-y-1">
              <Navigation className="w-4 h-4 mx-auto text-teal-600 dark:text-teal-400" />
              <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                {formatId(student.routeId)}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Route</p>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/10 text-center space-y-1">
              <MapPin className="w-4 h-4 mx-auto text-emerald-600 dark:text-emerald-400" />
              <p className="text-xs font-semibold text-slate-900 dark:text-white capitalize truncate">
                {student.shift || "Not set"}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Shift</p>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/10 text-center space-y-1">
              <Calendar className="w-4 h-4 mx-auto text-amber-600 dark:text-amber-400" />
              <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                {validUntilLabel}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Valid until</p>
            </div>
          </div>
        </div>

        {/* Boarding Details Card */}
        <div className="rounded-2xl md:rounded-3xl bg-white dark:bg-gray-900 border border-slate-200 dark:border-white/10 shadow-sm overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 dark:border-white/10 flex items-center gap-3">
            <div className="p-2 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-600 dark:text-blue-400">
              <Bus className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-white">
                Boarding details
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Authorized transit information for this student
              </p>
            </div>
          </div>

          <div className="px-5 py-2 divide-y divide-slate-100 dark:divide-white/5">
            <div className="flex items-center justify-between py-3 gap-4">
              <span className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                Pickup stop
              </span>
              <span className="text-xs sm:text-sm font-medium text-slate-900 dark:text-white text-right">
                {pickupStop}
              </span>
            </div>
            <div className="flex items-center justify-between py-3 gap-4">
              <span className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                Assigned bus
              </span>
              <span className="text-xs sm:text-sm font-medium text-slate-900 dark:text-white text-right">
                {formatId(student.busId)}
              </span>
            </div>
            <div className="flex items-center justify-between py-3 gap-4">
              <span className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                Assigned route
              </span>
              <span className="text-xs sm:text-sm font-medium text-slate-900 dark:text-white text-right">
                {formatId(student.routeId)}
              </span>
            </div>
            <div className="flex items-center justify-between py-3 gap-4">
              <span className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                Shift
              </span>
              <span className="text-xs sm:text-sm font-medium text-slate-900 dark:text-white capitalize text-right">
                {student.shift || "Not set"}
              </span>
            </div>
            <div className="flex items-center justify-between py-3 gap-4">
              <span className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                Valid until
              </span>
              <span className="text-xs sm:text-sm font-medium text-slate-900 dark:text-white text-right">
                {validUntilLabel}
              </span>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
