import {
  coreServices,
  createServiceFactory,
  createServiceRef,
  DatabaseService,
  LoggerService,
  resolvePackagePath,
} from '@backstage/backend-plugin-api';
import {
  McaBaseType,
  McaBaseTypeListResult,
  McaComponent,
  McaComponentListResult,
  McaComponentType,
  McaVersions,
} from '@internal/plugin-mca-common';

import { Knex } from 'knex';
import { DbBaseTypeRow, DbMcaRow, DbMcaStagingRow } from './tables';
import {
  McaBaseTypeOrderByOptions,
  McaComponentOrderByOptions,
} from '../services/types';
import { MCA_COMPONENT_SYNC_BATCH_SIZE, McaComponentStore } from './types';
import { InputError } from '@backstage/errors';
import { randomUUID } from 'crypto';

const migrationsDir = resolvePackagePath(
  '@internal/plugin-mca-backend', // Package name
  'migrations', // Migrations directory
);

const COMPONENT_COLUMNS: (keyof DbMcaRow)[] = [
  'component',
  'type',
  'prd_version',
  'p1_version',
  'p2_version',
  'p3_version',
  'p4_version',
  'application_code',
  'package_name',
];

function toDbMcaRow(component: McaComponent): DbMcaRow {
  return {
    component: component.component,
    type: component.component.startsWith('Operation') ? 'o' : 'e',
    prd_version: component.prdVersion,
    p1_version: component.p1Version,
    p2_version: component.p2Version,
    p3_version: component.p3Version,
    p4_version: component.p4Version,
    application_code: component.applicationCode,
    package_name: component.packageName,
  };
}

function mapMcaComponentOrderByField(field: string): string {
  switch (field) {
    case 'component':
      return 'component';
    case 'prdVersion':
      return 'prd_version';
    case 'p1Version':
      return 'p1_version';
    case 'p2Version':
      return 'p2_version';
    case 'p3Version':
      return 'p3_version';
    case 'p4Version':
      return 'p4_version';
    case 'applicationCode':
      return 'application_code';
    case 'packageName':
      return 'package_name';
    default:
      throw new InputError(`Invalid order by field: ${field}`);
  }
}

function mapMcaBaseTypeOrderByField(field: string): string {
  switch (field) {
    case 'baseType':
      return 'base_type';
    case 'packageName':
      return 'package_name';
    default:
      throw new InputError(`Invalid order by field: ${field}`);
  }
}

export class McaComponentDbStore implements McaComponentStore {
  private constructor(
    private readonly db: Knex,
    private readonly logger: LoggerService,
  ) {}

  async setLastModifiedDate(date: Date): Promise<void> {
    await this.db('mca_metadata')
      .insert({
        key: 'last_modified',
        value: date.toISOString(),
      })
      .onConflict('key')
      .merge();
  }

  async getLastModifiedDate(): Promise<Date | undefined> {
    const row = await this.db('mca_metadata')
      .where({ key: 'last_modified' })
      .first();

    if (row && row.value) {
      return new Date(row.value);
    }
    return undefined;
  }

  static async create({
    database,
    skipMigrations,
    logger,
  }: {
    database: DatabaseService;
    skipMigrations: boolean;
    logger: LoggerService;
  }): Promise<McaComponentStore> {
    logger.info('Init Mca database');
    const client = await database.getClient();

    if (!database.migrations?.skip && !skipMigrations) {
      logger.info('Migrate mca database');
      await client.migrate.latest({
        directory: migrationsDir,
      });
    }
    return new McaComponentDbStore(client, logger);
  }

  async getMcaComponent(component: string): Promise<McaComponent | undefined> {
    this.logger.debug(`Fetch mca ${component}`);
    const row = await this.db<DbMcaRow>('mca_components')
      .select([
        'component',
        'prd_version',
        'p1_version',
        'p2_version',
        'p3_version',
        'p4_version',
        'application_code',
        'package_name',
      ])
      .where({ component })
      .first();

    if (!row) {
      return undefined;
    }
    return {
      component: row.component,
      prdVersion: row.prd_version,
      p1Version: row.p1_version,
      p2Version: row.p2_version,
      p3Version: row.p3_version,
      p4Version: row.p4_version,
      applicationCode: row.application_code,
      packageName: row.package_name,
    };
  }

