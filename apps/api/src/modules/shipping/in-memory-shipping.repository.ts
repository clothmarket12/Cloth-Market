import { HttpException, Injectable } from '@nestjs/common';
import { randomInt, randomUUID } from 'node:crypto';
import { ShipmentRecord, ShippingRepository, ZoneInput, ZoneRecord } from './shipping.repository';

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

  async createShipment(tenantId: string, orderId: string, courier: string, trackingNo?: string): Promise<ShipmentRecord> {
    const shipment: ShipmentRecord = {
      id: randomUUID(),
      tenantId,
      orderId,
      courier,
      trackingNo,
      status: 'in_transit',
      codAmountPaisa: 0,
      createdAt: new Date().toISOString()
    };
    this.shipments.push(shipment);
    return shipment;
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
