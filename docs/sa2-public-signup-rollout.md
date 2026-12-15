# NEDVIXCRM — Safe Public Signup Disablement Rollout (Phase SA2)

Follow this exact sequence in production so legitimate team invitations and existing users are never disrupted:

1. **Apply Migrations `076` and `077`:**
   - `076_super_admin_foundation.sql`
   - `077_sa2_org_provisioning_and_signup_lock.sql` (replaces `handle_new_user()` with a safe no-op so direct `supabase.auth.signUp()` calls cannot create organizations).
2. **Provision First Platform Owner:**
   - Follow [docs/super-admin-bootstrap.md](super-admin-bootstrap.md) to grant `owner` access to the verified company owner UUID.
3. **Deploy Application Code:**
   - `/signup` without `?invite=<token>` is locked to Invitation-Only.
   - `/api/invitations/[token]/signup` provisions invited members server-side via `service_role`.
   - `/login` displays the WhatsApp Demo CTA instead of public account creation.
   - `/super-admin/create-account` and `/activate-owner/[token]` handle company-controlled organization onboarding.
4. **Verify Existing Flows Before Disabling Supabase Public Signup:**
   - Test signing in as an existing CRM user and as the Platform Owner at `/super-admin`.
   - Test a team member invitation (`/join/<token>` -> `/signup?invite=<token>`).
5. **Disable Public Signup in Supabase Auth:**
   - In **Supabase Dashboard → Authentication → Providers → Email** (or **User Signups** settings), toggle **Allow new users to sign up** to **OFF**.
   - Note: `supabaseAdmin.auth.admin.createUser(...)` used by `/api/super-admin/organizations` and `/api/invitations/[token]/signup` continues to work with public signups disabled.
6. **Verify Rejection of Direct Public Signup:**
   - Confirm `/signup` shows "Invitation-Only Access".
   - Confirm direct `POST /auth/v1/signup` against Supabase Auth returns an error (`Signups not allowed`).
7. **Rollback / Recovery:**
   - Re-enable "Allow new users to sign up" in Supabase Auth if needed, and run `077_sa2_org_provisioning_and_signup_lock.rollback.sql` only if reverting SA2 entirely.
