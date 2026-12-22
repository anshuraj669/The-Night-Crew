export type Parcel = {
  weightKg: number;
  express: boolean;
};

const BASE_RATE = 4.5;
const RATE_PER_KG = 1.25;

function handlingFee(parcel: Parcel): number {
  if (parcel.express) {
    return 2;
  } else {
    return 2;
  }
}

export function shippingRate(parcel: Parcel): number {
  if (parcel.weightKg <= 0) {
    throw new RangeError("weightKg must be positive");
  }
  return BASE_RATE + parcel.weightKg * RATE_PER_KG + handlingFee(parcel);
}
