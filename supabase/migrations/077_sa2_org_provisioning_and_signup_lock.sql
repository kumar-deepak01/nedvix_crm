-- ============================================================
-- 077_sa2_org_provisioning_and_signup_lock.sql
--
-- Phase SA2:
--   1. Additive organization metadata columns on public.accounts
--   2. public.account_owner_activations table (idempotency +
--      single-use expiring owner activation tokens)
--   3. Secure handle_new_user() trigger replacement (blocks
--      unrestricted public self-signup from creating accounts)
--   4. service_role-only RPCs for idempotent organization
--      provisioning & atomic invited-member signup
-- ============================================================

-- 1. Additive columns on public.accounts (existing rows preserved)
ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS business_category TEXT,
  ADD COLUMN IF NOT EXISTS contact_email TEXT,
  ADD COLUMN IF NOT EXISTS contact_phone TEXT,
  ADD COLUMN IF NOT EXISTS business_address TEXT,
  ADD COLUMN IF NOT EXISTS website TEXT,
  ADD COLUMN IF NOT EXISTS internal_notes TEXT,
  ADD COLUMN IF NOT EXISTS plan_label TEXT,
  ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

-- 2. Owner activation & idempotent provisioning table
CREATE TABLE IF NOT EXISTS public.account_owner_activations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key TEXT UNIQUE,
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  owner_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  owner_email TEXT NOT NULL,
  owner_full_name TEXT NOT NULL,
  owner_phone TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  activated_at TIMESTAMPTZ,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_owner_activations_account
  ON public.account_owner_activations (account_id);

ALTER TABLE public.account_owner_activations ENABLE ROW LEVEL SECURITY;

