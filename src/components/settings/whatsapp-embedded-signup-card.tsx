'use client';

import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  BookOpen,
  CheckCircle2,
  Loader2,
  Sparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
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
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

const TRUSTED_META_ORIGINS = new Set([
  'https://www.facebook.com',
  'https://web.facebook.com',
  'https://business.facebook.com',
]);

function loadFacebookSdk(appId: string): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Browser environment required'));
  }
  if (window.FB) {
    window.FB.init({
      appId,
      autoLogAppEvents: true,
      xfbml: true,
      version: 'v26.0',
    });
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB?.init({
        appId,
        autoLogAppEvents: true,
        xfbml: true,
        version: 'v26.0',
      });
      resolve();
    };
    const existing = document.getElementById('facebook-jssdk');
    if (existing) {
      // Wait briefly if script tag already exists
      setTimeout(() => {
        if (window.FB) {
          window.FB.init({
            appId,
            autoLogAppEvents: true,
            xfbml: true,
            version: 'v26.0',
          });
          resolve();
        } else {
          reject(new Error('Facebook SDK did not initialize'));
        }
      }, 1500);
      return;
    }
    const script = document.createElement('script');
    script.id = 'facebook-jssdk';
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.async = true;
    script.defer = true;
    script.onerror = () => reject(new Error('Failed to load Meta JS SDK'));
    document.body.appendChild(script);
  });
}

const CHECKLIST_ITEMS = [
  'No manual webhook URL, verify token, or app secret entry required',
  'Creates or links WhatsApp Business Account (WABA)',
  'Verifies and attaches the WhatsApp phone number',
  'Auto-configures backend tokens, phone_number_id, waba_id, and webhook subscriptions',
] as const;

