-- Dealer Order Management: Booking -> Manager Approval -> Dispatch
-- Keeps every existing status and adds the rejection state required by approval.
ALTER TABLE ab_orders
  MODIFY order_status ENUM(
    'draft', 'waiting', 'hold', 'pending', 'confirmed',
    'rejected', 'dispatched', 'delivered'
  ) NULL;
