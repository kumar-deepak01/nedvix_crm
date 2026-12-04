'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  EMBEDDED_SIGNUP_ERRORS,
  type CoexistenceConnectionPublic,
} from '@/lib/whatsapp/coexistence/types';

declare global {
  interface Window {
    FB?: {
      init: (opts: {
        appId: string;
        autoLogAppEvents?: boolean;
        xfbml?: boolean;
        version: string;
      }) => void;
      login: (
        cb: (res: { authResponse?: { code?: string }; status?: string }) => void,
        opts: Record<string, unknown>,
      ) => void;
    };
    fbAsyncInit?: () => void;
  }
}

interface StatusPayload {
  availability: {
    enabled: boolean;
    appId: string | null;
    configId: string | null;
    configured: boolean;
  };
  connection: CoexistenceConnectionPublic | null;
  activeConfig: {
    connection_type: 'manual_api' | 'coexistence';
    phone_number_id: string;
    status: string;
  } | null;
  hasManualBackup: boolean;
  manualBackup: { phone_number_id: string; waba_id: string | null } | null;
}

const TRUSTED_META_ORIGINS = new Set([
  'https://www.facebook.com',
  'https://web.facebook.com',
  'https://business.facebook.com',
]);

function loadFacebookSdk(appId: string): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('Browser only'));
  if (window.FB) {
    window.FB.init({ appId, autoLogAppEvents: true, xfbml: true, version: 'v21.0' });
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB?.init({ appId, autoLogAppEvents: true, xfbml: true, version: 'v21.0' });
      resolve();
    };
    const existing = document.getElementById('facebook-jssdk');
    if (existing) return;
    const script = document.createElement('script');
    script.id = 'facebook-jssdk';
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.async = true;
    script.defer = true;
    script.onerror = () => reject(new Error('Failed to load Facebook SDK'));
    document.body.appendChild(script);
  });
}

