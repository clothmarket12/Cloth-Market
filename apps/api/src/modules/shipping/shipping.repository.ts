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
  // shp-03 (2.16): booking references from the courier gateway.
  labelUrl?: string;
  gatewayBookingId?: string;
  bookingStatus?: string;
  bookingWarning?: string;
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

// shp-03 (2.16): per-tenant courier provider catalog.
export interface CourierProviderRecord {
  id: string;
  tenantId: string;
  code: string;
  name: string;
  enabled: boolean;
  baseUrl?: string;
  trackingUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CourierProviderInput {
  code: string;
  name: string;
  enabled?: boolean;
  baseUrl?: string;
  trackingUrl?: string;
}

export interface ShipmentBookingRef {
  gatewayBookingId?: string;
  labelUrl?: string;
  bookingStatus?: string;
  bookingWarning?: string;
}

export abstract class ShippingRepository {
  abstract listZones(tenantId: string, onlyActive?: boolean): Promise<ZoneRecord[]>;
  abstract upsertZone(tenantId: string, input: ZoneInput): Promise<ZoneRecord>;
  abstract updateZone(tenantId: string, zoneId: string, input: Partial<ZoneInput>): Promise<ZoneRecord | undefined>;
  abstract deleteZone(tenantId: string, zoneId: string): Promise<boolean>;
  abstract findZone(tenantId: string, zoneId: string): Promise<ZoneRecord | undefined>;
  // shp-03 (2.16): courier provider catalog (per-tenant enablement).
  abstract listCourierProviders(tenantId: string): Promise<CourierProviderRecord[]>;
  abstract findCourierProvider(tenantId: string, code: string): Promise<CourierProviderRecord | undefined>;
  abstract upsertCourierProvider(tenantId: string, input: CourierProviderInput): Promise<CourierProviderRecord>;
  abstract updateCourierProvider(
    tenantId: string,
    id: string,
    input: Partial<CourierProviderInput>
  ): Promise<CourierProviderRecord | undefined>;
  abstract createShipment(
    tenantId: string,
    orderId: string,
    courier: string,
    trackingNo?: string,
    booking?: ShipmentBookingRef
  ): Promise<ShipmentRecord>;
  abstract findShipment(tenantId: string, orderId: string): Promise<ShipmentRecord | undefined>;
  abstract markDelivered(tenantId: string, orderId: string, codAmountPaisa: number): Promise<ShipmentRecord>;
  abstract issuePickupCode(tenantId: string, orderId: string): Promise<string>;
  abstract verifyPickupCode(tenantId: string, orderId: string, code: string): Promise<ShipmentRecord>;
}
