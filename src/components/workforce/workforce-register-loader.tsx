"use client";

import dynamic from "next/dynamic";

const RegisterBoard = dynamic(
  () =>
    import("@/components/workforce/workforce").then((module) => module.RegisterBoard),
);

export function WorkforceRegisterLoader({
  slug,
  mode,
}: {
  slug: string;
  mode: "attendance";
}) {
  return <RegisterBoard slug={slug} mode={mode} />;
}
