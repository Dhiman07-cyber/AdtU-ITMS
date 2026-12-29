"use client";

import MobileBottomNav from "@/components/navigation/MobileBottomNav";
import { cn } from "@/lib/utils";
import { Home, Navigation, QrCode, User, Users } from "lucide-react";
import { usePathname } from "next/navigation";
import { ReactNode } from "react";

interface DriverLayoutProps {
  children: ReactNode;
}

const DRIVER_NAV_ITEMS = [
  { href: "/driver", icon: Home, label: "Dashboard" },
  { href: "/driver/live-tracking", icon: Navigation, label: "Start Trip" },
  { href: "/driver/scan-pass", icon: QrCode, label: "Scan Pass" },
  { href: "/driver/students", icon: Users, label: "Students" },
  { href: "/driver/profile", icon: User, label: "Profile" },
];

export default function DriverLayout({ children }: DriverLayoutProps) {
  const pathname = usePathname();

  const isDashboard = pathname === '/driver';
  const isUnscrollableDriverPage = pathname === '/driver/live-tracking' || pathname === '/driver/scan-pass';

  return (
    <>
      <div className={cn(
        "flex-1 flex flex-col w-full max-w-full min-w-0 bg-[#F8FAFC] dark:bg-[#0A0D16] text-slate-900 dark:text-slate-100",
        isDashboard ? "pt-12 pb-0" : isUnscrollableDriverPage ? "pt-12 h-dvh max-h-dvh overflow-hidden pb-[68px] md:pb-0" : "pt-12 pb-16 md:pb-0"
      )}>
        {children}
      </div>

      <MobileBottomNav
        id="driver-bottom-nav"
        items={DRIVER_NAV_ITEMS}
        rootHref="/driver"
        accent="blue"
      />
    </>
  );
}


