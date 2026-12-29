-- Run once after tally-sync-migration.sql.
ALTER TABLE ab_company_master
  ADD COLUMN tally_sync_on_approval ENUM('invoice', 'order') NOT NULL DEFAULT 'invoice' AFTER is_tally_sync;