-- 3. Replace unrestricted handle_new_user() trigger so direct
--    public supabase.auth.signUp() calls CANNOT auto-create
--    organizations or owner profiles.
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
DROP FUNCTION IF EXISTS public.handle_new_user();

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Deliberately a no-op. Organizations and memberships are now
  -- created exclusively by server-side provisioning RPCs
  -- (provision_organization_account / complete_invited_member_signup).
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.handle_new_user() OWNER TO postgres;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- 4. Server-only RPC: atomically provision organization + owner profile + activation + audit log
CREATE OR REPLACE FUNCTION public.provision_organization_account(
  p_actor_user_id UUID,
  p_owner_user_id UUID,
  p_org_name TEXT,
  p_business_category TEXT,
  p_contact_email TEXT,
  p_contact_phone TEXT,
  p_business_address TEXT,
  p_website TEXT,
  p_internal_notes TEXT,
  p_owner_full_name TEXT,
  p_owner_email TEXT,
  p_owner_phone TEXT,
  p_plan_label TEXT,
  p_activated_at TIMESTAMPTZ,
  p_expires_at TIMESTAMPTZ,
  p_token_hash TEXT,
  p_token_expires_at TIMESTAMPTZ,
  p_idempotency_key TEXT DEFAULT NULL,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(account_id UUID, activation_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_account_id UUID;
  v_activation_id UUID;
  v_existing_activation public.account_owner_activations;
  v_existing_profile_account UUID;
  v_existing_owned_account UUID;
BEGIN
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing_activation
    FROM public.account_owner_activations
    WHERE idempotency_key = p_idempotency_key;

    IF FOUND THEN
      RETURN QUERY SELECT v_existing_activation.account_id, v_existing_activation.id;
      RETURN;
    END IF;
  END IF;

  -- Enforce single-account-per-user invariant safely.
  SELECT p.account_id INTO v_existing_profile_account
  FROM public.profiles p
  WHERE p.user_id = p_owner_user_id;

  IF v_existing_profile_account IS NOT NULL THEN
    RAISE EXCEPTION 'Target owner already belongs to an existing organization' USING ERRCODE = '23505';
  END IF;

  SELECT a.id INTO v_existing_owned_account
  FROM public.accounts a
  WHERE a.owner_user_id = p_owner_user_id;

  IF v_existing_owned_account IS NOT NULL THEN
    RAISE EXCEPTION 'Target owner already owns an existing organization' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.accounts (
    name,
    owner_user_id,
    business_category,
    contact_email,
    contact_phone,
    business_address,
    website,
    internal_notes,
    plan_label,
    activated_at,
    expires_at
  )
  VALUES (
    p_org_name,
    p_owner_user_id,
    NULLIF(TRIM(p_business_category), ''),
    NULLIF(TRIM(p_contact_email), ''),
    NULLIF(TRIM(p_contact_phone), ''),
    NULLIF(TRIM(p_business_address), ''),
    NULLIF(TRIM(p_website), ''),
    NULLIF(TRIM(p_internal_notes), ''),
    NULLIF(TRIM(p_plan_label), ''),
    COALESCE(p_activated_at, NOW()),
    p_expires_at
  )
  RETURNING id INTO v_account_id;

  INSERT INTO public.profiles (
    user_id,
    full_name,
    email,
    account_id,
    account_role
  )
  VALUES (
    p_owner_user_id,
    p_owner_full_name,
    p_owner_email,
    v_account_id,
    'owner'
  );

  INSERT INTO public.account_owner_activations (
    idempotency_key,
    account_id,
    owner_user_id,
    owner_email,
    owner_full_name,
    owner_phone,
    token_hash,
    expires_at,
    created_by
  )
  VALUES (
    p_idempotency_key,
    v_account_id,
    p_owner_user_id,
    p_owner_email,
    p_owner_full_name,
    NULLIF(TRIM(p_owner_phone), ''),
    p_token_hash,
    p_token_expires_at,
    p_actor_user_id
  )
  RETURNING id INTO v_activation_id;

  INSERT INTO public.platform_audit_logs (
    admin_user_id,
    target_account_id,
    target_user_id,
    action,
    previous_state,
    new_state,
    request_id
  )
  VALUES (
    p_actor_user_id,
    v_account_id,
    p_owner_user_id,
    'organization.created',
    NULL,
    jsonb_build_object(
      'name', p_org_name,
      'business_category', NULLIF(TRIM(p_business_category), ''),
      'owner_email', p_owner_email,
      'plan_label', NULLIF(TRIM(p_plan_label), ''),
      'expires_at', p_expires_at
    ),
    p_request_id
  );

  RETURN QUERY SELECT v_account_id, v_activation_id;
END;
$$;

ALTER FUNCTION public.provision_organization_account(
  UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TIMESTAMPTZ, TEXT, TEXT
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.provision_organization_account(
  UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TIMESTAMPTZ, TEXT, TEXT
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.provision_organization_account(
  UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TIMESTAMPTZ, TEXT, TEXT
) TO service_role;

-- 5. Server-only RPC: atomically complete invited member signup without creating a standalone org
CREATE OR REPLACE FUNCTION public.complete_invited_member_signup(
  p_token_hash TEXT,
  p_user_id UUID,
  p_full_name TEXT,
  p_email TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_invite public.account_invitations;
  v_existing_profile UUID;
BEGIN
  IF p_token_hash IS NULL OR LENGTH(TRIM(p_token_hash)) = 0 THEN
    RAISE EXCEPTION 'Invalid invitation token' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_invite
  FROM public.account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;

  IF v_invite.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been used' USING ERRCODE = '22023';
  END IF;

  IF v_invite.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  IF v_invite.role = 'owner' THEN
    RAISE EXCEPTION 'Invitations cannot grant owner role' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_existing_profile
  FROM public.profiles
  WHERE user_id = p_user_id;

  IF FOUND THEN
    RAISE EXCEPTION 'User already has a profile' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.profiles (
    user_id,
    full_name,
    email,
    account_id,
    account_role
  )
  VALUES (
    p_user_id,
    p_full_name,
    p_email,
    v_invite.account_id,
    v_invite.role
  );

  UPDATE public.account_invitations
  SET accepted_at = NOW(),
      accepted_by_user_id = p_user_id
  WHERE id = v_invite.id;

  RETURN v_invite.account_id;
END;
$$;

ALTER FUNCTION public.complete_invited_member_signup(TEXT, UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.complete_invited_member_signup(TEXT, UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_invited_member_signup(TEXT, UUID, TEXT, TEXT) TO service_role;
