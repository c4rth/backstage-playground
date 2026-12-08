import {
  AuthService,
  coreServices,
  createServiceFactory,
  createServiceRef,
  LoggerService,
} from '@backstage/backend-plugin-api';
import { ServiceService } from './types';
import {
  ANNOTATION_SERVICE_IMAGE_VERSION,
  ANNOTATION_SERVICE_NAME,
  ANNOTATION_SERVICE_PLATFORM,
  ANNOTATION_SERVICE_VERSION,
  CATALOG_KIND,
  CATALOG_METADATA_API_NAME,
  CATALOG_METADATA_API_PROJECT,
  CATALOG_METADATA_API_VERSION,
  CATALOG_METADATA_SERVICE_IMAGE_VERSION,
  CATALOG_METADATA_NAME,
  CATALOG_METADATA_NAMESPACE,
  CATALOG_METADATA_SERVICE_NAME,
  CATALOG_METADATA_SERVICE_PLATFORM,
  CATALOG_METADATA_SERVICE_VERSION,
  CATALOG_SPEC_DEPENDS_ON,
  CATALOG_SPEC_LIFECYCLE,
  CATALOG_SPEC_OWNER,
  CATALOG_SPEC_SYSTEM,
  DependentsType,
  OwnershipType,
  ServiceDefinition,
  ServiceDefinitionListResult,
  ServiceDefinitionsListRequest,
  ServiceDefinitionsOptions,
  ServiceVersionDefinition,
  SortDirection,
  ServiceRelationsDefinition,
  ServiceRelationApiDefinition,
  ANNOTATION_API_NAME,
  ANNOTATION_API_PROJECT,
  ANNOTATION_API_VERSION,
  CATALOG_RELATIONS,
  createPage,
  normalizePagination,
} from '@internal/plugin-api-platform-common';
import { EntityFilterQuery } from '@backstage/catalog-client';
import {
  Entity,
  RELATION_CONSUMES_API,
  RELATION_PROVIDES_API,
  stringifyEntityRef,
} from '@backstage/catalog-model';
import {
  streamCatalogEntitiesWithOwnership,
  getUserGroups,
  isUserGuest,
} from '../common/utils';
import {
  CatalogService,
  catalogServiceRef,
} from '@backstage/plugin-catalog-node';

const API_RELATION_BATCH_SIZE = 100;

function getFilter(serviceName?: string, system?: string): EntityFilterQuery {
  const filter: EntityFilterQuery = {
    kind: ['Component'],
    'spec.type': ['service'],
  };
  if (serviceName) {
    filter['metadata.annotations.service.depo.be/name'] = serviceName;
  }
  if (system) {
    filter['spec.system'] = system;
  }
  return filter;
}

function getSortOrder(order: ServiceDefinitionsOptions | undefined):
  | {
      field1: 'serviceName' | 'system';
      field2: 'serviceName' | 'system';
      order: SortDirection;
    }
  | undefined {
  if (!order) {
    return {
      field1: 'system',
      field2: 'serviceName',
      order: 'ascending',
    };
  }
  return {
    field1: order.field === 'name' ? 'serviceName' : 'system',
    field2: order.field === 'name' ? 'system' : 'serviceName',
    order: order.direction,
  };
}

async function innerGetServiceEntities(
  catalog: CatalogService,
  auth: AuthService,
  serviceName?: string,
  system?: string,
): Promise<Entity[]> {
  const entities = await catalog.getEntities(
    {
      filter: getFilter(serviceName, system),
      fields: [
        CATALOG_METADATA_NAME,
        CATALOG_METADATA_NAMESPACE,
        CATALOG_METADATA_SERVICE_NAME,
        CATALOG_METADATA_SERVICE_PLATFORM,
        CATALOG_METADATA_SERVICE_VERSION,
        CATALOG_METADATA_SERVICE_IMAGE_VERSION,
        CATALOG_SPEC_SYSTEM,
        CATALOG_SPEC_LIFECYCLE,
        CATALOG_SPEC_OWNER,
        CATALOG_SPEC_DEPENDS_ON,
        CATALOG_RELATIONS,
      ],
      order: {
        field: CATALOG_METADATA_NAME,
        order: 'asc',
      },
    },
    { credentials: await auth.getOwnServiceCredentials() },
  );

  return entities.items;
}

