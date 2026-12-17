"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { Sparkles, Hand, Undo2, Loader2, Bot, Lock } from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useAuth } from "@/hooks/use-auth";
import {
  fetchAiAccountConfigSummary,
  type AiAccountConfigSummary,
} from "@/lib/ai/account-status-cache";

interface AiThreadBannerProps {
  conversationId: string;
  /** `conversations.ai_autoreply_disabled` — bot paused on this thread. */
  disabled: boolean;
  /** `conversations.ai_handoff_summary` — note the bot left on handoff. */
  handoffSummary?: string | null;
  /** `conversations.ai_reply_count` — number of AI replies sent on this thread. */
  aiReplyCount?: number;
  /** Current assignee; when a human owns the thread the bot won't run,
   *  so we surface that state and let admins hand back to AI. */
  assignedAgentId?: string | null;
  /** The acting agent — "Take over" assigns the thread to them. */
  currentUserId?: string | null;
  /** Called after a successful toggle so the parent can patch its local
   *  conversation state. */
  onChange?: (patch: {
    ai_autoreply_disabled: boolean;
    assigned_agent_id?: string | null;
  }) => void;
}

export function AiThreadBanner({
  conversationId,
  disabled,
  handoffSummary,
  aiReplyCount = 0,
  assignedAgentId,
  currentUserId,
  onChange,
}: AiThreadBannerProps) {
  const t = useTranslations("Inbox.aiBanner");
  const { accountId, canManageMembers, lockedModules } = useAuth();
  const [summary, setSummary] = useState<AiAccountConfigSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(disabled);
  useEffect(() => setPaused(disabled), [conversationId, disabled]);

  const moduleLocked =
    lockedModules.includes("agents") || Boolean(summary?.locked);

  useEffect(() => {
    if (!accountId || lockedModules.includes("agents")) return;
    let alive = true;
    fetchAiAccountConfigSummary(accountId).then((s) => {
      if (alive) setSummary(s);
    });
    return () => {
      alive = false;
    };
  }, [accountId, lockedModules]);

  const toggle = useCallback(
    async (nextPaused: boolean) => {
      setBusy(true);
      try {
        const res = await fetch(`/api/ai/autoreply/${conversationId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            paused: nextPaused,
            assign_to_me: nextPaused && canManageMembers && !assignedAgentId,
          }),
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          toast.error(j?.error ?? t("updateError"));
          return;
        }
        setPaused(nextPaused);
        onChange?.({
          ai_autoreply_disabled: nextPaused,
          ...(nextPaused && canManageMembers && !assignedAgentId && currentUserId
            ? { assigned_agent_id: currentUserId }
            : {}),
        });
        toast.success(nextPaused ? t("tookOver") : t("resumed"));
      } catch {
        toast.error(t("networkError"));
      } finally {
        setBusy(false);
      }
    },
    [conversationId, currentUserId, canManageMembers, assignedAgentId, onChange, t],
  );

  if (moduleLocked) {
    return (
      <Banner tone="muted">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground">
          <Lock className="h-3.5 w-3.5 flex-shrink-0" />
          <span className="truncate">
            AI Agents module is locked for this organization. Manual WhatsApp messaging remains active.
          </span>
        </div>
      </Banner>
    );
  }

  if (!summary || !summary.configured) return null;

  const capLabel = `${aiReplyCount}/${summary.maxPerConversation}`;

  if (!summary.autoReplyOn) {
    return (
      <Banner tone="muted">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground">
          <Bot className="h-3.5 w-3.5 flex-shrink-0" />
          <span className="truncate">
            AI auto-reply is currently disabled in workspace settings.
          </span>
        </div>
        <Link
          href="/agents"
          className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted"
        >
          Enable AI
        </Link>
      </Banner>
    );
  }

  // Paused here (a human took over, or the model handed off).
  if (paused) {
    return (
      <Banner tone="muted">
        <div className="min-w-0 flex-1">
          <p className="font-medium text-foreground">
            {t("pausedTitle")}{" "}
            <span className="font-normal text-muted-foreground">
              ({capLabel} replies)
            </span>
          </p>
          {handoffSummary && (
            <p className="truncate text-muted-foreground" title={handoffSummary}>
              {handoffSummary}
            </p>
          )}
        </div>
        <BannerButton onClick={() => toggle(false)} busy={busy} icon={Undo2}>
          {t("resume")}
        </BannerButton>
      </Banner>
    );
  }

  // Active on this thread (including auto-assigned counsellor threads).
  return (
    <Banner tone="primary">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <Sparkles className="h-3.5 w-3.5 flex-shrink-0 text-primary" />
        <span className="truncate font-medium text-foreground">
          {t("activeText")}{" "}
          <span className="font-normal text-muted-foreground">
            ({capLabel} replies)
          </span>
        </span>
      </div>
      <BannerButton onClick={() => toggle(true)} busy={busy} icon={Hand}>
        {t("takeOver")}
      </BannerButton>
    </Banner>
  );
}

function Banner({
  tone,
  children,
}: {
  tone: "primary" | "muted";
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-3 border-t px-4 py-2 text-xs",
        tone === "primary"
          ? "border-primary/20 bg-primary/5"
          : "border-border bg-muted/40",
      )}
    >
      {children}
    </div>
  );
}

function BannerButton({
  onClick,
  busy,
  icon: Icon,
  children,
}: {
  onClick: () => void;
  busy: boolean;
  icon: React.ComponentType<{ className?: string }>;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
    >
      {busy ? (
        <Loader2 className="h-3 w-3 animate-spin" />
      ) : (
        <Icon className="h-3 w-3" />
      )}
      {children}
    </button>
  );
}