export function CoexistenceConnect({
  onConnectionChanged,
}: {
  onConnectionChanged?: () => void;
}) {
  const [data, setData] = useState<StatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [infoOpen, setInfoOpen] = useState(false);
  const [infoAck, setInfoAck] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [switchAck, setSwitchAck] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [pendingSwitchConn, setPendingSwitchConn] =
    useState<CoexistenceConnectionPublic | null>(null);

  const sessionDataRef = useRef<{
    waba_id?: string;
    phone_number_id?: string;
    business_id?: string;
  } | null>(null);
  const oauthStateRef = useRef<string | null>(null);
  const completingRef = useRef(false);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/whatsapp/coexistence/status', {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const json = (await res.json()) as StatusPayload;
      setData(json);
    } catch {
      // Ignore transient status fetch failure
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  const submitCompletion = useCallback(
    async (code: string) => {
      if (completingRef.current) return;
      const session = sessionDataRef.current;
      if (!session?.waba_id || !session?.phone_number_id) {
        toast.error(
          'Meta Embedded Signup did not return WABA or Phone Number details. Please try again.',
        );
        setLaunching(false);
        return;
      }

      completingRef.current = true;
      try {
        const res = await fetch('/api/whatsapp/coexistence/complete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            state: oauthStateRef.current ?? '',
            code,
            waba_id: session.waba_id,
            phone_number_id: session.phone_number_id,
            business_id: session.business_id ?? null,
          }),
        });
        const json = await res.json();
        if (!res.ok) {
          toast.error(json.error ?? 'Coexistence onboarding failed.');
          return;
        }

        await fetchStatus();
        if (json.requiresSwitchConfirmation && json.connection) {
          setPendingSwitchConn(json.connection);
          setSwitchAck(false);
          setSwitchOpen(true);
        } else {
          toast.success('WhatsApp Business App Coexistence connected!');
          onConnectionChanged?.();
        }
      } catch {
        toast.error('Network error completing Coexistence onboarding.');
      } finally {
        completingRef.current = false;
        setLaunching(false);
      }
    },
    [fetchStatus, onConnectionChanged],
  );

  const handleContinueWithMeta = async () => {
    const appId = data?.availability.appId;
    const configId = data?.availability.configId;
    if (!appId || !configId) {
      toast.error('Coexistence Meta App configuration is missing.');
      return;
    }

    setInfoOpen(false);
    setLaunching(true);
    sessionDataRef.current = null;
    oauthStateRef.current = null;
    completingRef.current = false;

    try {
      const stateRes = await fetch('/api/whatsapp/coexistence/state', {
        method: 'POST',
      });
      const stateJson = await stateRes.json().catch(() => null);
      if (!stateRes.ok || !stateJson?.state) {
        setLaunching(false);
        toast.error(stateJson?.error ?? 'Failed to initialize secure OAuth state.');
        return;
      }
      oauthStateRef.current = stateJson.state;
    } catch {
      setLaunching(false);
      toast.error('Network error initializing OAuth state.');
      return;
    }

    const onMessage = (event: MessageEvent) => {
      if (!TRUSTED_META_ORIGINS.has(event.origin)) return;
      let payload: Record<string, unknown> | null = null;
      try {
        payload =
          typeof event.data === 'string'
            ? (JSON.parse(event.data) as Record<string, unknown>)
            : (event.data as Record<string, unknown>);
      } catch {
        return;
      }
      if (!payload || payload.type !== 'WA_EMBEDDED_SIGNUP') return;

      const ev = payload.event as string | undefined;
      const evData = (payload.data ?? {}) as Record<string, unknown>;

      if (ev === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
        const wabaId =
          (evData.waba_id as string | undefined) ||
          (Array.isArray(evData.messaging_account_ids)
            ? (evData.messaging_account_ids[0] as string | undefined)
            : undefined);
        sessionDataRef.current = {
          waba_id: wabaId,
          phone_number_id: evData.phone_number_id as string | undefined,
          business_id: evData.business_id as string | undefined,
        };
      } else if (ev === 'CANCEL') {
        setLaunching(false);
        toast.info('Meta Embedded Signup was cancelled.');
        window.removeEventListener('message', onMessage);
      } else if (ev === 'ERROR') {
        setLaunching(false);
        const code = String(evData.error_code ?? '');
        toast.error(
          EMBEDDED_SIGNUP_ERRORS[code] ||
            (evData.error_message as string | undefined) ||
            'Meta Embedded Signup failed.',
        );
        window.removeEventListener('message', onMessage);
      }
    };

    window.addEventListener('message', onMessage);

    try {
      await loadFacebookSdk(appId);
      window.FB?.login(
        (response) => {
          window.removeEventListener('message', onMessage);
          const code = response?.authResponse?.code;
          if (!code) {
            setLaunching(false);
            return;
          }
          void submitCompletion(code);
        },
        {
          config_id: configId,
          response_type: 'code',
          override_default_response_type: true,
          extras: {
            setup: {},
            featureType: 'whatsapp_business_app_onboarding',
            sessionInfoVersion: '3',
          },
        },
      );
    } catch (err) {
      window.removeEventListener('message', onMessage);
      setLaunching(false);
      toast.error(
        err instanceof Error ? err.message : 'Failed to start Meta Embedded Signup.',
      );
    }
  };

  const handleSyncNow = async () => {
    setSyncing(true);
    try {
      const res = await fetch('/api/whatsapp/coexistence/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connection_id: data?.connection?.id }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error ?? 'Failed to start Coexistence sync.');
        return;
      }
      await fetchStatus();
      if (json.expired) {
        toast.error('24-hour sync window expired. Re-onboarding is required.');
      } else {
        toast.success('Contacts and chat history sync requested.');
      }
    } catch {
      toast.error('Network error triggering Coexistence sync.');
    } finally {
      setSyncing(false);
    }
  };

  const handleConfirmSwitch = async () => {
    if (!pendingSwitchConn) return;
    setSwitching(true);
    try {
      const res = await fetch('/api/whatsapp/coexistence/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'switch_to_coexistence',
          coexistence_connection_id: pendingSwitchConn.id,
          confirmed: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error ?? 'Failed to switch connection.');
        return;
      }
      setSwitchOpen(false);
      toast.success('Switched active connection to Coexistence.');
      await fetchStatus();
      onConnectionChanged?.();
    } catch {
      toast.error('Network error switching connection.');
    } finally {
      setSwitching(false);
    }
  };

  const handleRollback = async () => {
    setSwitching(true);
    try {
      const res = await fetch('/api/whatsapp/coexistence/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'rollback_to_manual', confirmed: true }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error ?? 'Rollback failed.');
        return;
      }
      toast.success('Rolled back active routing to Manual API.');
      await fetchStatus();
      onConnectionChanged?.();
    } catch {
      toast.error('Network error during rollback.');
    } finally {
      setSwitching(false);
    }
  };

  if (loading) return null;

  const enabled = Boolean(data?.availability.enabled);
  const conn = data?.connection;
  const activeType = data?.activeConfig?.connection_type;

  const remainingHours = conn?.sync_deadline_at
    ? Math.max(
        0,
        Math.round(
          (new Date(conn.sync_deadline_at).getTime() - Date.now()) / 3600000,
        ),
      )
    : null;

  return (
    <div className="space-y-4">
      {/* Coexistence Action Button beside Manual API */}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          onClick={() => {
            setInfoAck(false);
            setInfoOpen(true);
          }}
          disabled={!enabled || launching}
          className="bg-primary hover:bg-primary/90 text-primary-foreground"
        >
          {launching ? (
            <>
              <Loader2 className="mr-2 size-4 animate-spin" />
              Connecting with Meta...
            </>
          ) : (
            <>
              <Smartphone className="mr-2 size-4" />
              Connect with Meta (Coexistence)
            </>
          )}
        </Button>

        {!enabled && (
          <span className="text-xs text-muted-foreground">
            Coexistence is disabled for this workspace (`coexistence_enabled` off).
          </span>
        )}

        {activeType === 'coexistence' && data?.hasManualBackup && (
          <Button
            type="button"
            variant="outline"
            onClick={handleRollback}
            disabled={switching}
            className="border-border text-muted-foreground hover:text-foreground"
          >
            <RotateCcw className="mr-2 size-4" />
            Rollback to Manual API
          </Button>
        )}
      </div>

      {/* Coexistence Status Panel */}
      {conn && (
        <Card className="border-border bg-card">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <ShieldCheck className="size-4 text-primary" />
                Coexistence Status
              </CardTitle>
              <Badge variant={conn.status === 'disconnected' ? 'destructive' : 'secondary'}>
                {conn.status}
              </Badge>
            </div>
            <CardDescription>
              {conn.display_phone_number || conn.phone_number_id} · WABA {conn.waba_id}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            {conn.status === 'disconnected' && (
              <Alert className="border-red-700/50 bg-red-950/30">
                <AlertTriangle className="size-4 text-red-400" />
                <AlertTitle className="text-red-200">Coexistence Disconnected</AlertTitle>
                <AlertDescription className="text-red-100/80">
                  Reason: {conn.disconnected_reason || 'Unknown'}{' '}
                  {conn.disconnected_by ? `(${conn.disconnected_by})` : ''}. Re-onboard
                  from the WhatsApp Business app to reconnect.
                </AlertDescription>
              </Alert>
            )}

            <div className="grid gap-2 sm:grid-cols-2 text-muted-foreground">
              <div>
                Platform: <span className="text-foreground">{conn.platform_type || '—'}</span> ·
                Biz App: <span className="text-foreground">{conn.is_on_biz_app ? 'Yes' : 'No'}</span>
              </div>
              <div>
                Remaining sync window:{' '}
                <span className="text-foreground">
                  {remainingHours !== null ? `${remainingHours}h` : '—'}
                </span>
              </div>
              <div>
                Contacts sync:{' '}
                <span className="text-foreground">{conn.contacts_sync_status}</span>
              </div>
              <div>
                History sync:{' '}
                <span className="text-foreground">
                  {conn.history_sync_status} ({conn.history_progress}%)
                </span>
              </div>
            </div>

            {conn.last_error && (
              <p className="text-amber-400">{conn.last_error}</p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleSyncNow}
                disabled={
                  syncing ||
                  (conn.contacts_sync_status !== 'pending' &&
                    conn.history_sync_status !== 'pending')
                }
              >
                {syncing ? (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="mr-1.5 size-3.5" />
                )}
                Sync Contacts & History (One-shot)
              </Button>
              <span className="text-[11px] text-muted-foreground">
                To disconnect: WhatsApp Business app → Settings → Account → Business Platform → Disconnect Account
              </span>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Pre-onboarding Info Modal */}
      <Dialog open={infoOpen} onOpenChange={setInfoOpen}>
        <DialogContent className="max-w-lg bg-card border-border">
          <DialogHeader>
            <DialogTitle>Connect WhatsApp Business App (Coexistence)</DialogTitle>
            <DialogDescription>
              Keep using the WhatsApp Business app on your phone while connecting the same number to this CRM.
            </DialogDescription>
          </DialogHeader>
          <ul className="space-y-1.5 text-xs text-muted-foreground list-disc pl-4">
            <li>Requires WhatsApp Business app version 2.24.17 or higher.</li>
            <li>Keep your phone nearby with the WhatsApp Business app open during sync.</li>
            <li>Existing linked devices (including any Baileys/QR session) will be unlinked.</li>
            <li>Contacts and up to 180 days of 1:1 chat history can sync once (history can be declined).</li>
            <li>Group chats are not synced; broadcast lists become read-only; disappearing messages are turned off.</li>
            <li>Throughput is fixed at 20 msg/sec; Business app messages stay free while Cloud API messages are billed.</li>
            <li>The 24-hour customer service window opens only when a customer messages after onboarding.</li>
            <li className="text-foreground font-medium">
              Your number will NOT be unregistered and your phone app keeps working normally.
            </li>
          </ul>
          <label className="flex items-start gap-2 pt-2 text-xs text-foreground cursor-pointer">
            <Checkbox
              checked={infoAck}
              onCheckedChange={(v) => setInfoAck(Boolean(v))}
            />
            <span>I understand these requirements and want to continue with Meta Embedded Signup.</span>
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setInfoOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!infoAck}
              onClick={handleContinueWithMeta}
              className="bg-primary text-primary-foreground"
            >
              Continue with Meta
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Connection Switching Confirmation Dialog */}
      <Dialog open={switchOpen} onOpenChange={setSwitchOpen}>
        <DialogContent className="max-w-lg bg-card border-border">
          <DialogHeader>
            <DialogTitle>Switch Active WhatsApp Connection?</DialogTitle>
            <DialogDescription>
              Your workspace currently has an active Manual API connection.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 text-xs text-muted-foreground">
            <p>
              <strong className="text-foreground">Current:</strong> Manual API (
              {data?.activeConfig?.phone_number_id})
            </p>
            <p>
              <strong className="text-foreground">Proposed:</strong> Coexistence (
              {pendingSwitchConn?.display_phone_number || pendingSwitchConn?.phone_number_id})
            </p>
            <div className="rounded border border-border bg-muted/40 p-2.5 space-y-1">
              <p className="flex items-center gap-1.5 text-foreground font-medium">
                <CheckCircle2 className="size-3.5 text-emerald-400" /> What remains unchanged:
              </p>
              <p>
                Messages, contacts, and conversations remain; existing Manual API credentials
                are backed up (not deleted); your number is not unregistered; Manual API
                rollback remains available; inbox and automations stay unchanged.
              </p>
            </div>
          </div>
          <label className="flex items-start gap-2 pt-2 text-xs text-foreground cursor-pointer">
            <Checkbox
              checked={switchAck}
              onCheckedChange={(v) => setSwitchAck(Boolean(v))}
            />
            <span>I confirm switching outbound/inbound routing to the Coexistence number.</span>
          </label>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setSwitchOpen(false)}
              disabled={switching}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!switchAck || switching}
              onClick={handleConfirmSwitch}
              className="bg-primary text-primary-foreground"
            >
              {switching && <Loader2 className="mr-2 size-4 animate-spin" />}
              Confirm Switch
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