  async getMcaComponents(
    offset: number,
    limit: number,
    type: McaComponentType,
    orderBy?: McaComponentOrderByOptions,
    search?: string,
  ): Promise<McaComponentListResult> {
    this.logger.debug(
      `Fetch mca components with offset: ${offset}, limit: ${limit}, type: ${type}, orderBy: ${orderBy}, search: ${search}`,
    );

    // Build where conditions once
    const buildWhereConditions = (query: any) => {
      if (type === 'element') {
        query.where('type', 'e');
      } else if (type === 'operation') {
        query.where('type', 'o');
      }

      if (search) {
        const searchFields = [
          'component',
          'prd_version',
          'p1_version',
          'p2_version',
          'p3_version',
          'p4_version',
          'application_code',
          'package_name',
        ];
        const searchQuery = searchFields
          .map(field => `LOWER(${field}) LIKE ?`)
          .join(' OR ');
        const searchValues = searchFields.map(
          () => `%${search.toLowerCase()}%`,
        );
        query.whereRaw(`(${searchQuery})`, searchValues);
      }
    };

    const baseQuery = this.db<DbMcaRow>('mca_components')
      .select([
        'component',
        'prd_version',
        'p1_version',
        'p2_version',
        'p3_version',
        'p4_version',
        'application_code',
        'package_name',
      ])
      .offset(offset)
      .limit(limit);

    const countQuery = this.db<DbMcaRow>('mca_components').count({
      count: '*',
    });

    // Apply conditions to both queries
    buildWhereConditions(baseQuery);
    buildWhereConditions(countQuery);

    if (orderBy) {
      baseQuery.orderBy(
        mapMcaComponentOrderByField(orderBy.field),
        orderBy.direction === 'descending' ? 'desc' : 'asc',
      );
    }

    this.logger.debug(`Mca components query: ${baseQuery.toQuery()}`);

    // Execute queries in parallel
    const [total, result] = await Promise.all([countQuery, baseQuery]);

    const mcaComponents: McaComponent[] = (result ?? []).map(row => ({
      component: row.component,
      prdVersion: row.prd_version,
      p1Version: row.p1_version,
      p2Version: row.p2_version,
      p3Version: row.p3_version,
      p4Version: row.p4_version,
      applicationCode: row.application_code,
      packageName: row.package_name,
    }));

    return {
      items: mcaComponents,
      offset,
      limit,
      totalCount: Number(total[0].count),
    };
  }

  async getMcaComponentsCount(type: McaComponentType): Promise<number> {
    this.logger.debug(`Mca components count`);
    const baseQuery = this.db<DbMcaRow>('mca_components').count({ count: '*' });
    if (type === 'element') {
      baseQuery.where('type', 'e');
    } else if (type === 'operation') {
      baseQuery.where('type', 'o');
    }
    const total = await baseQuery;
    this.logger.debug(`Mca components count: ${JSON.stringify(total)}`);
    return Number(total[0].count);
  }

  async getMcaVersions(): Promise<McaVersions | undefined> {
    this.logger.debug(`Fetch mca versions`);
    const row = await this.db('mca_versions').select('*').first();
    if (row) {
      const mcaVersions: McaVersions = {
        p1Version: row.p1_version,
        p2Version: row.p2_version,
        p3Version: row.p3_version,
        p4Version: row.p4_version,
      };
      return mcaVersions;
    }
    return undefined;
  }

  async getMcaBaseTypesCount(): Promise<number> {
    this.logger.debug(`Mca basetypes count`);
    const total = await this.db<DbBaseTypeRow>('mca_basetypes').count({
      count: '*',
    });
    this.logger.debug(`Mca basetypes count: ${JSON.stringify(total)}`);
    return Number(total[0].count);
  }

  async getMcaBaseTypes(
    offset: number,
    limit: number,
    orderBy?: McaBaseTypeOrderByOptions,
    search?: string,
  ): Promise<McaBaseTypeListResult> {
    this.logger.debug(
      `Fetch mca basetypes with offset: ${offset}, limit: ${limit}, orderBy: ${orderBy}, search: ${search}`,
    );

    const baseQuery = this.db<DbBaseTypeRow>('mca_basetypes')
      .select('*')
      .offset(offset)
      .limit(limit);
    const countQuery = this.db<DbBaseTypeRow>('mca_basetypes').count({
      count: '*',
    });

    // Search logic
    if (search) {
      const fields = ['base_type', 'package_name'];
      const searchQuery = fields
        .map(field => `LOWER(${field}) LIKE ?`)
        .join(' OR ');
      const searchValues = Array(fields.length).fill(
        `%${search.toLowerCase()}%`,
      );
      baseQuery.and.whereRaw(`(${searchQuery})`, searchValues);
      countQuery.and.whereRaw(`(${searchQuery})`, searchValues);
    }

    // Order by logic
    if (orderBy) {
      baseQuery.orderBy(
        mapMcaBaseTypeOrderByField(orderBy.field),
        orderBy.direction === 'descending' ? 'desc' : 'asc',
      );
    }

    const [total, result] = await Promise.all([countQuery, baseQuery]);

    const mcaBaseTypes: McaBaseType[] = (result ?? []).map(row => ({
      baseType: row.base_type,
      packageName: row.package_name,
    }));
    return {
      items: mcaBaseTypes,
      offset,
      limit,
      totalCount: Number(total[0].count),
    };
  }

  async getMcaBaseType(baseTypeName: string): Promise<McaBaseType | undefined> {
    this.logger.debug(`Fetch mca ${baseTypeName}`);
    const row = await this.db<DbBaseTypeRow>('mca_basetypes')
      .select('*')
      .where({ base_type: baseTypeName })
      .first();
    if (row) {
      const baseType: McaBaseType = {
        baseType: row.base_type,
        packageName: row.package_name,
      };
      return baseType;
    }
    return undefined;
  }

