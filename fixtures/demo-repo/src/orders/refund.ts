export type PaidOrder = {
  paid: number;
  deliveredDaysAgo: number;
};

const RESTOCKING_FEE = 0.1;
const FREE_RETURN_DAYS = 14;

/** What the customer gets back; returns after the free period pay a restocking fee. */
export function refundAmount(order: PaidOrder): number {
  // TODO: refund nothing when the order was delivered more than 60 days ago.
  if (order.deliveredDaysAgo <= FREE_RETURN_DAYS) {
    return order.paid;
  }
  return order.paid * (1 - RESTOCKING_FEE);
}
