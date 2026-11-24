// Repository seam for shipping: zones and shipments (FR-SHP-001..004).
export interface ZoneRecord {
  id: string;
  tenantId: string;
  city: string;
  areas: string[];
  chargePaisa: number;
  freeAbovePaisa?: number;
  deliveryDays: number;
  active: boolean;
}

export interface ShipmentRecord {
  id: string;
  tenantId: string;
  orderId: string;
  courier: string;
  trackingNo?: string;
  status: 'booked' | 'in_transit' | 'delivered' | 'undelivered' | 'picked_up';
  codAmountPaisa: number;
  deliveredAt?: string;
  pickupCode?: string;
  createdAt: string;
}

export interface ZoneInput {
  city: string;
  areas: string[];
  chargePaisa: number;
  freeAbovePaisa?: number;
  deliveryDays: number;
  active?: boolean;
}

export abstract class ShippingRepository {
  abstract listZones(tenantId: string, onlyActive?: boolean): Promise<ZoneRecord[]>;
  abstract upsertZone(tenantId: string, input: ZoneInput): Promise<ZoneRecord>;
  abstract updateZone(tenantId: string, zoneId: string, input: Partial<ZoneInput>): Promise<ZoneRecord | undefined>;
  abstract deleteZone(tenantId: string, zoneId: string): Promise<boolean>;
  abstract findZone(tenantId: string, zoneId: string): Promise<ZoneRecord | undefined>;
  abstract createShipment(tenantId: string, orderId: string, courier: string, trackingNo?: string): Promise<ShipmentRecord>;
  abstract markDelivered(tenantId: string, orderId: string, codAmountPaisa: number): Promise<ShipmentRecord>;
  abstract issuePickupCode(tenantId: string, orderId: string): Promise<string>;
  abstract verifyPickupCode(tenantId: string, orderId: string, code: string): Promise<ShipmentRecord>;
}
