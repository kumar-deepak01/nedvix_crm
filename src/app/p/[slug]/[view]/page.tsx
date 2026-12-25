import "@/components/workforce/employee-today.css";
import "@/components/workforce/employee-sections.css";
import { notFound } from "next/navigation";
import { Personal } from "@/components/workforce/employee-portal";
import { RegisterBoard } from "@/components/workforce/workforce";
export const metadata = {
  title: "Employee portal · NEDVIX",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default" as const,
    title: "NEDVIX Employee",
  },
  robots: { index: false, follow: false },
  referrer: "no-referrer" as const,
};
export default async function Portal({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; view: string }>;
  searchParams: Promise<{ hr?: string }>;
}) {
  const { slug, view } = await params;
  if (
    !/^[a-z0-9][a-z0-9-]{2,47}$/.test(slug) ||
    !["employee", "attendance"].includes(view)
  )
    notFound();
  if (view === "attendance" && (await searchParams).hr === "1")
    return (
      <main className="wpage">
        <RegisterBoard slug={slug} mode="attendance" />
      </main>
    );
  return <Personal key={slug} slug={slug} punch={view === "attendance"} />;
}
