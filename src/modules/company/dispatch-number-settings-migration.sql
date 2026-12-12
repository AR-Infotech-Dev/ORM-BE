-- Company-wise dispatch number settings.
ALTER TABLE ab_company_master
  ADD COLUMN dispatch_prefix VARCHAR(20) NOT NULL DEFAULT 'DSP' AFTER order_no_reset,
  ADD COLUMN dispatch_include_year ENUM('y', 'n') NOT NULL DEFAULT 'y' AFTER dispatch_prefix,
  ADD COLUMN dispatch_prefix_padding TINYINT UNSIGNED NOT NULL DEFAULT 4 AFTER dispatch_include_year,
  ADD COLUMN dispatch_last_number INT UNSIGNED NOT NULL DEFAULT 0 AFTER dispatch_prefix_padding;

ALTER TABLE ab_dispatches
  ADD UNIQUE KEY uq_ab_dispatches_company_dispatch_no (company_id, dispatch_no);
