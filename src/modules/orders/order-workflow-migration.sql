-- Dealer Order Management: Booking -> Approval -> Packing -> Invoice -> Dispatch
-- Retains existing order states and includes the packing/invoice lifecycle states.
ALTER TABLE ab_orders
  MODIFY order_status ENUM(
    'draft', 'waiting', 'hold', 'pending', 'confirmed',
    'rejected', 'packed', 'invoiced', 'dispatched', 'delivered'
  ) NULL;

INSERT INTO ab_categories (categoryName, slug, is_parent, status, company_id)
SELECT 'Invoiced', 'invoiced', 'no', 'active', NULL
WHERE NOT EXISTS (
  SELECT 1
  FROM ab_categories
  WHERE slug = 'invoiced'
);
