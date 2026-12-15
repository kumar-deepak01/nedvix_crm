"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { format } from "date-fns";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import { useAuth } from "@/hooks/use-auth";
import { hasMinRole } from "@/lib/auth/roles";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  ALLOWED_TEMPLATE_VARIABLES,
  APPOINTMENT_NOTIFICATION_TRIGGERS,
  buildMeetingLinkLabel,
  buildMeetingLinkSection,
  renderAppointmentNotificationMessage,
  type AppointmentMessageTemplate,
  type AppointmentNotificationLog,
  type AppointmentNotificationRule,
  type AppointmentNotificationTrigger,
} from "@/lib/calendar/notifications";
import type { CalendarEventType } from "@/lib/calendar/types";

const TRIGGER_LABELS: Record<AppointmentNotificationTrigger, string> = {
  "appointment.created": "Appointment Scheduled",
  "appointment.rescheduled": "Appointment Rescheduled",
  "appointment.cancelled": "Appointment Cancelled",
  "appointment.meeting_link_updated": "Meeting Link Updated",
  "appointment.completed": "Appointment Completed",
  "appointment.no_show": "Customer No-show",
};

const SAMPLE_VARS: Record<string, string> = {
  "contact.name": "Aarav Sharma",
  "contact.first_name": "Aarav",
  "contact.phone": "+919876543210",
  "contact.email": "aarav@example.com",
  "meeting.title": "Demo Class — Physics",
  "meeting.type": "Demo Class",
  "meeting.date": "Tue, Dec 15, 2026",
  "meeting.time": "05:30 PM",
  "meeting.end_time": "06:15 PM",
  "meeting.duration": "45 min",
  "meeting.timezone": "Asia/Kolkata",
  "meeting.mode": "online",
  "meeting.link": "https://meet.google.com/abc-defg-hij",
  "meeting.link_label": buildMeetingLinkLabel("Demo Class"),
  "meeting.link_section": buildMeetingLinkSection({
    eventTypeName: "Demo Class",
    meetingMode: "online",
    meetingLink: "https://meet.google.com/abc-defg-hij",
  }),
  "meeting.location": "Main Branch",
  "meeting.status": "scheduled",
  "meeting.previous_date": "Mon, Dec 14, 2026",
  "meeting.previous_time": "10:00 AM",
  "counsellor.name": "Priya Verma",
  "agent.name": "Priya Verma",
  "organization.name": "Nedvix Academy",
  "organization.website": "",
  "organization.phone": "",
};

