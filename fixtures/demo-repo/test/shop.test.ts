import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCoupon } from "../src/cart/discount.js";
import { formatDate } from "../src/format.js";
import { receipt } from "../src/index.js";
import { checkoutTotal, type Order } from "../src/orders/checkout.js";
import { refundAmount } from "../src/orders/refund.js";
import { shippingRate } from "../src/shipping/rates.js";

function order(overrides: Partial<Order> = {}): Order {
  return { lines: [{ price: 20, quantity: 3 }], country: "IN", member: false, ...overrides };
}

test("checkout applies bulk prices, gift wrap, member discounts and delivery", () => {
  assert.equal(checkoutTotal(order()), 60);
  assert.equal(checkoutTotal(order({ lines: [] })), 0);
  assert.equal(checkoutTotal(order({ lines: [{ price: 20, quantity: 0 }] })), 4);
  assert.equal(checkoutTotal(order({ lines: [{ price: 10, quantity: 1 }] })), 14);
  assert.equal(checkoutTotal(order({ lines: [{ price: 10, quantity: 1 }], member: true })), 10);
  assert.equal(checkoutTotal(order({ lines: [{ price: 10, quantity: 10, bulkPrice: 8 }] })), 80);
  assert.equal(checkoutTotal(order({ lines: [{ price: 10, quantity: 9, bulkPrice: 8 }] })), 90);
  assert.equal(checkoutTotal(order({ lines: [{ price: 50, quantity: 1, giftWrap: true }] })), 53);
  assert.equal(checkoutTotal(order({ lines: [{ price: 40, quantity: 1, giftWrap: true }], member: true })), 41.5);
  assert.equal(checkoutTotal(order({ member: true })), 57);
  assert.equal(checkoutTotal(order({ lines: [{ price: 200, quantity: 1 }], member: true })), 180);
  assert.equal(checkoutTotal(order({ country: "US" })), 75);
  assert.equal(checkoutTotal(order({ lines: [{ price: 80, quantity: 1 }], country: "US" })), 85);
});

test("a coupon in the cart's currency applies from its minimum total", () => {
  const coupon = { percentOff: 10, currency: "USD", minimumTotal: 50 };
  assert.equal(applyCoupon({ total: 100, currency: "USD" }, coupon), 90);
  assert.equal(applyCoupon({ total: 40, currency: "USD" }, coupon), 40);
});

test("refunds in full, then less a restocking fee", () => {
  assert.equal(refundAmount({ paid: 100, deliveredDaysAgo: 3 }), 100);
  assert.equal(refundAmount({ paid: 100, deliveredDaysAgo: 20 }), 90);
});

test("shipping depends on weight", () => {
  assert.equal(shippingRate({ weightKg: 2, express: false }), 9);
  assert.throws(() => shippingRate({ weightKg: 0, express: false }), RangeError);
});

test("formats receipts and dates", () => {
  const coupon = { percentOff: 50, currency: "USD", minimumTotal: 0 };
  assert.equal(receipt(order(), "USD", coupon), "Total: $30.00");
  assert.equal(formatDate(new Date("2026-01-02T03:04:05Z")), "2026-01-02");
});
