import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CustomerRepository } from './customer.repository';
import { CustomersController } from './customers.controller';
import { CustomerEntity } from './entities/customer.entity';
import { InMemoryCustomerRepository } from './in-memory-customer.repository';
import { TypeOrmCustomerRepository } from './typeorm-customer.repository';

const dbEnabled = !!process.env.DATABASE_URL;

// Owns the shop's customer list (FR-CRM-001..003).
@Module({
  imports: dbEnabled ? [TypeOrmModule.forFeature([CustomerEntity])] : [],
  controllers: [CustomersController],
  providers: dbEnabled
    ? [
        TypeOrmCustomerRepository,
        { provide: CustomerRepository, useFactory: (r: TypeOrmCustomerRepository) => r, inject: [TypeOrmCustomerRepository] }
      ]
    : [
        InMemoryCustomerRepository,
        { provide: CustomerRepository, useClass: InMemoryCustomerRepository }
      ],
  exports: [CustomerRepository]
})
export class CustomersModule {}