async function innerGetServices(
  catalog: CatalogService,
  auth: AuthService,
  orderBy: ServiceDefinitionsOptions | undefined,
  serviceName?: string,
  system?: string,
): Promise<ServiceDefinition[]> {
  const entities = await innerGetServiceEntities(
    catalog,
    auth,
    serviceName,
    system,
  );
  return processServiceEntities(entities, orderBy);
}

function streamServiceEntities(
  catalog: CatalogService,
  auth: AuthService,
  fields: string[],
  ownershipType: OwnershipType,
  userEntityRef: string | undefined,
): AsyncIterable<Entity> {
  return streamCatalogEntitiesWithOwnership({
    catalog,
    auth,
    filter: getFilter(undefined),
    fields,
    ownershipType,
    userEntityRef,
  });
}

async function countServiceDefinitions(
  catalog: CatalogService,
  auth: AuthService,
  ownershipType: OwnershipType,
  userEntityRef: string | undefined,
): Promise<number> {
  if (ownershipType === 'owned' && isUserGuest(userEntityRef)) {
    return 0;
  }

  const userGroupRefs =
    ownershipType === 'owned' && userEntityRef
      ? await getUserGroups(catalog, auth, userEntityRef)
      : [];
  if (ownershipType === 'owned' && userGroupRefs.length === 0) {
    return 0;
  }

  const serviceFilter: Record<string, string | string[]> = {
    kind: ['Component'],
    'spec.type': ['service'],
  };
  const filter: EntityFilterQuery =
    ownershipType === 'owned'
      ? userGroupRefs.map(owner => ({
          ...serviceFilter,
          'spec.owner': owner,
        }))
      : serviceFilter;
  const uniqueNames = new Set<string>();
  const credentials = await auth.getOwnServiceCredentials();

  for await (const entities of catalog.streamEntities(
    {
      filter,
      fields: [CATALOG_METADATA_SERVICE_NAME, CATALOG_SPEC_SYSTEM],
    },
    { credentials },
  )) {
    for (const entity of entities) {
      const serviceName =
        entity.metadata.annotations?.[ANNOTATION_SERVICE_NAME]?.toString();
      if (serviceName) {
        uniqueNames.add(
          `${entity.spec?.system?.toString() ?? ''}-${serviceName}`,
        );
      }
    }
  }

  return uniqueNames.size;
}

function normalizeDependency(dependency: any): string {
  const dependencyRef = dependency.toString();
  const componentPrefix = 'component:';
  return dependencyRef.startsWith(componentPrefix)
    ? dependencyRef.slice(componentPrefix.length)
    : dependencyRef;
}

function parseDependencies(dependsOn: any): string[] {
  if (Array.isArray(dependsOn)) {
    return dependsOn.map(normalizeDependency);
  } else if (dependsOn) {
    return [normalizeDependency(dependsOn)];
  }
  return [];
}

// Process entities into ServiceDefinition array
async function processServiceEntities(
  entities: Iterable<Entity> | AsyncIterable<Entity>,
  orderBy: ServiceDefinitionsOptions | undefined,
  dependsOn?: string,
  search?: string,
  dependentsType?: DependentsType,
): Promise<ServiceDefinition[]> {
  const mapServices = new Map<string, ServiceDefinition>();
  const versionMaps = new Map<string, Map<string, ServiceVersionDefinition>>();
  const searchLower = search?.toLowerCase();

  for await (const entity of entities) {
    if (!entity.metadata || !entity.spec) continue;

    const name =
      entity.metadata.annotations?.[ANNOTATION_SERVICE_NAME]?.toString();
    const system = entity.spec.system?.toString() || '-';
    const version =
      entity.metadata.annotations?.[ANNOTATION_SERVICE_VERSION]?.toString();
    if (!name || !version) continue;

    // Apply search filter during iteration to avoid second pass
    if (searchLower) {
      const matchesSearch = `${name}\0${system}`
        .toLowerCase()
        .includes(searchLower);
      if (!matchesSearch) continue;
    }

    const dependsOnList = parseDependencies(entity.spec.dependsOn);
    if (dependsOn && !dependsOnList.includes(dependsOn)) {
      continue;
    }

    if (dependentsType && dependentsType !== 'all') {
      const hasDependents = dependsOnList.length > 0;
      if (
        (dependentsType === 'yes' && !hasDependents) ||
        (dependentsType === 'no' && hasDependents)
      ) {
        continue;
      }
    }

    const lifecycle = entity.spec.lifecycle?.toString().toLowerCase() || '-';
    const mapKey = JSON.stringify([system, name]);

    // Get or create service definition
    let def = mapServices.get(mapKey);
    if (!def) {
      def = {
        name: `${system}-${name}`,
        serviceName: name,
        owner: entity.spec.owner?.toString() || '',
        system,
        versions: [],
      };
      mapServices.set(mapKey, def);
      versionMaps.set(mapKey, new Map());
    }

    // Find or create version definition
    const versionMap = versionMaps.get(mapKey)!;
    let defVersion = versionMap.get(version);
    if (!defVersion) {
      defVersion = {
        version,
        environments: {},
      };
      def.versions.push(defVersion);
      versionMap.set(version, defVersion);
    }

    // Add environment info
    const platforms =
      entity.metadata.annotations?.[ANNOTATION_SERVICE_PLATFORM]?.toString() ||
      'cloud';

    defVersion.environments[lifecycle as keyof typeof defVersion.environments] =
      {
        imageVersion:
          entity.metadata.annotations?.[
            ANNOTATION_SERVICE_IMAGE_VERSION
          ]?.toString() || '?',
        entityRef: `component:${entity.metadata.namespace}/${entity.metadata.name}`,
        platform: platforms,
        dependencies: dependsOnList,
      };
  }

  // Sort versions once per service
  for (const def of mapServices.values()) {
    def.versions.sort((a, b) =>
      a.version.localeCompare(b.version, undefined, { numeric: true }),
    );
  }

  const svcDefs = Array.from(mapServices.values());

  // Sort by order
  const order = getSortOrder(orderBy)!;
  svcDefs.sort((a, b) => {
    const compare1 = a[order.field1].localeCompare(b[order.field1]);
    if (compare1 !== 0) {
      return order.order === 'ascending' ? compare1 : -compare1;
    }
    const compare2 = a[order.field2].localeCompare(b[order.field2]);
    return order.order === 'ascending' ? compare2 : -compare2;
  });

  return svcDefs;
}

