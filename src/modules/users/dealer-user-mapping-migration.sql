-- Optional mapping for a user who logs in on behalf of a dealer.
-- Existing internal users remain unaffected because this column is nullable.
ALTER TABLE ab_users ADD COLUMN dealer_id INT NULL AFTER company_id;
ALTER TABLE ab_users ADD INDEX idx_ab_users_dealer_id (dealer_id);
