-- Rollback for 070_whatsapp_auto_read_receipts.sql

ALTER TABLE whatsapp_config
  DROP COLUMN IF EXISTS auto_read_receipts;