export interface ServiceServiceOptions {
  logger: LoggerService;
  catalog: CatalogService;
  auth: AuthService;
}

export class ServiceServiceImpl implements ServiceService {
  private readonly catalog: CatalogService;
  private readonly auth: AuthService;

  constructor(options: ServiceServiceOptions) {
    this.catalog = options.catalog;
    this.auth = options.auth;

    options.logger.info('Initializing ServiceService');
  }

  async getServicesCount(
    ownershipType: OwnershipType,
    userEntityRef: string | undefined,
  ): Promise<number> {
    return countServiceDefinitions(
      this.catalog,
      this.auth,
      ownershipType,
      userEntityRef,
    );
  }

  async listServices(
    request: ServiceDefinitionsListRequest,
  ): Promise<ServiceDefinitionListResult> {
    const entities = streamServiceEntities(
      this.catalog,
      this.auth,
      [
        CATALOG_METADATA_NAME,
        CATALOG_METADATA_NAMESPACE,
        CATALOG_METADATA_SERVICE_NAME,
        CATALOG_METADATA_SERVICE_PLATFORM,
        CATALOG_METADATA_SERVICE_VERSION,
        CATALOG_METADATA_SERVICE_IMAGE_VERSION,
        CATALOG_SPEC_SYSTEM,
        CATALOG_SPEC_LIFECYCLE,
        CATALOG_SPEC_OWNER,
        CATALOG_SPEC_DEPENDS_ON,
      ],
      request.ownershipType ?? 'all',
      request.userEntityRef,
    );

    // Combine filtering and grouping in single pass
    const services = await processServiceEntities(
      entities,
      request.orderBy,
      request.dependsOn,
      request.search,
      request.dependentsType,
    );

    const { offset, limit } = normalizePagination(
      request.offset,
      request.limit,
    );
    const totalCount = services.length;
    const items = services.slice(offset, offset + limit);

    return createPage(items, offset, limit, totalCount);
  }

  async getServiceVersions(request: {
    system: string;
    serviceName: string;
  }): Promise<ServiceDefinition> {
    const { system, serviceName } = request;
    // Filter by both serviceName and system at catalog level to minimize data fetched
    const services = await innerGetServices(
      this.catalog,
      this.auth,
      undefined,
      serviceName,
      system,
    );
    // Return first match or empty definition
    return (
      services[0] ?? {
        name: `${system}-${serviceName}`,
        serviceName,
        owner: '',
        system,
        versions: [],
      }
    );
  }

