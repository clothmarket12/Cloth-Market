import { Injectable } from '@nestjs/common';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { withRead, withTx } from '../../database/tx-context';
import { CourierProviderEntity } from './entities/courier-provider.entity';
import { ShipmentEntity } from './entities/shipment.entity';
import { ShippingZoneEntity } from './entities/shipping-zone.entity';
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
      labelUrl: s.labelUrl ?? undefined,
      gatewayBookingId: s.gatewayBookingId ?? undefined,
      bookingStatus: s.bookingStatus ?? undefined,
      bookingWarning: s.bookingWarning ?? undefined,
      status: s.status as ShipmentRecord['status'],
      codAmountPaisa: s.codAmountPaisa,
      deliveredAt: s.deliveredAt ? s.deliveredAt.toISOString() : undefined,
      pickupCode: s.pickupCode ?? undefined,
      createdAt: s.createdAt.toISOString()
    };
  }

  async listZones(tenantId: string, onlyActive = true): Promise<ZoneRecord[]> {
    // PERF-004: public storefront GET path — withRead, no tx slot.
    return withRead(this.dataSource, tenantId, async (em) => {
      const rows = await em.getRepository(ShippingZoneEntity).find({
        where: onlyActive ? { tenantId, active: true } : { tenantId },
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
    // PERF-004: read-only lookup uses withRead (autocommit, no tx slot).
    return withRead(this.dataSource, tenantId, async (em) => {
      const z = await em.getRepository(ShippingZoneEntity).findOne({ where: { id: zoneId, tenantId } });
      return z ? this.zoneToRecord(z) : undefined;
    });
  }

  async updateZone(tenantId: string, zoneId: string, input: Partial<ZoneInput>): Promise<ZoneRecord | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const repo = em.getRepository(ShippingZoneEntity);
      const zone = await repo.findOne({ where: { id: zoneId, tenantId } });
      if (!zone) return undefined;
      await repo.update(
        { id: zone.id, tenantId },
        {
          city: input.city ?? zone.city,
          areas: input.areas ?? zone.areas,
          chargePaisa: input.chargePaisa ?? zone.chargePaisa,
          freeAbovePaisa: input.freeAbovePaisa !== undefined ? input.freeAbovePaisa : zone.freeAbovePaisa,
          deliveryDays: input.deliveryDays ?? zone.deliveryDays,
          active: input.active !== undefined ? input.active : zone.active,
          updatedAt: new Date()
        }
      );
      const saved = await repo.findOne({ where: { id: zone.id, tenantId } });
      return saved ? this.zoneToRecord(saved) : undefined;
    });
  }

  async deleteZone(tenantId: string, zoneId: string): Promise<boolean> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const repo = em.getRepository(ShippingZoneEntity);
      const res = await repo.delete({ id: zoneId, tenantId });
      return Boolean(res.affected && res.affected > 0);
    });
  }

  async createShipment(
    tenantId: string,
    orderId: string,
    courier: string,
    trackingNo?: string,
    booking?: ShipmentBookingRef
  ): Promise<ShipmentRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const entity = await em.getRepository(ShipmentEntity).save(
        em.create(ShipmentEntity, {
          id: randomUUID(),
          tenantId,
          orderId,
          courier,
          trackingNo: trackingNo ?? null,
          labelUrl: booking?.labelUrl ?? null,
          gatewayBookingId: booking?.gatewayBookingId ?? null,
          bookingStatus: booking?.bookingStatus ?? null,
          bookingWarning: booking?.bookingWarning ?? null,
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

  // shp-03 (2.16): courier provider catalog CRUD (codes normalized to
  // lowercase; RLS-scoped like the zones CRUD).
  private providerToRecord(p: CourierProviderEntity): CourierProviderRecord {
    return {
      id: p.id,
      tenantId: p.tenantId,
      code: p.code,
      name: p.name,
      enabled: p.enabled,
      baseUrl: p.baseUrl ?? undefined,
      trackingUrl: p.trackingUrl ?? undefined,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString()
    };
  }

  async listCourierProviders(tenantId: string): Promise<CourierProviderRecord[]> {
    // PERF-004: read-only list uses withRead (autocommit, no tx slot).
    return withRead(this.dataSource, tenantId, async (em) => {
      const rows = await em.getRepository(CourierProviderEntity).find({
        where: { tenantId },
        order: { code: 'ASC' }
      });
      return rows.map((p) => this.providerToRecord(p));
    });
  }

  async findCourierProvider(tenantId: string, code: string): Promise<CourierProviderRecord | undefined> {
    // PERF-004: read-only lookup uses withRead (autocommit, no tx slot).
    return withRead(this.dataSource, tenantId, async (em) => {
      const p = await em
        .getRepository(CourierProviderEntity)
        .createQueryBuilder('p')
        .where('p.tenant_id = :tenantId AND LOWER(p.code) = LOWER(:code)', { tenantId, code })
        .getOne();
      return p ? this.providerToRecord(p) : undefined;
    });
  }

  async upsertCourierProvider(tenantId: string, input: CourierProviderInput): Promise<CourierProviderRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const repo = em.getRepository(CourierProviderEntity);
      const code = input.code.trim().toLowerCase();
      let provider = await repo.findOne({ where: { tenantId, code } });
      if (provider) {
        await repo.update(
          { id: provider.id },
          {
            name: input.name,
            // Review fix: a POST that omits `enabled` must NOT silently
            // re-enable a provider the shop deliberately disabled — only a
            // NEW row defaults to true.
            enabled: input.enabled ?? provider.enabled,
            baseUrl: input.baseUrl ?? null,
            trackingUrl: input.trackingUrl ?? null,
            updatedAt: new Date()
          }
        );
      } else {
        provider = await repo.save(
          repo.create({
            id: randomUUID(),
            tenantId,
            code,
            name: input.name,
            enabled: input.enabled ?? true,
            baseUrl: input.baseUrl ?? null,
            trackingUrl: input.trackingUrl ?? null,
            createdAt: new Date(),
            updatedAt: new Date()
          })
        );
      }
      const saved = await repo.findOne({ where: { id: provider.id } });
      return this.providerToRecord(saved!);
    });
  }

  async updateCourierProvider(
    tenantId: string,
    id: string,
    input: Partial<CourierProviderInput>
  ): Promise<CourierProviderRecord | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const repo = em.getRepository(CourierProviderEntity);
      const provider = await repo.findOne({ where: { id, tenantId } });
      if (!provider) return undefined;
      await repo.update(
        { id: provider.id, tenantId },
        {
          code: input.code !== undefined ? input.code.trim().toLowerCase() : provider.code,
          name: input.name ?? provider.name,
          enabled: input.enabled !== undefined ? input.enabled : provider.enabled,
          baseUrl: input.baseUrl !== undefined ? input.baseUrl : provider.baseUrl,
          trackingUrl: input.trackingUrl !== undefined ? input.trackingUrl : provider.trackingUrl,
          updatedAt: new Date()
        }
      );
      const saved = await repo.findOne({ where: { id: provider.id, tenantId } });
      return saved ? this.providerToRecord(saved) : undefined;
    });
  }

  async findShipment(tenantId: string, orderId: string): Promise<ShipmentRecord | undefined> {
    // PERF-004: read-only lookup uses withRead (autocommit, no tx slot).
    return withRead(this.dataSource, tenantId, async (em) => {
      const s = await em.getRepository(ShipmentEntity).findOne({
        where: { tenantId, orderId },
        order: { createdAt: 'DESC' }
      });
      return s ? this.shipmentToRecord(s) : undefined;
    });
  }

  async markDelivered(tenantId: string, orderId: string, codAmountPaisa: number): Promise<ShipmentRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const repo = em.getRepository(ShipmentEntity);
      let shipment = await repo.findOne({
        where: { tenantId, orderId },
        order: { createdAt: 'DESC' }
      });
      // F-12: If the order was moved to 'shipped' via /orders/:id/status without a
      // separate /fulfill call, auto-create the shipment record so cod-delivered succeeds.
      if (!shipment) {
        shipment = await repo.save(
          repo.create({
            id: randomUUID(),
            tenantId,
            orderId,
            courier: 'self',
            trackingNo: null,
            labelUrl: null,
            status: 'delivered',
            codAmountPaisa,
            pickupCode: null,
            deliveredAt: new Date(),
            createdAt: new Date(),
            updatedAt: new Date()
          })
        );
        return this.shipmentToRecord(shipment);
      }
      await repo.update(
        { id: shipment.id },
        { status: 'delivered', codAmountPaisa, deliveredAt: new Date(), updatedAt: new Date() }
      );
      const saved = await repo.findOne({ where: { id: shipment.id } });
      return this.shipmentToRecord(saved!);
    });
  }

  // shp-01: the code is stored as a salted hash with a 48h expiry window;
  // the plaintext is returned exactly once to the issuing cashier.
  private static readonly PICKUP_CODE_TTL_HOURS = 48;
  private static readonly PICKUP_SALT = 'cm_pickup:';

  static hashPickupCode(code: string): string {
    return createHash('sha256')
      .update(TypeOrmShippingRepository.PICKUP_SALT + code.trim())
      .digest('hex');
  }

  async issuePickupCode(tenantId: string, orderId: string): Promise<string> {
    const code = String(randomInt(1000, 10000));
    const codeHash = TypeOrmShippingRepository.hashPickupCode(code);
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const repo = em.getRepository(ShipmentEntity);
      const existing = await repo.findOne({ where: { tenantId, orderId }, order: { createdAt: 'DESC' } });
      if (existing) {
        await em.query(
          `UPDATE shipments
              SET pickup_code = $1,
                  pickup_attempts = 0,
                  pickup_code_expires_at = now() + make_interval(hours => $4),
                  status = 'booked',
                  updated_at = now()
            WHERE id = $2 AND tenant_id = $3`,
          [codeHash, existing.id, tenantId, TypeOrmShippingRepository.PICKUP_CODE_TTL_HOURS]
        );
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
            pickupCode: codeHash,
            pickupCodeExpiresAt: new Date(
              Date.now() + TypeOrmShippingRepository.PICKUP_CODE_TTL_HOURS * 3600 * 1000
            ),
            deliveredAt: null,
            createdAt: new Date(),
            updatedAt: new Date()
          })
        );
      }
    });
    return code;
  }

  async verifyPickupCode(tenantId: string, orderId: string, code: string): Promise<ShipmentRecord> {
    // DB-002: the failed-attempt counter must survive the throw. The decision
    // is made inside a transaction (row lock), but the penalty UPDATE runs
    // AFTER the transaction commits, as an atomic increment on its own
    // connection — so a wrong guess can never be rolled back and the 4-digit
    // code accumulates lockout pressure (same pattern as the OTP counter).
    type Decision =
      | { kind: 'match'; record: ShipmentRecord }
      | { kind: 'invalid' }
      | { kind: 'locked'; shipmentId: string }
      | { kind: 'expired'; shipmentId: string }
      | { kind: 'mismatch'; shipmentId: string };

    const decision: Decision = await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rows: {
        id: string;
        pickup_code: string | null;
        pickup_attempts: number;
        pickup_code_expires_at: Date | string | null;
      }[] = await em.query(
        'SELECT id::text AS id, pickup_code, COALESCE(pickup_attempts, 0) AS pickup_attempts, pickup_code_expires_at FROM shipments WHERE tenant_id = $1 AND order_id = $2 ORDER BY created_at DESC LIMIT 1 FOR UPDATE',
        [tenantId, orderId]
      );
      const row = rows[0];
      if (!row || !row.pickup_code) {
        return { kind: 'invalid' };
      }
      // shp-01: codes expire after 48h (or were voided by migration 039 for
      // legacy plaintext rows).
      if (row.pickup_code_expires_at && new Date(row.pickup_code_expires_at).getTime() <= Date.now()) {
        return { kind: 'expired', shipmentId: row.id };
      }
      if (Number(row.pickup_attempts) >= 5) {
        return { kind: 'locked', shipmentId: row.id };
      }
      if (row.pickup_code !== TypeOrmShippingRepository.hashPickupCode(code)) {
        return { kind: 'mismatch', shipmentId: row.id };
      }
      const repo = em.getRepository(ShipmentEntity);
      await em.query(
        "UPDATE shipments SET status = 'picked_up', pickup_code = NULL, pickup_code_expires_at = NULL, pickup_attempts = 0, delivered_at = now(), updated_at = now() WHERE id = $1 AND tenant_id = $2",
        [row.id, tenantId]
      );
      const saved = await repo.findOne({ where: { id: row.id } });
      return { kind: 'match', record: this.shipmentToRecord(saved!) };
    });

    if (decision.kind === 'match') return decision.record;

    if (decision.kind === 'mismatch') {
      // Phase 2 must run inside its own TENANT-SCOPED transaction: the RLS
      // policies (031) only allow the row when app.tenant_id is set, and a
      // bare dataSource.query outside a transaction has no tenant context.
      // The counter update commits here; the throw below happens after.
      await withTx(this.dataSource, async (em) => {
        await this.scope(em, tenantId);
        await em.query(
          `UPDATE shipments
              SET pickup_attempts = pickup_attempts + 1,
                  pickup_code = CASE WHEN pickup_attempts + 1 >= 5 THEN NULL ELSE pickup_code END,
                  updated_at = now()
            WHERE id = $1 AND tenant_id = $2`,
          [decision.shipmentId, tenantId]
        );
      });
      const after: { n: number }[] = await withTx(this.dataSource, async (em) => {
        await this.scope(em, tenantId);
        const rows: { n: number }[] = await em.query(
          'SELECT COALESCE(pickup_attempts, 0) AS n FROM shipments WHERE id = $1 AND tenant_id = $2',
          [decision.shipmentId, tenantId]
        );
        return rows;
      });
      throw new Error(Number(after[0]?.n ?? 1) >= 5 ? 'PICKUP_CODE_LOCKED' : 'INVALID_PICKUP_CODE');
    }

    if (decision.kind === 'expired') {
      // shp-01: clear the expired code (tenant-scoped) and tell the caller to
      // reissue via POST /orders/:id/pickup-code.
      await withTx(this.dataSource, async (em) => {
        await this.scope(em, tenantId);
        await em.query(
          'UPDATE shipments SET pickup_code = NULL, pickup_code_expires_at = NULL, updated_at = now() WHERE id = $1 AND tenant_id = $2',
          [decision.shipmentId, tenantId]
        );
      });
      throw new Error('PICKUP_CODE_EXPIRED');
    }

    if (decision.kind === 'locked') {
      // Previously this null-out was rolled back with the throwing transaction;
      // it must also run tenant-scoped so RLS permits it.
      await withTx(this.dataSource, async (em) => {
        await this.scope(em, tenantId);
        await em.query(
          'UPDATE shipments SET pickup_code = NULL, updated_at = now() WHERE id = $1 AND tenant_id = $2',
          [decision.shipmentId, tenantId]
        );
      });
      throw new Error('PICKUP_CODE_LOCKED');
    }

    throw new Error('INVALID_PICKUP_CODE');
  }
}
