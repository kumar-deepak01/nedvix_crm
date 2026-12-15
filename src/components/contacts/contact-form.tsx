'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { useCan } from '@/hooks/use-can';
import { hasMinRole } from '@/lib/auth/roles';
import { addContactTag, deleteContactTag } from '@/lib/contacts/tag-api';
import { toast } from 'sonner';
import type { Contact, Tag, ContactTag } from '@/types';
import type { CalendarAssignedMember, CalendarBookingSettings, CalendarEventType } from '@/lib/calendar/types';
import type { AppointmentMessageTemplate } from '@/lib/calendar/notifications';
import {
  ContactScheduleFields,
  computeDraftIsoRange,
  createDefaultScheduleDraft,
  type ContactScheduleDraft,
} from '@/components/calendar/contact-schedule-fields';
import {
  findExistingContact,
  isExactMatch,
  isUniqueViolation,
  type ExistingContact,
} from '@/lib/contacts/dedupe';
import { parseInternationalPhone } from '@/lib/whatsapp/phone-utils';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Loader2, AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';

interface ContactFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contact?: Contact | null;
  contactTags?: ContactTag[];
  onSaved: () => void;
  /** Open an existing contact's detail view — used by the duplicate
   *  notice to jump to the contact that already owns this number. */
  onViewExisting?: (contactId: string) => void;
}

