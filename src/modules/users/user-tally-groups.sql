-- Run once after tally-groups.sql. Skip if assigned_user_id already exists.
ALTER TABLE ab_tally_groups
  ADD COLUMN assigned_user_id INT NULL AFTER parent_group_id,
  ADD INDEX idx_group_user (assigned_user_id),
  ADD CONSTRAINT fk_group_user FOREIGN KEY (assigned_user_id) REFERENCES ab_users(user_id);