export function AppointmentNotificationsSettings() {
  const { accountRole, account } = useAuth();
  const isAdmin = accountRole ? hasMinRole(accountRole, "admin") : false;

  const [loading, setLoading] = useState(true);
  const [templates, setTemplates] = useState<AppointmentMessageTemplate[]>([]);
  const [rules, setRules] = useState<AppointmentNotificationRule[]>([]);
  const [logs, setLogs] = useState<AppointmentNotificationLog[]>([]);
  const [eventTypes, setEventTypes] = useState<CalendarEventType[]>([]);
  const [waConnected, setWaConnected] = useState(false);

  // Template builder state
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tplName, setTplName] = useState("");
  const [tplTrigger, setTplTrigger] =
    useState<AppointmentNotificationTrigger>("appointment.created");
  const [tplEventTypeId, setTplEventTypeId] = useState<string>("__all__");
  const [tplBody, setTplBody] = useState("");
  const [tplActive, setTplActive] = useState(true);
  const [tplDefault, setTplDefault] = useState(false);
  const [savingTpl, setSavingTpl] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [notifRes, etRes] = await Promise.all([
        fetch("/api/calendar/notifications"),
        fetch("/api/calendar/event-types"),
      ]);
      if (notifRes.ok) {
        const d = await notifRes.json();
        setTemplates(d.templates ?? []);
        setRules(d.rules ?? []);
        setLogs(d.logs ?? []);
        setWaConnected(Boolean(d.whatsapp?.connected));
        if (!selectedId && d.templates?.length > 0) {
          const first = d.templates[0] as AppointmentMessageTemplate;
          setSelectedId(first.id);
          setTplName(first.name);
          setTplTrigger(first.trigger_type);
          setTplEventTypeId(first.event_type_id ?? "__all__");
          setTplBody(first.body);
          setTplActive(first.is_active);
          setTplDefault(first.is_default);
        }
      }
      if (etRes.ok) {
        const d = await etRes.json();
        setEventTypes(d.eventTypes ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const selectTemplate = (tpl: AppointmentMessageTemplate) => {
    setSelectedId(tpl.id);
    setTplName(tpl.name);
    setTplTrigger(tpl.trigger_type);
    setTplEventTypeId(tpl.event_type_id ?? "__all__");
    setTplBody(tpl.body);
    setTplActive(tpl.is_active);
    setTplDefault(tpl.is_default);
  };

  const startNewTemplate = () => {
    setSelectedId(null);
    setTplName("New Appointment Template");
    setTplTrigger("appointment.created");
    setTplEventTypeId("__all__");
    setTplBody(
      "Hi {{contact.first_name}}! 👋\n\nYour {{meeting.type}} with {{organization.name}} is scheduled for {{meeting.date}} at {{meeting.time}}.\n\nRegards,\n{{agent.name}}",
    );
    setTplActive(true);
    setTplDefault(false);
  };

  const insertVariable = (varName: string) => {
    const token = `{{${varName}}}`;
    const el = textareaRef.current;
    if (!el) {
      setTplBody((b) => `${b}${token}`);
      return;
    }
    const start = el.selectionStart ?? tplBody.length;
    const end = el.selectionEnd ?? tplBody.length;
    const next = tplBody.slice(0, start) + token + tplBody.slice(end);
    setTplBody(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const previewResult = useMemo(() => {
    const activeRule = rules.find((r) => r.trigger_type === tplTrigger);
    const selectedEt = eventTypes.find((et) => et.id === tplEventTypeId);
    const etName = selectedEt?.name || "Demo Class";
    return renderAppointmentNotificationMessage({
      templateBody: tplBody,
      autoIncludeMeetingLink: activeRule?.auto_include_meeting_link ?? true,
      variables: {
        ...SAMPLE_VARS,
        "meeting.type": etName,
        "meeting.link_label": buildMeetingLinkLabel(etName),
        "meeting.link_section": buildMeetingLinkSection({
          eventTypeName: etName,
          meetingMode: "online",
          meetingLink: SAMPLE_VARS["meeting.link"],
        }),
        "organization.name": account?.name || SAMPLE_VARS["organization.name"],
      },
    });
  }, [tplBody, tplTrigger, tplEventTypeId, eventTypes, rules, account?.name]);

  const handleSaveTemplate = async () => {
    if (!isAdmin || savingTpl) return;
    if (!tplName.trim() || !tplBody.trim()) {
      toast.error("Template name and message body are required.");
      return;
    }
    setSavingTpl(true);
    try {
      const res = await fetch("/api/calendar/notifications", {
        method: selectedId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          selectedId
            ? {
                kind: "template",
                id: selectedId,
                name: tplName.trim(),
                trigger_type: tplTrigger,
                event_type_id: tplEventTypeId === "__all__" ? null : tplEventTypeId,
                body: tplBody,
                is_active: tplActive,
                is_default: tplDefault,
              }
            : {
                name: tplName.trim(),
                trigger_type: tplTrigger,
                event_type_id: tplEventTypeId === "__all__" ? null : tplEventTypeId,
                body: tplBody,
                is_active: tplActive,
                is_default: tplDefault,
              },
        ),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Failed to save template.");
        return;
      }
      toast.success("Template saved.");
      if (data.template?.id) setSelectedId(data.template.id);
      void loadAll();
    } finally {
      setSavingTpl(false);
    }
  };

  const handleDeleteTemplate = async (id: string) => {
    if (!isAdmin) return;
    const res = await fetch(`/api/calendar/notifications?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      toast.error("Failed to delete template.");
      return;
    }
    toast.success("Template deleted.");
    if (selectedId === id) setSelectedId(null);
    void loadAll();
  };

  const handleUpdateRule = async (
    triggerType: AppointmentNotificationTrigger,
    patch: Partial<AppointmentNotificationRule>,
  ) => {
    if (!isAdmin) return;
    const res = await fetch("/api/calendar/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "rule",
        trigger_type: triggerType,
        ...patch,
      }),
    });
    if (!res.ok) {
      toast.error("Failed to update rule.");
      return;
    }
    toast.success("Notification rule updated.");
    void loadAll();
  };

  const handleRetry = async (logId: string) => {
    setRetryingId(logId);
    try {
      const res = await fetch(`/api/calendar/notifications/${logId}/retry`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Retry failed.");
        return;
      }
      toast.info(data.notification?.message || "Retry completed.");
      void loadAll();
    } finally {
      setRetryingId(null);
    }
  };

  if (loading) {
    return (
      <div className="flex h-48 items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-foreground">
            Appointment Notifications
          </h2>
          <p className="text-sm text-muted-foreground">
            Configure custom CRM WhatsApp confirmation templates, notification rules, and inspect delivery history.
          </p>
        </div>
        <Badge
          variant="outline"
          className={
            waConnected
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
              : "border-amber-500/30 bg-amber-500/10 text-amber-400"
          }
        >
          {waConnected ? "WhatsApp Connected" : "WhatsApp Not Connected"}
        </Badge>
      </div>

      <Tabs defaultValue="templates">
        <TabsList>
          <TabsTrigger value="templates">Message Templates</TabsTrigger>
          <TabsTrigger value="rules">Notification Rules</TabsTrigger>
          <TabsTrigger value="history">Delivery History</TabsTrigger>
        </TabsList>

        {/* Message Templates Builder */}
        <TabsContent value="templates" className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              {templates.map((tpl) => (
                <Button
                  key={tpl.id}
                  type="button"
                  size="sm"
                  variant={selectedId === tpl.id ? "default" : "outline"}
                  onClick={() => selectTemplate(tpl)}
                >
                  {tpl.name}
                  {tpl.is_default && " ★"}
                </Button>
              ))}
            </div>
            {isAdmin && (
              <Button type="button" size="sm" variant="outline" onClick={startNewTemplate}>
                <Plus className="mr-1 h-3.5 w-3.5" /> New Template
              </Button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Left: Editor */}
            <div className="space-y-3 rounded-xl border border-border bg-card p-4">
              <div>
                <Label className="text-xs">Template Name</Label>
                <Input
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value)}
                  disabled={!isAdmin}
                  className="mt-1"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-xs">Trigger</Label>
                  <Select
                    value={tplTrigger}
                    onValueChange={(v) =>
                      v && setTplTrigger(v as AppointmentNotificationTrigger)
                    }
                    disabled={!isAdmin}
                  >
                    <SelectTrigger className="mt-1 w-full">
                      <SelectValue>{TRIGGER_LABELS[tplTrigger]}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {APPOINTMENT_NOTIFICATION_TRIGGERS.map((tr) => (
                        <SelectItem key={tr} value={tr}>
                          {TRIGGER_LABELS[tr]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <Label className="text-xs">Meeting Type</Label>
                  <Select
                    value={tplEventTypeId}
                    onValueChange={(v) => v && setTplEventTypeId(v)}
                    disabled={!isAdmin}
                  >
                    <SelectTrigger className="mt-1 w-full">
                      <SelectValue>
                        {tplEventTypeId === "__all__"
                          ? "All meeting types"
                          : eventTypes.find((et) => et.id === tplEventTypeId)?.name ??
                            "All meeting types"}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__all__">All meeting types</SelectItem>
                      {eventTypes.map((et) => (
                        <SelectItem key={et.id} value={et.id}>
                          {et.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div>
                <Label className="text-xs">Message Content (Free-form inside 24h window)</Label>
                <Textarea
                  ref={textareaRef}
                  value={tplBody}
                  onChange={(e) => setTplBody(e.target.value)}
                  rows={8}
                  disabled={!isAdmin}
                  className="mt-1 font-mono text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-muted-foreground">
                  Insert Dynamic Variable
                </div>
                <div className="flex flex-wrap gap-1">
                  {ALLOWED_TEMPLATE_VARIABLES.map((v) => (
                    <button
                      key={v}
                      type="button"
                      disabled={!isAdmin}
                      onClick={() => insertVariable(v)}
                      className="rounded border border-border bg-muted px-1.5 py-0.5 text-[11px] text-foreground hover:border-primary"
                    >
                      {`{{${v}}}`}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 pt-1 text-xs">
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={tplActive}
                    disabled={!isAdmin}
                    onChange={(e) => setTplActive(e.target.checked)}
                  />
                  Active
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={tplDefault}
                    disabled={!isAdmin}
                    onChange={(e) => setTplDefault(e.target.checked)}
                  />
                  Default for trigger
                </label>
              </div>

              {isAdmin && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                  <div className="flex gap-2">
                    {selectedId && (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setSelectedId(null);
                            setTplName(`${tplName} (Copy)`);
                            setTplDefault(false);
                          }}
                        >
                          <Copy className="mr-1 h-3.5 w-3.5" /> Duplicate
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="text-red-400"
                          onClick={() => handleDeleteTemplate(selectedId)}
                        >
                          <Trash2 className="mr-1 h-3.5 w-3.5" /> Delete
                        </Button>
                      </>
                    )}
                  </div>
                  <Button type="button" size="sm" onClick={handleSaveTemplate} disabled={savingTpl}>
                    {savingTpl ? (
                      <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="mr-1.5 h-3.5 w-3.5" />
                    )}
                    Save Template
                  </Button>
                </div>
              )}
            </div>

            {/* Right: Live WhatsApp Preview */}
            <div className="space-y-3 rounded-xl border border-border bg-card p-4">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Live WhatsApp Preview
                </div>
                <span className="text-xs text-muted-foreground">
                  {previewResult.rendered.length} chars
                </span>
              </div>

              <div className="rounded-xl border border-emerald-500/20 bg-emerald-950/20 p-4">
                <div className="max-w-sm whitespace-pre-wrap rounded-lg bg-emerald-900/40 p-3 text-sm text-foreground shadow-sm">
                  {previewResult.rendered || "Empty message preview"}
                </div>
              </div>

              {previewResult.unresolvedVars.length > 0 ? (
                <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-300">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    Unknown or missing variables:{" "}
                    {previewResult.unresolvedVars.join(", ")}
                  </span>
                </div>
              ) : (
                <div className="flex items-center gap-2 text-xs text-emerald-400">
                  <CheckCircle2 className="h-4 w-4" />
                  All template variables are valid.
                </div>
              )}
            </div>
          </div>
        </TabsContent>

        {/* Notification Rules */}
        <TabsContent value="rules" className="mt-4 space-y-3">
          {APPOINTMENT_NOTIFICATION_TRIGGERS.map((trigger) => {
            const rule = rules.find((r) => r.trigger_type === trigger);
            const triggerTpls = templates.filter(
              (t) => t.trigger_type === trigger && t.is_active,
            );
            return (
              <div
                key={trigger}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4"
              >
                <div>
                  <div className="text-sm font-medium text-foreground">
                    {TRIGGER_LABELS[trigger]}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Trigger: <code>{trigger}</code>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-1.5 text-xs">
                    <input
                      type="checkbox"
                      checked={rule?.is_enabled ?? false}
                      disabled={!isAdmin}
                      onChange={(e) =>
                        handleUpdateRule(trigger, { is_enabled: e.target.checked })
                      }
                    />
                    Enabled
                  </label>
                  <label className="flex items-center gap-1.5 text-xs">
                    <input
                      type="checkbox"
                      checked={rule?.default_send_on_schedule ?? false}
                      disabled={!isAdmin}
                      onChange={(e) =>
                        handleUpdateRule(trigger, {
                          default_send_on_schedule: e.target.checked,
                        })
                      }
                    />
                    Auto-send default
                  </label>
                  <label className="flex items-center gap-1.5 text-xs">
                    <input
                      type="checkbox"
                      checked={rule?.auto_include_meeting_link ?? true}
                      disabled={!isAdmin}
                      onChange={(e) =>
                        handleUpdateRule(trigger, {
                          auto_include_meeting_link: e.target.checked,
                        })
                      }
                    />
                    Auto-include meeting link
                  </label>
                  <Select
                    value={rule?.template_id ?? "__none__"}
                    onValueChange={(v) =>
                      handleUpdateRule(trigger, {
                        template_id: !v || v === "__none__" ? null : v,
                      })
                    }
                    disabled={!isAdmin}
                  >
                    <SelectTrigger className="h-8 w-48 text-xs">
                      <SelectValue>
                        {rule?.template_id
                          ? templates.find((t) => t.id === rule.template_id)?.name ??
                            "Default template"
                          : "Default template"}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">Auto-select default</SelectItem>
                      {triggerTpls.map((t) => (
                        <SelectItem key={t.id} value={t.id}>
                          {t.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            );
          })}
        </TabsContent>

        {/* Delivery History */}
        <TabsContent value="history" className="mt-4 space-y-2">
          {logs.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
              No appointment WhatsApp notifications recorded yet.
            </div>
          ) : (
            logs.map((log) => (
              <div
                key={log.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-3 text-xs"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="capitalize">
                      {log.status.replace(/_/g, " ")}
                    </Badge>
                    <span className="font-medium text-foreground">
                      {log.trigger_type}
                    </span>
                    <span className="text-muted-foreground">
                      {format(new Date(log.created_at), "PP p")}
                    </span>
                  </div>
                  {log.error_message && (
                    <div className="text-red-400">{log.error_message}</div>
                  )}
                  {log.whatsapp_message_id && (
                    <div className="font-mono text-[11px] text-muted-foreground">
                      WA ID: {log.whatsapp_message_id}
                    </div>
                  )}
                </div>

                {(log.status === "failed" ||
                  log.status === "blocked_window_closed" ||
                  log.status === "blocked_disconnected") && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={retryingId === log.id}
                    onClick={() => handleRetry(log.id)}
                  >
                    {retryingId === log.id ? (
                      <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                    ) : (
                      <RefreshCw className="mr-1 h-3 w-3" />
                    )}
                    Retry
                  </Button>
                )}
              </div>
            ))
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