export function ContactForm({
  open,
  onOpenChange,
  contact,
  contactTags = [],
  onSaved,
  onViewExisting,
}: ContactFormProps) {
  const t = useTranslations('Contacts.form');
  const supabase = createClient();
  const { accountId, user, accountRole, account } = useAuth();
  const canSchedule = useCan('send-messages');
  const isAdmin = accountRole ? hasMinRole(accountRole, 'admin') : false;
  const isEdit = !!contact;
  const createdContactIdRef = useRef<string | null>(null);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [company, setCompany] = useState('');
  const [saving, setSaving] = useState(false);

  // Duplicate-phone detection for NEW contacts. `exact` (same digits)
  // hard-blocks the save; a fuzzy trunk-variant match only warns. The
  // DB unique index (migration 022) is the real backstop — this is the
  // friendly heads-up before we get there.
  const [dupMatch, setDupMatch] = useState<
    { contact: ExistingContact; exact: boolean } | null
  >(null);
  const [checkingDup, setCheckingDup] = useState(false);

  const [tags, setTags] = useState<Tag[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [loadingTags, setLoadingTags] = useState(false);

  // C2: Schedule Meeting (default OFF)
  const [scheduleDraft, setScheduleDraft] = useState<ContactScheduleDraft>(() =>
    createDefaultScheduleDraft(user?.id ?? null),
  );
  const [eventTypes, setEventTypes] = useState<CalendarEventType[]>([]);
  const [members, setMembers] = useState<CalendarAssignedMember[]>([]);
  const [bookingSettings, setBookingSettings] = useState<CalendarBookingSettings | undefined>(undefined);
  const [notifTemplates, setNotifTemplates] = useState<AppointmentMessageTemplate[]>([]);
  const [autoIncludeMeetingLink, setAutoIncludeMeetingLink] = useState<boolean>(true);
  const [whatsappStatus, setWhatsappStatus] = useState<{
    connected: boolean;
    phone_number_id: string | null;
    window_open: boolean;
  } | undefined>(undefined);

  const updateScheduleDraft = useCallback(
    (patch: Partial<ContactScheduleDraft>) => {
      setScheduleDraft((prev) => ({ ...prev, ...patch }));
    },
    [],
  );

  useEffect(() => {
    if (open) {
      createdContactIdRef.current = null;
      setName(contact?.name ?? '');
      setPhone(contact?.phone ?? '');
      setEmail(contact?.email ?? '');
      setCompany(contact?.company ?? '');
      setSelectedTagIds(contactTags.map((ct) => ct.tag_id));
      setDupMatch(null);
      setScheduleDraft(createDefaultScheduleDraft(user?.id ?? null));
      fetchTags();
      if (canSchedule) {
        const notifUrl = contact?.id
          ? `/api/calendar/notifications?contact_id=${encodeURIComponent(contact.id)}`
          : '/api/calendar/notifications';
        Promise.all([
          fetch('/api/calendar/event-types').then((r) => (r.ok ? r.json() : null)),
          fetch('/api/calendar/options').then((r) => (r.ok ? r.json() : null)),
          fetch('/api/calendar/settings').then((r) => (r.ok ? r.json() : null)),
          fetch(notifUrl).then((r) => (r.ok ? r.json() : null)),
        ])
          .then(([etData, optData, setData, notifData]) => {
            if (etData?.eventTypes) setEventTypes(etData.eventTypes);
            if (optData?.members) setMembers(optData.members);
            if (setData?.settings) setBookingSettings(setData.settings);
            if (notifData?.templates) setNotifTemplates(notifData.templates);
            if (notifData?.whatsapp) setWhatsappStatus(notifData.whatsapp);
            const createdRule = (notifData?.rules ?? []).find(
              (r: {
                trigger_type: string;
                default_send_on_schedule?: boolean;
                auto_include_meeting_link?: boolean;
              }) => r.trigger_type === 'appointment.created',
            );
            setAutoIncludeMeetingLink(createdRule?.auto_include_meeting_link !== false);
            if (createdRule && createdRule.default_send_on_schedule === false) {
              setScheduleDraft((prev) => ({
                ...prev,
                send_whatsapp_confirmation: false,
              }));
            }
          })
          .catch(() => {});
      }
    }
  }, [open, contact, canSchedule, user?.id]);

  // Look up an existing contact with this number (new contacts only).
  // Runs on blur so we don't query on every keystroke.
  async function checkDuplicate() {
    if (isEdit || !accountId) return;
    const value = phone.trim();
    if (!value) {
      setDupMatch(null);
      return;
    }
    setCheckingDup(true);
    try {
      const existing = await findExistingContact(supabase, accountId, value);
      setDupMatch(
        existing
          ? { contact: existing, exact: isExactMatch(existing, value) }
          : null,
      );
    } finally {
      setCheckingDup(false);
    }
  }

  async function fetchTags() {
    setLoadingTags(true);
    const { data } = await supabase
      .from('tags')
      .select('*')
      .order('name');
    if (data) setTags(data);
    setLoadingTags(false);
  }

  function toggleTag(tagId: string) {
    setSelectedTagIds((prev) =>
      prev.includes(tagId)
        ? prev.filter((id) => id !== tagId)
        : [...prev, tagId]
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    if (!phone.trim()) {
      toast.error(t('phoneRequired'));
      return;
    }

    // A number typed here must carry its country code (leading `+`):
    // "4155551212" reads as a US number to the person typing it but is
    // delivered to +41 (Switzerland) by Meta (issue #586). Only checked
    // when the number actually changed — contacts created by the inbound
    // webhook store Meta's digits-only form, and editing their name must
    // not be blocked by a phone the user never touched.
    const phoneChanged = !isEdit || phone.trim() !== (contact?.phone ?? '');
    if (phoneChanged && !parseInternationalPhone(phone)) {
      toast.error(t('phoneNeedsCountryCode'));
      return;
    }

    // Hard-block an exact duplicate on create (the DB unique index is
    // the real backstop; this avoids a round-trip + a raw error toast).
    if (!isEdit && !createdContactIdRef.current && dupMatch?.exact) {
      toast.error(t('toastConflict'));
      return;
    }

    if (scheduleDraft.enabled) {
      if (!scheduleDraft.title.trim()) {
        toast.error('Meeting title is required.');
        return;
      }
      if (!computeDraftIsoRange(scheduleDraft)) {
        toast.error('Please select a valid meeting date and start time.');
        return;
      }
    }

    setSaving(true);

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const user = session?.user;
      if (!user) throw new Error(t('notAuthenticated'));
      if (!accountId) throw new Error(t('notLinkedToAccount'));

      let contactId = contact?.id ?? createdContactIdRef.current ?? undefined;

      if ((isEdit || createdContactIdRef.current) && contactId) {
        const { error } = await supabase
          .from('contacts')
          .update({
            name: name.trim() || null,
            phone: phone.trim(),
            email: email.trim() || null,
            company: company.trim() || null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', contactId);
        if (error) throw error;
      } else {
        const { data, error } = await supabase
          .from('contacts')
          .insert({
            user_id: user.id,
            account_id: accountId,
            name: name.trim() || null,
            phone: phone.trim(),
            email: email.trim() || null,
            company: company.trim() || null,
          })
          .select('id')
          .single();
        if (error) throw error;
        contactId = data.id;
        createdContactIdRef.current = data.id;
      }

      // Sync tags
      if (contactId) {
        const existingTagIds = new Set(contactTags.map((tag) => tag.tag_id));
        const desiredTagIds = new Set(selectedTagIds);
        const toRemove = [...existingTagIds].filter((id) => !desiredTagIds.has(id));
        const toAdd = [...desiredTagIds].filter((id) => !existingTagIds.has(id));

        for (const tagId of toRemove) {
          await deleteContactTag(contactId, tagId);
        }
        for (const tagId of toAdd) {
          await addContactTag(contactId, tagId);
        }
      }

      if (scheduleDraft.enabled && contactId) {
        const range = computeDraftIsoRange(scheduleDraft)!;
        const calRes = await fetch('/api/calendar/events', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: scheduleDraft.title.trim(),
            event_type_id: scheduleDraft.event_type_id || null,
            start_at: range.startIso,
            end_at: range.endIso,
            timezone: scheduleDraft.timezone || 'UTC',
            assigned_user_id: scheduleDraft.assigned_user_id || null,
            contact_id: contactId,
            meeting_mode: scheduleDraft.meeting_mode,
            meeting_link: scheduleDraft.meeting_link.trim() || null,
            location: scheduleDraft.location.trim() || null,
            notes: scheduleDraft.notes.trim() || null,
            send_whatsapp_confirmation: scheduleDraft.send_whatsapp_confirmation,
            notification_template_id: scheduleDraft.notification_template_id || null,
          }),
        });
        const calData = await calRes.json().catch(() => ({}));
        if (!calRes.ok) {
          toast.error(calData.error || 'Contact saved, but meeting could not be scheduled.');
          onSaved();
          return;
        }
        if (calData.overlap_warning) {
          toast.warning(calData.overlap_warning);
        }
        const notifMsg = calData.notification?.message;
        const notifStatus = calData.notification?.status;
        if (notifStatus === 'failed' || notifStatus === 'blocked_window_closed' || notifStatus === 'blocked_disconnected') {
          toast.warning(notifMsg || 'Contact saved and meeting scheduled.');
        } else {
          toast.success(notifMsg || 'Contact saved and meeting scheduled.');
        }
      } else {
        toast.success(isEdit ? t('toastSuccessEdit') : t('toastSuccessAdd'));
      }

      onOpenChange(false);
      onSaved();
    } catch (err: unknown) {
      // The unique index (migration 022) rejects a duplicate phone that
      // slipped past the on-blur check (race, or a format that
      // normalizes equal). Surface it as the friendly duplicate notice
      // and, for new contacts, point the user at the existing record.
      if (isUniqueViolation(err)) {
        toast.error(t('toastConflict'));
        if (!isEdit && accountId) {
          const existing = await findExistingContact(
            supabase,
            accountId,
            phone.trim(),
          );
          if (existing) setDupMatch({ contact: existing, exact: true });
        }
        return;
      }
      const message = err instanceof Error ? err.message : t('toastError');
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto bg-popover border-border text-popover-foreground sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-popover-foreground">
            {isEdit ? t('editTitle') : t('addTitle')}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {isEdit
              ? t('editDesc')
              : t('addDesc')}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="cf-name" className="text-muted-foreground">
              {t('nameLabel')}
            </Label>
            <Input
              id="cf-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('namePlaceholder')}
              className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="cf-phone" className="text-muted-foreground">
              {t('phoneLabel')} <span className="text-red-400">*</span>
            </Label>
            <Input
              id="cf-phone"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                if (dupMatch) setDupMatch(null);
              }}
              onBlur={checkDuplicate}
              placeholder={t('phonePlaceholder')}
              className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
            />
            {dupMatch ? (
              <div
                className={`flex items-start gap-2 rounded-md border px-2.5 py-2 text-xs ${
                  dupMatch.exact
                    ? 'border-red-500/40 bg-red-500/10 text-red-300'
                    : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                }`}
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <div className="space-y-1">
                  <p>
                    {dupMatch.exact
                      ? t('dupExact')
                      : t('dupSimilar')}
                  </p>
                  {onViewExisting && (
                    <button
                      type="button"
                      onClick={() => onViewExisting(dupMatch.contact.id)}
                      className="font-medium underline underline-offset-2 hover:no-underline"
                    >
                      {t('viewExisting', { name: dupMatch.contact.name || dupMatch.contact.phone })}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t('phoneHint')}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="cf-email" className="text-muted-foreground">
              {t('emailLabel')}
            </Label>
            <Input
              id="cf-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t('emailPlaceholder')}
              className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="cf-company" className="text-muted-foreground">
              {t('companyLabel')}
            </Label>
            <Input
              id="cf-company"
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              placeholder={t('companyPlaceholder')}
              className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
            />
          </div>

          <div className="space-y-2">
            <Label className="text-muted-foreground">{t('tagsLabel')}</Label>
            {loadingTags ? (
              <div className="flex items-center gap-2 text-muted-foreground text-sm">
                <Loader2 className="size-3 animate-spin" />
                {t('loadingTags')}
              </div>
            ) : tags.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t('noTagsAvailable')}
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {tags.map((tag) => {
                  const selected = selectedTagIds.includes(tag.id);
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      onClick={() => toggleTag(tag.id)}
                      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors cursor-pointer ${
                        selected
                          ? 'ring-2 ring-primary ring-offset-1 ring-offset-border'
                          : 'opacity-60 hover:opacity-100'
                      }`}
                      style={{
                        backgroundColor: tag.color + '20',
                        color: tag.color,
                        borderColor: tag.color,
                      }}
                    >
                      {tag.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {canSchedule && (
            <ContactScheduleFields
              draft={scheduleDraft}
              onChange={updateScheduleDraft}
              eventTypes={eventTypes}
              members={members}
              canAssignOthers={isAdmin}
              contactLabel={name.trim() || phone.trim() || undefined}
              contactPhone={phone.trim() || undefined}
              organizationName={account?.name}
              bookingSettings={bookingSettings}
              templates={notifTemplates}
              autoIncludeMeetingLink={autoIncludeMeetingLink}
              whatsappStatus={whatsappStatus}
            />
          )}

          <DialogFooter className="bg-popover border-border">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              className="border-border text-muted-foreground hover:bg-muted"
            >
              {t('cancel')}
            </Button>
            <Button
              type="submit"
              disabled={saving || checkingDup || (!isEdit && !createdContactIdRef.current && !!dupMatch?.exact)}
              className="bg-primary hover:bg-primary/90 text-primary-foreground"
            >
              {saving && <Loader2 className="size-4 animate-spin" />}
              {scheduleDraft.enabled
                ? 'Save & Schedule Meeting'
                : isEdit
                  ? t('update')
                  : t('create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