  async getServiceRelations(request: {
    system: string;
    serviceName: string;
    imageVersion?: string;
  }): Promise<ServiceRelationsDefinition[]> {
    const { system, serviceName, imageVersion } = request;
    // Filter by both serviceName and system at catalog level to minimize data fetched
    const fetchedEntities = await innerGetServiceEntities(
      this.catalog,
      this.auth,
      serviceName,
      system,
    );
    const entities =
      imageVersion === undefined
        ? fetchedEntities
        : fetchedEntities.filter(
            entity =>
              entity.metadata.annotations?.[
                ANNOTATION_SERVICE_IMAGE_VERSION
              ]?.toString() === imageVersion,
          );

    const apiRefs = [
      ...new Set(
        entities.flatMap(
          entity =>
            entity.relations
              ?.filter(
                relation =>
                  relation.type === RELATION_CONSUMES_API ||
                  relation.type === RELATION_PROVIDES_API,
              )
              .map(relation => relation.targetRef) ?? [],
        ),
      ),
    ];
    const apiEntities = new Map<string, Entity | undefined>();
    if (apiRefs.length > 0) {
      const credentials = await this.auth.getOwnServiceCredentials();
      for (
        let offset = 0;
        offset < apiRefs.length;
        offset += API_RELATION_BATCH_SIZE
      ) {
        const batch = apiRefs.slice(offset, offset + API_RELATION_BATCH_SIZE);
        const resolvedEntities = await this.catalog.getEntitiesByRefs(
          {
            entityRefs: batch,
            fields: [
              CATALOG_KIND,
              CATALOG_METADATA_NAME,
              CATALOG_METADATA_NAMESPACE,
              CATALOG_METADATA_API_NAME,
              CATALOG_METADATA_API_PROJECT,
              CATALOG_METADATA_API_VERSION,
              CATALOG_SPEC_SYSTEM,
            ],
          },
          { credentials },
        );
        batch.forEach((targetRef, index) => {
          apiEntities.set(targetRef, resolvedEntities.items[index]);
        });
      }
    }

    const getApiDefinitions = (
      entity: Entity,
      relationType: string,
    ): ServiceRelationApiDefinition[] =>
      (entity.relations ?? [])
        .filter(relation => relation.type === relationType)
        .flatMap(relation => {
          const apiEntity = apiEntities.get(relation.targetRef);
          return apiEntity
            ? [
                {
                  name:
                    apiEntity.metadata.annotations?.[
                      ANNOTATION_API_NAME
                    ]?.toString() || '',
                  system: apiEntity.spec?.system?.toString(),
                  namespace: apiEntity.metadata.namespace,
                  entityRef: relation.targetRef,
                  owner:
                    apiEntity.metadata.annotations?.[
                      ANNOTATION_API_PROJECT
                    ]?.toString() || '',
                  version:
                    apiEntity.metadata.annotations?.[
                      ANNOTATION_API_VERSION
                    ]?.toString() || '',
                },
              ]
            : [];
        });

    const relations: ServiceRelationsDefinition[] = [];
    for (const svcEntity of entities) {
      relations.push({
        name:
          svcEntity?.metadata.annotations?.[
            ANNOTATION_SERVICE_NAME
          ]?.toString() || '',
        system: svcEntity?.spec?.system?.toString(),
        namespace: svcEntity?.metadata.namespace || '',
        entityRef: stringifyEntityRef(svcEntity),
        owner: svcEntity?.spec?.owner?.toString() || '',
        environment: svcEntity?.spec?.lifecycle?.toString() || '',
        version:
          svcEntity?.metadata.annotations?.[
            ANNOTATION_SERVICE_VERSION
          ]?.toString() || '',
        imageVersion:
          svcEntity?.metadata.annotations?.[
            ANNOTATION_SERVICE_IMAGE_VERSION
          ]?.toString() || '',
        platform:
          svcEntity?.metadata.annotations?.[
            ANNOTATION_SERVICE_PLATFORM
          ]?.toString() || '',
        apis: {
          consumed: getApiDefinitions(svcEntity, RELATION_CONSUMES_API),
          provided: getApiDefinitions(svcEntity, RELATION_PROVIDES_API),
        },
      });
    }
    return relations;
  }
}

export const serviceServiceRef = createServiceRef<ServiceService>({
  id: 'api-platform.service.service',
  defaultFactory: async service =>
    createServiceFactory({
      service,
      deps: {
        logger: coreServices.logger,
        auth: coreServices.auth,
        catalog: catalogServiceRef,
      },
      async factory({ logger, catalog, auth }) {
        const serviceService = new ServiceServiceImpl({
          logger,
          catalog,
          auth,
        });
        return serviceService;
      },
    }),
});
