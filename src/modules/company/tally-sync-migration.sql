-- Apply once to the ORM master database before deploying the backend.
ALTER TABLE ab_company_master
  ADD COLUMN is_tally_sync TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN tally_sync_host VARCHAR(255) NULL,
  ADD COLUMN tally_sync_client_id VARCHAR(150) NULL,
  ADD COLUMN tally_sync_apikey VARCHAR(512) NULL,
  ADD COLUMN tally_sync_company_id VARCHAR(100) NULL,
  ADD COLUMN tally_sync_orm_company_id INT NULL,
  ADD COLUMN tally_sync_api_path VARCHAR(150) NOT NULL DEFAULT '/api/v1';

UPDATE ab_company_master SET tally_sync_orm_company_id = company_id
WHERE tally_sync_orm_company_id IS NULL;
