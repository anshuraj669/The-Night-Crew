import { applyCoupon, type Coupon } from "./cart/discount.js";
import { checkoutTotal, type Order } from "./orders/checkout.js";
import { formatDate, formatMoney } from "./format.js";

export function receipt(order: Order, currency: string, coupon: Coupon): string {
  const total = applyCoupon({ total: checkoutTotal(order), currency }, coupon);
  return `Total: ${formatMoney(total)}`;
}
