# NEDVIXCRM Control Center — First Platform Owner Bootstrap Procedure

> **Important:** Never execute this procedure automatically or create a default administrator password. Only provision a verified, existing Supabase Auth user explicitly approved by the company owner.

## 1. Identify the Verified Authentication User

In the **Supabase Dashboard → Authentication → Users** (or via SQL Editor):

```sql
SELECT id, email, email_confirmed_at, last_sign_in_at
FROM auth.users
WHERE lower(email) = lower('owner@your-company-domain.com');
```

Verify that:
1. The `id` belongs to the intended company owner.
2. `email_confirmed_at` is **NOT NULL** (the email is verified).

## 2. Provision the First Platform Owner

Run the following transaction in the **Supabase SQL Editor** (uses `service_role`/owner privileges; ordinary authenticated users cannot write to `platform_admins`):

```sql
BEGIN;

INSERT INTO public.platform_admins (user_id, role, is_active, created_by)
VALUES (
  '<VERIFIED_AUTH_USER_UUID>'::uuid,
  'owner',
  TRUE,
  '<VERIFIED_AUTH_USER_UUID>'::uuid
)
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO public.platform_audit_logs (
  admin_user_id,
  target_user_id,
  action,
  previous_state,
  new_state,
  request_id
)
VALUES (
  '<VERIFIED_AUTH_USER_UUID>'::uuid,
  '<VERIFIED_AUTH_USER_UUID>'::uuid,
  'platform_admin.bootstrap_owner',
  NULL,
  jsonb_build_object('role', 'owner', 'is_active', TRUE),
  'manual-bootstrap'
);

COMMIT;
```

## 3. Enable Multi-Factor Authentication (MFA)

1. Sign in to the CRM with the provisioned owner account (`/login`).
2. Enroll a TOTP authenticator factor via Supabase Auth MFA (Settings / account security or Supabase Auth MFA enrollment).
3. In production environment variables, set:
   ```env
   SUPER_ADMIN_REQUIRE_MFA=true
   ```
   When enabled, `requirePlatformAdmin()` rejects any Control Center request whose session assurance level is not `aal2`.

## 4. Access the Private Control Center

1. Sign in at `/login` with the verified owner credentials (and complete MFA).
2. Navigate directly to `/super-admin` (the Control Center link is intentionally **not** shown in ordinary client CRM sidebars).

## 5. Safe Administrative Recovery

- **Final-owner protection:** The database RPC `public.manage_platform_admin` atomically blocks demoting or deactivating the last active `owner`.
- **Emergency recovery:** If the sole platform owner loses MFA or account access:
  1. Verify the owner's identity out-of-band.
  2. Reset/re-verify their Supabase Auth credentials or MFA factors in **Supabase Dashboard → Authentication → Users**.
  3. Or provision a second verified `owner` UUID via the SQL procedure in Section 2, then deactivate the compromised `user_id` from `/super-admin/admins`.
