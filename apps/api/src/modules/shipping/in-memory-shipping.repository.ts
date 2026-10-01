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
  private readonly shipments: ShipmentRecord[] = [];

  async listZones(tenantId: string): Promise<ZoneRecord[]> {
    return this.zones.filter((z) => z.tenantId === tenantId && z.active);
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
    const shipment = this.shipments.find((s) => s.tenantId === tenantId && s.orderId === orderId);
    if (!shipment) throw new HttpException('SHIPMENT_NOT_FOUND', 404);
    shipment.status = 'delivered';
    shipment.codAmountPaisa = codAmountPaisa;
    shipment.deliveredAt = new Date().toISOString();
    return shipment;
  }

  async issuePickupCode(tenantId: string, orderId: string): Promise<string> {
    const code = String(randomInt(1000, 9999));
    const existing = this.shipments.find((s) => s.tenantId === tenantId && s.orderId === orderId);
    if (existing) {
      existing.pickupCode = code;
    } else {
      this.shipments.push({
        id: randomUUID(),
        tenantId,
        orderId,
        courier: 'self',
        status: 'booked',
        codAmountPaisa: 0,
        pickupCode: code,
        createdAt: new Date().toISOString()
      });
    }
    return code;
  }
}
