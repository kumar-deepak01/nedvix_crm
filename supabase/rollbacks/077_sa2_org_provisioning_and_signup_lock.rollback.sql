-- ============================================================
-- 077_sa2_org_provisioning_and_signup_lock.rollback.sql
--
-- Safe rollback for Phase SA2. Does not delete existing
-- accounts or profiles.
-- ============================================================

REVOKE ALL ON FUNCTION public.complete_invited_member_signup(TEXT, UUID, TEXT, TEXT) FROM service_role;
DROP FUNCTION IF EXISTS public.complete_invited_member_signup(TEXT, UUID, TEXT, TEXT);

REVOKE ALL ON FUNCTION public.provision_organization_account(
  UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TIMESTAMPTZ, TEXT, TEXT
) FROM service_role;
DROP FUNCTION IF EXISTS public.provision_organization_account(
  UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TIMESTAMPTZ, TEXT, TEXT
);

-- Restore previous handle_new_user() behavior if rolling back SA2
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
DROP FUNCTION IF EXISTS public.handle_new_user();

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_full_name TEXT;
  v_account_id UUID;
BEGIN
  v_full_name := COALESCE(NEW.raw_user_meta_data->>'full_name', '');

  INSERT INTO public.accounts (name, owner_user_id)
  VALUES (COALESCE(NULLIF(v_full_name, ''), NEW.email, 'My account'), NEW.id)
  RETURNING id INTO v_account_id;

  INSERT INTO public.profiles (user_id, full_name, email, account_id, account_role)
  VALUES (NEW.id, v_full_name, NEW.email, v_account_id, 'owner');

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Failed to bootstrap account/profile for user %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.handle_new_user() OWNER TO postgres;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

DROP TABLE IF EXISTS public.account_owner_activations;

ALTER TABLE public.accounts
  DROP COLUMN IF EXISTS expires_at,
  DROP COLUMN IF EXISTS activated_at,
  DROP COLUMN IF EXISTS plan_label,
  DROP COLUMN IF EXISTS internal_notes,
  DROP COLUMN IF EXISTS website,
  DROP COLUMN IF EXISTS business_address,
  DROP COLUMN IF EXISTS contact_phone,
  DROP COLUMN IF EXISTS contact_email,
  DROP COLUMN IF EXISTS business_category;
