import { HttpException, Injectable } from '@nestjs/common';
import { randomInt, randomUUID } from 'node:crypto';
import {
  CourierProviderInput,
  CourierProviderRecord,
  ShipmentBookingRef,
  ShipmentRecord,
  ShippingRepository,
  ZoneInput,
  ZoneRecord
} from './shipping.repository';

@Injectable()
export class InMemoryShippingRepository extends ShippingRepository {
  private readonly zones: ZoneRecord[] = [
    {
      id: '60000000-0000-4000-8000-000000000001',
      tenantId: '11111111-1111-4111-8111-111111111111',
      city: 'Lahore',
      areas: ['Gulberg', 'DHA', 'Johar Town'],
      chargePaisa: 20000,
      freeAbovePaisa: 500000,
      deliveryDays: 2,
      active: true
    }
  ];
  private readonly shipments: (ShipmentRecord & { pickupAttempts?: number })[] = [];
  private readonly courierProviders: CourierProviderRecord[] = [];

  async listZones(tenantId: string, onlyActive = true): Promise<ZoneRecord[]> {
    return this.zones.filter((z) => z.tenantId === tenantId && (!onlyActive || z.active));
  }

  async upsertZone(tenantId: string, input: ZoneInput): Promise<ZoneRecord> {
    const existing = this.zones.find((z) => z.tenantId === tenantId && z.city === input.city);
    if (existing) {
      Object.assign(existing, { ...input, active: input.active ?? true });
      return existing;
    }
    const zone: ZoneRecord = {
      id: randomUUID(),
      tenantId,
      city: input.city,
      areas: input.areas,
      chargePaisa: input.chargePaisa,
      freeAbovePaisa: input.freeAbovePaisa,
      deliveryDays: input.deliveryDays,
      active: input.active ?? true
    };
    this.zones.push(zone);
    return zone;
  }

  async findZone(tenantId: string, zoneId: string): Promise<ZoneRecord | undefined> {
    return this.zones.find((z) => z.tenantId === tenantId && z.id === zoneId);
  }

  async updateZone(tenantId: string, zoneId: string, input: Partial<ZoneInput>): Promise<ZoneRecord | undefined> {
    const zone = this.zones.find((z) => z.tenantId === tenantId && z.id === zoneId);
    if (!zone) return undefined;
    if (input.city !== undefined) zone.city = input.city;
    if (input.areas !== undefined) zone.areas = input.areas;
    if (input.chargePaisa !== undefined) zone.chargePaisa = input.chargePaisa;
    if (input.freeAbovePaisa !== undefined) zone.freeAbovePaisa = input.freeAbovePaisa;
    if (input.deliveryDays !== undefined) zone.deliveryDays = input.deliveryDays;
    if (input.active !== undefined) zone.active = input.active;
    return zone;
  }

  async deleteZone(tenantId: string, zoneId: string): Promise<boolean> {
    const idx = this.zones.findIndex((z) => z.tenantId === tenantId && z.id === zoneId);
    if (idx === -1) return false;
    this.zones.splice(idx, 1);
    return true;
  }

  async createShipment(
    tenantId: string,
    orderId: string,
    courier: string,
    trackingNo?: string,
    booking?: ShipmentBookingRef
  ): Promise<ShipmentRecord> {
    const shipment: ShipmentRecord = {
      id: randomUUID(),
      tenantId,
      orderId,
      courier,
      trackingNo,
      labelUrl: booking?.labelUrl,
      gatewayBookingId: booking?.gatewayBookingId,
      bookingStatus: booking?.bookingStatus,
      bookingWarning: booking?.bookingWarning,
      status: 'in_transit',
      codAmountPaisa: 0,
      createdAt: new Date().toISOString()
    };
    this.shipments.push(shipment);
    return shipment;
  }

  // shp-03 (2.16): courier provider catalog (no-DB fallback parity).
  async listCourierProviders(tenantId: string): Promise<CourierProviderRecord[]> {
    // Review fix: sort by code ASC to match the TypeORM repository.
    return this.courierProviders
      .filter((p) => p.tenantId === tenantId)
      .sort((a, b) => a.code.localeCompare(b.code));
  }

  async findCourierProvider(tenantId: string, code: string): Promise<CourierProviderRecord | undefined> {
    const needle = code.trim().toLowerCase();
    return this.courierProviders.find((p) => p.tenantId === tenantId && p.code.toLowerCase() === needle);
  }

