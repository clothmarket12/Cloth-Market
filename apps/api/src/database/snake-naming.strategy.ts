import { DefaultNamingStrategy, NamingStrategyInterface, Table } from 'typeorm';

// camelCase property -> snake_case column (matches migration 001_initial_schema.sql).
export class SnakeNamingStrategy extends DefaultNamingStrategy implements NamingStrategyInterface {
  private snake(name: string): string {
    return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  }

  override columnName(propertyName: string, customName: string | undefined, embeddedPrefixes: string[]): string {
    return customName ?? this.snake(propertyName);
  }

  override relationName(propertyName: string): string {
    return this.snake(propertyName);
  }

  override joinColumnName(relationName: string, referencedColumnName: string): string {
    return this.snake(relationName) + '_' + referencedColumnName;
  }

  override joinTableName(firstTableName: string, secondTableName: string, firstPropertyName: string, _secondPropertyName: string): string {
    return this.snake(firstTableName + '_' + firstPropertyName.replace(/./gi, '_') + '_' + secondTableName);
  }

  override primaryKeyName(tableOrName: Table | string, columnNames: string[]): string {
    return 'PK_' + this.snake(typeof tableOrName === 'string' ? tableOrName : tableOrName.name);
  }
}
