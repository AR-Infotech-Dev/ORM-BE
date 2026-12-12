-- Run once against the Flowups ORM database. Replace `ab_` only if DB_PREFIX differs.

CREATE TABLE IF NOT EXISTS `ab_dispatches` (
  `dispatch_id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `company_id` BIGINT UNSIGNED NOT NULL,
  `order_id` BIGINT UNSIGNED NOT NULL,
  `customer_id` BIGINT UNSIGNED NULL,
  `dispatch_no` VARCHAR(80) NOT NULL,
  `dispatch_date` DATE NOT NULL,
  `transporter_name` VARCHAR(150) NULL,
  `vehicle_no` VARCHAR(80) NULL,
  `driver_name` VARCHAR(150) NULL,
  `driver_mobile` VARCHAR(30) NULL,
  `lr_no` VARCHAR(100) NULL,
  `invoice_no` VARCHAR(100) NULL,
  `dispatch_status` VARCHAR(30) NOT NULL DEFAULT 'pending_account_approval',
  `remarks` TEXT NULL,
  `created_by` BIGINT UNSIGNED NULL,
  `created_date` DATETIME NULL,
  `modified_by` BIGINT UNSIGNED NULL,
  `modified_date` DATETIME NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'active',
  PRIMARY KEY (`dispatch_id`),
  UNIQUE KEY `uq_dispatch_company_no` (`company_id`, `dispatch_no`),
  KEY `idx_dispatch_order` (`order_id`),
  KEY `idx_dispatch_company_status` (`company_id`, `dispatch_status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Existing databases: run this once before deploying the approval workflow.
ALTER TABLE `ab_dispatches`
  MODIFY `dispatch_status` VARCHAR(30) NOT NULL DEFAULT 'pending_account_approval';

CREATE TABLE IF NOT EXISTS `ab_dispatch_items` (
  `dispatch_item_id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `company_id` BIGINT UNSIGNED NOT NULL,
  `dispatch_id` BIGINT UNSIGNED NOT NULL,
  `order_id` BIGINT UNSIGNED NOT NULL,
  `order_item_id` BIGINT UNSIGNED NOT NULL,
  `product_id` BIGINT UNSIGNED NULL,
  `ready_qty` DECIMAL(14,3) NOT NULL DEFAULT 0,
  `already_dispatched_qty` DECIMAL(14,3) NOT NULL DEFAULT 0,
  `available_qty` DECIMAL(14,3) NOT NULL DEFAULT 0,
  `dispatch_qty` DECIMAL(14,3) NOT NULL DEFAULT 0,
  `pending_after_dispatch_qty` DECIMAL(14,3) NOT NULL DEFAULT 0,
  `remarks` TEXT NULL,
  `created_by` BIGINT UNSIGNED NULL,
  `created_date` DATETIME NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'active',
  PRIMARY KEY (`dispatch_item_id`),
  KEY `idx_dispatch_item_dispatch` (`dispatch_id`),
  KEY `idx_dispatch_item_order_item` (`order_item_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `ab_dispatch_history` (
  `dispatch_history_id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `company_id` BIGINT UNSIGNED NOT NULL,
  `dispatch_id` BIGINT UNSIGNED NOT NULL,
  `order_id` BIGINT UNSIGNED NOT NULL,
  `old_status` VARCHAR(30) NULL,
  `new_status` VARCHAR(30) NOT NULL,
  `changed_by` BIGINT UNSIGNED NULL,
  `changed_at` DATETIME NOT NULL,
  `note` TEXT NULL,
  PRIMARY KEY (`dispatch_history_id`),
  KEY `idx_dispatch_history_dispatch` (`dispatch_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
