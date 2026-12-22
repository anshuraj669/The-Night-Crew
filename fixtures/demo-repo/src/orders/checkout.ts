export type OrderLine = {
  price: number;
  quantity: number;
  bulkPrice?: number;
  giftWrap?: boolean;
};

export type Order = {
  lines: OrderLine[];
  country: string;
  member: boolean;
};

const BULK_QUANTITY = 10;
const GIFT_WRAP = 3;

export function checkoutTotal(order: Order): number {
  let total = 0;
  for (const line of order.lines) {
    if (line.quantity > 0) {
      if (line.bulkPrice !== undefined && line.quantity >= BULK_QUANTITY) {
        total += line.bulkPrice * line.quantity;
      } else {
        total += line.price * line.quantity;
      }
      if (line.giftWrap) {
        if (order.member) {
          total += GIFT_WRAP / 2;
        } else {
          total += GIFT_WRAP;
        }
      }
    }
  }
  if (order.member) {
    if (total > 100) {
      total *= 0.9;
    } else if (total > 50) {
      total *= 0.95;
    }
  }
  if (order.country !== "IN") {
    if (total < 75) {
      total += 15;
    } else {
      total += 5;
    }
  } else if (total < 40 && !order.member) {
    total += 4;
  }
  return order.lines.length === 0 ? 0 : Math.round(total * 100) / 100;
}
