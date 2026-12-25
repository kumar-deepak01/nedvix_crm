"use client";

import dynamic from "next/dynamic";

const CalendarWorkspace = dynamic(
  () =>
    import("@/components/calendar/calendar-workspace").then(
      (m) => m.CalendarWorkspace,
    ),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-[calc(100dvh-8rem)] items-center justify-center rounded-xl border border-dashed border-border text-sm text-muted-foreground">
        Loading calendar...
      </div>
    ),
  },
);

export default function CalendarPage() {
  return <CalendarWorkspace />;
}
