import { Injectable } from '@nestjs/common';
import { randomInt, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { withTx } from '../../database/tx-context';
import { ShipmentEntity } from './entities/shipment.entity';
import { ShippingZoneEntity } from './entities/shipping-zone.entity';
import { ShipmentRecord, ShippingRepository, ZoneInput, ZoneRecord } from './shipping.repository';

@Injectable()
export class TypeOrmShippingRepository extends ShippingRepository {
  constructor(private readonly dataSource: DataSource) {
    super();
  }

  private async scope(em: import('typeorm').EntityManager, tenantId: string): Promise<void> {
    await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
  }

  private zoneToRecord(z: ShippingZoneEntity): ZoneRecord {
    return {
      id: z.id,
      tenantId: z.tenantId,
      city: z.city,
      areas: z.areas ?? [],
      chargePaisa: z.chargePaisa,
      freeAbovePaisa: z.freeAbovePaisa ?? undefined,
      deliveryDays: z.deliveryDays,
      active: z.active
    };
  }

  private shipmentToRecord(s: ShipmentEntity): ShipmentRecord {
    return {
      id: s.id,
      tenantId: s.tenantId,
      orderId: s.orderId,
      courier: s.courier,
      trackingNo: s.trackingNo ?? undefined,
      status: s.status as ShipmentRecord['status'],
      codAmountPaisa: s.codAmountPaisa,
      deliveredAt: s.deliveredAt ? s.deliveredAt.toISOString() : undefined,
      pickupCode: s.pickupCode ?? undefined,
      createdAt: s.createdAt.toISOString()
    };
  }

  async listZones(tenantId: string): Promise<ZoneRecord[]> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rows = await em.getRepository(ShippingZoneEntity).find({
        where: { tenantId, active: true },
        order: { city: 'ASC' }
      });
      return rows.map((z) => this.zoneToRecord(z));
    });
  }

  async upsertZone(tenantId: string, input: ZoneInput): Promise<ZoneRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const repo = em.getRepository(ShippingZoneEntity);
      let zone = await repo.findOne({ where: { tenantId, city: input.city } });
      if (zone) {
        await repo.update(
          { id: zone.id },
          {
            areas: input.areas,
            chargePaisa: input.chargePaisa,
            freeAbovePaisa: input.freeAbovePaisa ?? null,
            deliveryDays: input.deliveryDays,
            active: input.active ?? true,
            updatedAt: new Date()
          }
        );
      } else {
        zone = await repo.save(
          repo.create({
            id: randomUUID(),
            tenantId,
            city: input.city,
            areas: input.areas,
            chargePaisa: input.chargePaisa,
            freeAbovePaisa: input.freeAbovePaisa ?? null,
            deliveryDays: input.deliveryDays,
            active: input.active ?? true,
            createdAt: new Date(),
            updatedAt: new Date()
          })
        );
      }
      const saved = await repo.findOne({ where: { id: zone.id } });
      return this.zoneToRecord(saved!);
    });
  }

  async findZone(tenantId: string, zoneId: string): Promise<ZoneRecord | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const z = await em.getRepository(ShippingZoneEntity).findOne({ where: { id: zoneId, tenantId } });
      return z ? this.zoneToRecord(z) : undefined;
    });
  }

  async createShipment(tenantId: string, orderId: string, courier: string, trackingNo?: string): Promise<ShipmentRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const entity = await em.getRepository(ShipmentEntity).save(
        em.create(ShipmentEntity, {
          id: randomUUID(),
          tenantId,
          orderId,
          courier,
          trackingNo: trackingNo ?? null,
          labelUrl: null,
          status: 'in_transit',
          codAmountPaisa: 0,
          pickupCode: null,
          deliveredAt: null,
          createdAt: new Date(),
          updatedAt: new Date()
        })
      );
      return this.shipmentToRecord(entity);
    });
  }

  async markDelivered(tenantId: string, orderId: string, codAmountPaisa: number): Promise<ShipmentRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const repo = em.getRepository(ShipmentEntity);
      const shipment = await repo.findOne({
        where: { tenantId, orderId },
        order: { createdAt: 'DESC' }
      });
      if (!shipment) throw new Error('SHIPMENT_NOT_FOUND');
      await repo.update(
        { id: shipment.id },
        { status: 'delivered', codAmountPaisa, deliveredAt: new Date(), updatedAt: new Date() }
      );
      const saved = await repo.findOne({ where: { id: shipment.id } });
      return this.shipmentToRecord(saved!);
    });
  }

  async issuePickupCode(tenantId: string, orderId: string): Promise<string> {
    const code = String(randomInt(1000, 9999));
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const repo = em.getRepository(ShipmentEntity);
      const existing = await repo.findOne({ where: { tenantId, orderId }, order: { createdAt: 'DESC' } });
      if (existing) {
        await repo.update({ id: existing.id }, { pickupCode: code, status: 'booked', updatedAt: new Date() });
      } else {
        await repo.save(
          repo.create({
            id: randomUUID(),
            tenantId,
            orderId,
            courier: 'self',
            trackingNo: null,
            labelUrl: null,
            status: 'booked',
            codAmountPaisa: 0,
            pickupCode: code,
            deliveredAt: null,
            createdAt: new Date(),
            updatedAt: new Date()
          })
        );
      }
    });
    return code;
  }
}
