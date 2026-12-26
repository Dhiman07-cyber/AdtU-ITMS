"use client";

import DispatchReviewPanel from "@/components/maps/DispatchReviewPanel";
import FleetMap from "@/components/maps/FleetMap";

export default function ModeratorFleetMapPage() {
  return (
    <div className="fleet-map-page-container w-full min-h-dvh lg:h-dvh lg:max-h-dvh overflow-y-auto lg:overflow-hidden no-scrollbar bg-[#E8EBED] dark:bg-[#18191A] p-3 sm:p-3.5 pb-3.5 sm:pb-4 flex flex-col box-border">
      <div className="flex-1 min-h-0 flex flex-col">
        <FleetMap role="moderator" />
      </div>
      <DispatchReviewPanel role="moderator" />
    </div>
  );
}