export function WhatsAppEmbeddedSignupCard({
  disabled = false,
  onConnected,
}: {
  disabled?: boolean;
  onConnected?: () => void;
}) {
  const [launching, setLaunching] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [fallbackNote, setFallbackNote] = useState<string | null>(null);

  const sessionDataRef = useRef<{
    waba_id?: string;
    phone_number_id?: string;
    business_id?: string;
  } | null>(null);
  const completingRef = useRef(false);

  const metaAppId = process.env.NEXT_PUBLIC_META_APP_ID?.trim() || '';
  const metaConfigId =
    process.env.NEXT_PUBLIC_META_EMBEDDED_CONFIG_ID?.trim() || '';
  const envConfigured = Boolean(metaAppId && metaConfigId);

  const completeSignup = useCallback(
    async (code: string) => {
      if (completingRef.current) return;
      const session = sessionDataRef.current;
      if (!session?.waba_id || !session?.phone_number_id) {
        toast.error(
          'Meta Embedded Signup did not return WABA or phone number details. Please try again or use manual setup above.',
        );
        setLaunching(false);
        return;
      }

      completingRef.current = true;
      try {
        const res = await fetch('/api/whatsapp/embedded-signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code,
            waba_id: session.waba_id,
            phone_number_id: session.phone_number_id,
            business_id: session.business_id ?? null,
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          toast.error(
            json.error ?? 'Failed to complete Meta Embedded Signup.',
          );
          return;
        }
        toast.success(
          'WhatsApp connected via Meta Embedded Signup! Messages can now flow into your CRM Inbox.',
        );
        setFallbackNote(null);
        onConnected?.();
      } catch {
        toast.error('Network error completing Meta Embedded Signup.');
      } finally {
        completingRef.current = false;
        setLaunching(false);
      }
    },
    [onConnected],
  );

  const handleLaunch = async () => {
    if (!envConfigured) {
      const msg =
        'Meta Embedded Signup is not configured yet (missing NEXT_PUBLIC_META_APP_ID or NEXT_PUBLIC_META_EMBEDDED_CONFIG_ID). Please use the manual/webhook setup above or check the Setup Guide.';
      setFallbackNote(msg);
      toast.error(msg);
      return;
    }

    setFallbackNote(null);
    setLaunching(true);
    sessionDataRef.current = null;
    completingRef.current = false;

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

      if (ev === 'FINISH' || ev === 'FINISH_ONLY_WABA') {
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
        window.removeEventListener('message', onMessage);
        setLaunching(false);
        toast.info('Meta Embedded Signup was cancelled.');
      } else if (ev === 'ERROR') {
        window.removeEventListener('message', onMessage);
        setLaunching(false);
        toast.error(
          (evData.error_message as string | undefined) ||
            'Meta Embedded Signup reported an error.',
        );
      }
    };

    window.addEventListener('message', onMessage);

    try {
      await loadFacebookSdk(metaAppId);
      if (!window.FB) {
        throw new Error('Meta JS SDK unavailable');
      }

      window.FB.login(
        (response) => {
          window.removeEventListener('message', onMessage);
          const code = response?.authResponse?.code;
          if (!code) {
            setLaunching(false);
            if (response?.status !== 'unknown') {
              toast.info('Meta Embedded Signup was cancelled or popups were blocked.');
            } else {
              setFallbackNote(
                'Popup may have been blocked by your browser. Allow popups for this site and try again, or use the manual/webhook setup above.',
              );
              toast.error('Meta login popup closed or blocked.');
            }
            return;
          }
          void completeSignup(code);
        },
        {
          config_id: metaConfigId,
          response_type: 'code',
          override_default_response_type: true,
          extras: {
            feature: 'whatsapp_embedded_signup',
            sessionInfoVersion: 3,
            setup: {},
          },
        },
      );
    } catch (err) {
      window.removeEventListener('message', onMessage);
      setLaunching(false);
      const msg =
        err instanceof Error
          ? err.message
          : 'Could not launch Meta Embedded Signup.';
      setFallbackNote(
        `${msg}. If popups or third-party scripts are blocked, you can use the manual/webhook setup above.`,
      );
      toast.error(msg);
    }
  };

  return (
    <>
      <Card className="border-border bg-card">
        <CardHeader className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-foreground text-base">
              Meta Embedded Signup (Recommended)
            </CardTitle>
            <Badge
              variant="secondary"
              className="border border-primary/30 bg-primary/10 text-primary text-[11px] font-medium"
            >
              <Sparkles className="mr-1 size-3" />
              Recommended
            </Badge>
          </div>
          <CardDescription className="text-muted-foreground">
            Optional automated alternative: you can either use the existing
            manual/webhook setup above or connect automatically in one click via
            Meta.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <ul className="space-y-2 text-xs text-muted-foreground">
            {CHECKLIST_ITEMS.map((item) => (
              <li key={item} className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-primary" />
                <span>{item}</span>
              </li>
            ))}
          </ul>

          {fallbackNote && (
            <p
              role="alert"
              className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
            >
              {fallbackNote}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button
              type="button"
              disabled={disabled || launching}
              onClick={() => void handleLaunch()}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {launching ? (
                <>
                  <Loader2 className="mr-1.5 size-4 animate-spin" />
                  Connecting with Meta...
                </>
              ) : (
                'Connect with Meta (Embedded Signup)'
              )}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setGuideOpen(true)}
              className="border-border text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <BookOpen className="mr-1.5 size-4" />
              Setup Guide
            </Button>
          </div>
        </CardContent>
      </Card>

      <Dialog open={guideOpen} onOpenChange={setGuideOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Meta Embedded Signup Setup Guide</DialogTitle>
            <DialogDescription>
              Use this optional one-click flow to link your WhatsApp Business
              Account automatically without copying tokens or webhook URLs.
            </DialogDescription>
          </DialogHeader>
          <ol className="list-decimal list-inside space-y-2 text-sm text-muted-foreground">
            <li>
              Click <strong className="text-foreground">Connect with Meta (Embedded Signup)</strong> and allow browser popups if prompted.
            </li>
            <li>
              Sign in with your Meta Business account and select or create your
              WhatsApp Business Account (WABA).
            </li>
            <li>
              Verify your WhatsApp phone number via SMS or voice code inside the
              Meta popup.
            </li>
            <li>
              NEDVIXCRM will automatically exchange the authorization code, store
              your encrypted credentials, and subscribe webhook events so
              messages arrive in your Inbox.
            </li>
          </ol>
          <p className="text-xs text-muted-foreground">
            Prefer manual setup? You can continue using the{' '}
            <strong className="text-foreground">WhatsApp connection</strong> and{' '}
            <strong className="text-foreground">Webhook Connection</strong>{' '}
            cards above at any time.
          </p>
        </DialogContent>
      </Dialog>
    </>
  );
}
