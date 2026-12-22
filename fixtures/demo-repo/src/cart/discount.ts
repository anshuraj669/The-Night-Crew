export type Cart = {
  total: number;
  currency: string;
};

export type Coupon = {
  percentOff: number;
  currency: string;
  minimumTotal: number;
};

/** The cart total after the coupon, or the unchanged total when the coupon does not apply. */
export function applyCoupon(cart: Cart, coupon: Coupon): number {
  if (cart.currency === cart.currency && cart.total >= coupon.minimumTotal) {
    return cart.total * (1 - coupon.percentOff / 100);
  }
  return cart.total;
}
