"use client";

import MobileBottomNav from "@/components/navigation/MobileBottomNav";
import { cn } from "@/lib/utils";
import { Home, MapPin, QrCode, RefreshCcw, User } from "lucide-react";
import { usePathname } from "next/navigation";
import { ReactNode } from "react";
import StudentAuthWrapper from "./StudentAuthWrapper";

interface StudentLayoutProps {
  children: ReactNode;
}

const STUDENT_NAV_ITEMS = [
  { href: "/student", icon: Home, label: "Dashboard" },
  { href: "/student/track-bus", icon: MapPin, label: "Track Bus" },
  { href: "/student/bus-pass", icon: QrCode, label: "Bus Pass" },
  { href: "/student/renew", icon: RefreshCcw, label: "Renewal" },
  { href: "/student/profile", icon: User, label: "Profile" },
];

export default function StudentLayout({ children }: StudentLayoutProps) {
  const pathname = usePathname();

  const isDashboard = pathname === '/student';
  const isBusPass = pathname === '/student/bus-pass';

  return (
    <StudentAuthWrapper>
      <div className={cn(
        "flex-1 flex flex-col w-full max-w-full min-w-0 bg-[#FFF6F3] dark:bg-[#0a0f1f] text-slate-800 dark:text-slate-100 transition-colors duration-200",
        isDashboard ? "pb-0" : isBusPass ? "h-[calc(100dvh-48px)] max-h-[calc(100dvh-48px)] pb-14 md:pb-0 overflow-hidden" : "pb-16 md:pb-0"
      )}>
        {children}
      </div>

      <MobileBottomNav
        id="student-bottom-nav"
        items={STUDENT_NAV_ITEMS}
        rootHref="/student"
        accent="rose"
      />
    </StudentAuthWrapper>
  );
}