  async addOrUpdateMcaVersions(mcaVersions: McaVersions): Promise<void> {
    this.logger.debug(`Update mca versions`);
    await this.db('mca_versions')
      .insert({
        version: 'current',
        p1_version: mcaVersions.p1Version,
        p2_version: mcaVersions.p2Version,
        p3_version: mcaVersions.p3Version,
        p4_version: mcaVersions.p4Version,
      })
      .onConflict('version')
      .merge();
  }

  async addOrUpdateMcaComponent(mcaComponent: McaComponent): Promise<void> {
    await this.db('mca_components')
      .insert(toDbMcaRow(mcaComponent))
      .onConflict('component')
      .merge();
  }

  async beginMcaComponentSync(): Promise<string> {
    const token = randomUUID();
    await this.db.transaction(async trx => {
      await trx('mca_metadata')
        .insert({ key: 'component_sync_token', value: token })
        .onConflict('key')
        .merge();
      // Older runs are now superseded, including any interrupted run's staging.
      await trx('mca_component_staging').delete();
    });
    return token;
  }

  private async lockComponentSync(
    trx: Knex.Transaction,
    token: string,
  ): Promise<void> {
    const current = await trx('mca_metadata')
      .where({ key: 'component_sync_token', value: token })
      .update({ value: token });
    if (current !== 1) {
      throw new Error(
        'Component synchronization was superseded by a newer run',
      );
    }
  }

  async stageMcaComponents(
    token: string,
    components: McaComponent[],
  ): Promise<void> {
    if (
      components.length === 0 ||
      components.length > MCA_COMPONENT_SYNC_BATCH_SIZE
    ) {
      throw new InputError(
        `Component staging batches must contain 1-${MCA_COMPONENT_SYNC_BATCH_SIZE} rows`,
      );
    }
    await this.db.transaction(async trx => {
      await this.lockComponentSync(trx, token);
      const inserted = await trx<DbMcaStagingRow>('mca_component_staging')
        .insert(
          components.map(component => ({
            ...toDbMcaRow(component),
            sync_token: token,
          })),
        )
        .onConflict(['sync_token', 'component'])
        .ignore()
        .returning('component');
      if (inserted.length !== components.length) {
        throw new InputError(
          'Duplicate component in CSV; synchronization aborted',
        );
      }
    });
  }

  async discardMcaComponentSync(token: string): Promise<void> {
    await this.db('mca_component_staging')
      .where({ sync_token: token })
      .delete();
  }

  async syncMcaComponents(snapshot: {
    token: string;
    versions: McaVersions;
    lastModified?: Date;
  }): Promise<number> {
    return this.db.transaction(async trx => {
      await this.lockComponentSync(trx, snapshot.token);

      let after: string | undefined;
      let hasMore = true;
      while (hasMore) {
        const query = trx<DbMcaStagingRow>('mca_component_staging')
          .select(COMPONENT_COLUMNS)
          .where({ sync_token: snapshot.token })
          .orderBy('component', 'asc')
          .limit(MCA_COMPONENT_SYNC_BATCH_SIZE);
        if (after !== undefined) {
          query.where('component', '>', after);
        }
        const components = await query;
        hasMore = components.length === MCA_COMPONENT_SYNC_BATCH_SIZE;
        if (components.length === 0) break;
        await trx('mca_components')
          .insert(components)
          .onConflict('component')
          .merge();
        after = components[components.length - 1].component;
      }
      if (after === undefined) {
        throw new InputError('Cannot synchronize an empty component snapshot');
      }

      const deleted = await trx('mca_components')
        .whereNotExists(
          trx('mca_component_staging')
            .select(trx.raw('1'))
            .where({ sync_token: snapshot.token })
            .whereRaw('?? = ??', [
              'mca_component_staging.component',
              'mca_components.component',
            ]),
        )
        .delete();

      await trx('mca_versions')
        .insert({
          version: 'current',
          p1_version: snapshot.versions.p1Version,
          p2_version: snapshot.versions.p2Version,
          p3_version: snapshot.versions.p3Version,
          p4_version: snapshot.versions.p4Version,
        })
        .onConflict('version')
        .merge();

      if (snapshot.lastModified) {
        await trx('mca_metadata')
          .insert({
            key: 'last_modified',
            value: snapshot.lastModified.toISOString(),
          })
          .onConflict('key')
          .merge();
      }
      await trx('mca_component_staging')
        .where({ sync_token: snapshot.token })
        .delete();
      return deleted;
    });
  }

  async addOrUpdateBaseType(mcaBaseType: McaBaseType): Promise<void> {
    await this.db('mca_basetypes')
      .insert({
        base_type: mcaBaseType.baseType,
        package_name: mcaBaseType.packageName,
      })
      .onConflict('base_type')
      .merge();
  }
}

/**
 * @public
 */
export const mcaComponentStoreServiceRef = createServiceRef<McaComponentStore>({
  id: 'mca.component.store',
  defaultFactory: async service =>
    createServiceFactory({
      service,
      deps: {
        database: coreServices.database,
        logger: coreServices.logger,
      },
      factory: async ({ database, logger }) => {
        return McaComponentDbStore.create({
          database,
          skipMigrations: false,
          logger,
        });
      },
    }),
});
