-- Organization-level toggle for instant WhatsApp read receipts (blue ticks).
-- Default is enabled (true) so existing workspaces continue sending read
-- receipts automatically without manual intervention.

ALTER TABLE whatsapp_config
  ADD COLUMN IF NOT EXISTS auto_read_receipts BOOLEAN NOT NULL DEFAULT true;

-- Migration 063 revoked table-level SELECT on whatsapp_config from `authenticated`
-- and replaced it with column-level SELECT grants for non-secret columns.
GRANT SELECT (auto_read_receipts) ON whatsapp_config TO authenticated;
