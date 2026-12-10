"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { notificationsAccountFilter } from "@/lib/notifications/unread-count";
import type { Notification } from "@/types";

/**
 * Headless listener mounted once in DashboardShell.
 * Listens for live `INSERT` events on `notifications` where
 * `type === 'conversation_assigned'` for the current user and shows
 * a sonner toast with an "Open" action linking to `/inbox?c=...`.
 * Never fetches existing rows, so old notifications never fire on load.
 */
export function AssignmentToastListener() {
  const { user, accountId } = useAuth();
  const router = useRouter();
  const t = useTranslations("AssignmentToast");
  const seenIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!user?.id || !accountId) return;
    const supabase = createClient();

    const channel = supabase
      .channel(`assignment-toast:${accountId}:${user.id}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "notifications",
          filter: notificationsAccountFilter(accountId),
        },
        (payload) => {
          const row = payload.new as Partial<Notification> | undefined;
          if (!row?.id || !row.conversation_id) return;
          if (row.user_id !== user.id) return;
          if (row.type !== "conversation_assigned") return;
          if (seenIdsRef.current.has(row.id)) return;
          seenIdsRef.current.add(row.id);

          toast(row.title || t("newLeadTitle"), {
            description: row.body || undefined,
            action: {
              label: t("open"),
              onClick: () => router.push(`/inbox?c=${row.conversation_id}`),
            },
          });
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [user?.id, accountId, router, t]);

  return null;
}
