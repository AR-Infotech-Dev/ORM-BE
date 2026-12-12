CREATE TABLE IF NOT EXISTS `ab_order_approval_logs` (
  `approval_log_id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `company_id` BIGINT UNSIGNED NOT NULL,
  `order_id` BIGINT UNSIGNED NOT NULL,
  `approval_stage` VARCHAR(50) NOT NULL,
  `action` VARCHAR(30) NOT NULL,
  `old_status` VARCHAR(30) NOT NULL,
  `new_status` VARCHAR(30) NOT NULL,
  `action_by` BIGINT UNSIGNED NOT NULL,
  `remarks` TEXT NULL,
  `action_date` DATETIME NOT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'active',
  PRIMARY KEY (`approval_log_id`),
  KEY `idx_approval_log_order` (`order_id`),
  KEY `idx_approval_log_company_stage` (`company_id`, `approval_stage`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