  async upsertCourierProvider(tenantId: string, input: CourierProviderInput): Promise<CourierProviderRecord> {
    const code = input.code.trim().toLowerCase();
    const existing = this.courierProviders.find((p) => p.tenantId === tenantId && p.code === code);
    const now = new Date().toISOString();
    if (existing) {
      // Review fix: keep the existing enabled flag when the POST omits it
      // (only NEW rows default to true).
      Object.assign(existing, { name: input.name, enabled: input.enabled ?? existing.enabled, baseUrl: input.baseUrl, trackingUrl: input.trackingUrl, updatedAt: now });
      return existing;
    }
    const provider: CourierProviderRecord = {
      id: randomUUID(),
      tenantId,
      code,
      name: input.name,
      enabled: input.enabled ?? true,
      baseUrl: input.baseUrl,
      trackingUrl: input.trackingUrl,
      createdAt: now,
      updatedAt: now
    };
    this.courierProviders.push(provider);
    return provider;
  }

  async updateCourierProvider(
    tenantId: string,
    id: string,
    input: Partial<CourierProviderInput>
  ): Promise<CourierProviderRecord | undefined> {
    const provider = this.courierProviders.find((p) => p.tenantId === tenantId && p.id === id);
    if (!provider) return undefined;
    if (input.code !== undefined) {
      const nextCode = input.code.trim().toLowerCase();
      // Review fix: mirror the DB UNIQUE(tenant_id, code) — a rename onto an
      // existing provider's code must not create duplicates.
      const clash = this.courierProviders.some((p) => p.tenantId === tenantId && p.id !== id && p.code.toLowerCase() === nextCode);
      if (clash) throw new Error('DUPLICATE_RESOURCE');
      provider.code = nextCode;
    }
    if (input.name !== undefined) provider.name = input.name;
    if (input.enabled !== undefined) provider.enabled = input.enabled;
    if (input.baseUrl !== undefined) provider.baseUrl = input.baseUrl;
    if (input.trackingUrl !== undefined) provider.trackingUrl = input.trackingUrl;
    provider.updatedAt = new Date().toISOString();
    return provider;
  }

  async findShipment(tenantId: string, orderId: string): Promise<ShipmentRecord | undefined> {
    const matches = this.shipments.filter((s) => s.tenantId === tenantId && s.orderId === orderId);
    return matches.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  }

  async markDelivered(tenantId: string, orderId: string, codAmountPaisa: number): Promise<ShipmentRecord> {
    let shipment = this.shipments.find((s) => s.tenantId === tenantId && s.orderId === orderId);
    if (!shipment) {
      shipment = await this.createShipment(tenantId, orderId, 'self');
    }
    shipment.status = 'delivered';
    shipment.codAmountPaisa = codAmountPaisa;
    shipment.deliveredAt = new Date().toISOString();
    return shipment;
  }

  async issuePickupCode(tenantId: string, orderId: string): Promise<string> {
    const code = String(randomInt(1000, 10000));
    const existing = this.shipments.find((s) => s.tenantId === tenantId && s.orderId === orderId);
    if (existing) {
      existing.pickupCode = code;
      existing.pickupAttempts = 0;
    } else {
      this.shipments.push({
        id: randomUUID(),
        tenantId,
        orderId,
        courier: 'self',
        status: 'booked',
        codAmountPaisa: 0,
        pickupCode: code,
        pickupAttempts: 0,
        createdAt: new Date().toISOString()
      });
    }
    return code;
  }

  async verifyPickupCode(tenantId: string, orderId: string, code: string): Promise<ShipmentRecord> {
    const existing = this.shipments.find((s) => s.tenantId === tenantId && s.orderId === orderId);
    if (!existing || !existing.pickupCode) {
      throw new Error('INVALID_PICKUP_CODE');
    }
    if ((existing.pickupAttempts ?? 0) >= 5) {
      existing.pickupCode = undefined;
      throw new Error('PICKUP_CODE_LOCKED');
    }
    if (existing.pickupCode !== code.trim()) {
      existing.pickupAttempts = (existing.pickupAttempts ?? 0) + 1;
      if (existing.pickupAttempts >= 5) {
        existing.pickupCode = undefined;
        throw new Error('PICKUP_CODE_LOCKED');
      }
      throw new Error('INVALID_PICKUP_CODE');
    }
    existing.status = 'picked_up';
    existing.pickupCode = undefined;
    existing.pickupAttempts = 0;
    existing.deliveredAt = new Date().toISOString();
    return existing;
  }
}
