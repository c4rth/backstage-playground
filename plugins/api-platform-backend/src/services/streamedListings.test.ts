import { mockServices } from '@backstage/backend-test-utils';
import { EntityFilterQuery } from '@backstage/catalog-client';
import { InMemoryCatalogClient } from '@backstage/catalog-client/testUtils';
import { Entity } from '@backstage/catalog-model';
import { CatalogService } from '@backstage/plugin-catalog-node';
import { OwnershipType } from '@internal/plugin-api-platform-common';
import { ApiServiceImpl } from './ApiService/ApiServiceImpl';
import { LibraryServiceImpl } from './LibraryService/LibraryServiceImpl';
import { ServiceServiceImpl } from './ServiceService/ServiceServiceImpl';
import { streamCatalogEntitiesWithOwnership } from './common/utils';

type ListingType = 'api' | 'service' | 'library';

function entity(
  type: ListingType,
  name: string,
  version: string,
  catalogName = `${name}-${version}`,
  spec: Entity['spec'] = {},
): Entity {
  return {
    apiVersion: 'backstage.io/v1alpha1',
    kind: type === 'api' ? 'API' : 'Component',
    metadata: {
      name: catalogName,
      namespace: 'default',
      description: 'needle',
      annotations: {
        [`${type}.depo.be/name`]: name,
        [`${type}.depo.be/version`]: version,
        'api.depo.be/type': 'enterprise',
        'service.depo.be/image': `image-${catalogName}`,
        'service.depo.be/platform': 'cloud',
      },
    },
    spec: {
      type,
      system: 'demo',
      owner: 'group:default/team',
      lifecycle: 'prd',
      dependsOn: ['component:default/base'],
      definition: 'OpenAPI content must not be fetched for listings',
      ...spec,
    },
  };
}

function setup(entities: Entity[] = []) {
  const catalog: CatalogService = new InMemoryCatalogClient({ entities });
  const stream = catalog.streamEntities.bind(catalog);
  const streamEntities = jest.spyOn(catalog, 'streamEntities');
  streamEntities.mockImplementation((request, options) =>
    stream({ ...request, pageSize: 2 }, options),
  );
  const getEntities = jest.spyOn(catalog, 'getEntities');
  const options = {
    catalog,
    auth: mockServices.auth.mock(),
    logger: mockServices.logger.mock(),
  };
  return {
    catalog,
    auth: options.auth,
    streamEntities,
    getEntities,
    api: new ApiServiceImpl(options),
    service: new ServiceServiceImpl(options),
    library: new LibraryServiceImpl(options),
  };
}

function list(
  type: ListingType,
  services: ReturnType<typeof setup>,
  request: { ownershipType: OwnershipType; userEntityRef?: string },
) {
  switch (type) {
    case 'api':
      return services.api.listApis({ ...request, apiType: 'all' });
    case 'service':
      return services.service.listServices(request);
    case 'library':
      return services.library.listLibraries(request);
    default:
      throw new Error(`Unknown listing type: ${type}`);
  }
}

describe('streamed catalog listings', () => {
  it('selects and sorts latest APIs across pages before paginating, with search before version selection', async () => {
    const beta = entity('api', 'Beta', '1.0.0');
    const betaNonMatching = entity('api', 'Beta', '10.0.0');
    betaNonMatching.metadata.description = 'excluded';
    const services = setup([
      beta,
      entity('api', 'Alpha', '2.0.0', 'z-alpha'),
      entity('api', 'Alpha', '1.0.0'),
      betaNonMatching,
      entity('api', 'Alpha', '2.0.0', 'a-alpha'),
      entity('api', 'Alpha', '5.0.0', 'other-alpha', { system: 'other' }),
      entity('api', 'Gamma', 'legacy'),
      entity('api', 'Gamma', '1.0.0'),
    ]);
    const request = {
      ownershipType: 'all' as const,
      apiType: 'enterprise' as const,
      search: 'NEEDLE',
      orderBy: { field: 'name', direction: 'ascending' } as const,
      limit: 2,
    };

    const first = await services.api.listApis(request);
    const second = await services.api.listApis({ ...request, offset: 2 });

    expect(first).toMatchObject({
      offset: 0,
      limit: 2,
      totalCount: 4,
      hasMore: true,
    });
    expect(second).toMatchObject({
      offset: 2,
      totalCount: 4,
      hasMore: false,
    });
    const items = [...first.items, ...second.items];
    expect(items.map(item => item.metadata.name)).toEqual([
      'a-alpha',
      'other-alpha',
      'Beta-1.0.0',
      'Gamma-1.0.0',
    ]);
    expect(items.every(item => item.spec?.definition === undefined)).toBe(true);
    expect(services.getEntities).not.toHaveBeenCalled();
    expect(services.streamEntities).toHaveBeenCalledWith(
      expect.objectContaining({
        filter: {
          kind: ['API'],
          'metadata.annotations.api.depo.be/type': 'enterprise',
        },
        orderFields: {
          field: 'metadata.annotations.api.depo.be/name',
          order: 'asc',
        },
      }),
      expect.anything(),
    );
  });

  it('merges service versions and environments across pages while preserving owners, filters, and sorting', async () => {
    const services = setup([
      entity('service', 'Zulu', '10', 'old-tst', {
        lifecycle: 'tst',
        owner: 'first-owner',
      }),
      entity('service', 'Alpha', '1'),
      entity('service', 'Zulu', '2', 'version-2', {
        dependsOn: ['component:default/base', 'resource:default/db'],
      }),
      entity('service', 'Zulu', '10', 'new-tst', {
        lifecycle: 'TST',
        owner: 'later-owner',
      }),
      entity('service', 'Zulu', '10', 'version-10-prd'),
      entity('service', 'Excluded', '1', 'no-dependencies', { dependsOn: [] }),
    ]);
    const request = {
      ownershipType: 'all' as const,
      search: 'DEMO',
      dependsOn: 'default/base',
      dependentsType: 'yes' as const,
      orderBy: { field: 'name', direction: 'descending' } as const,
      limit: 1,
    };

    const first = await services.service.listServices(request);
    const second = await services.service.listServices({
      ...request,
      offset: 1,
    });

    expect(first).toMatchObject({
      totalCount: 2,
      hasMore: true,
      items: [
        {
          serviceName: 'Zulu',
          owner: 'first-owner',
          versions: [
            {
              version: '2',
              environments: {
                prd: {
                  entityRef: 'component:default/version-2',
                  dependencies: ['default/base', 'resource:default/db'],
                },
              },
            },
            {
              version: '10',
              environments: {
                tst: {
                  entityRef: 'component:default/new-tst',
                  imageVersion: 'image-new-tst',
                  platform: 'cloud',
                  dependencies: ['default/base'],
                },
                prd: { entityRef: 'component:default/version-10-prd' },
              },
            },
          ],
        },
      ],
    });
    expect(second).toMatchObject({
      offset: 1,
      totalCount: 2,
      hasMore: false,
      items: [{ serviceName: 'Alpha' }],
    });
    expect(services.getEntities).not.toHaveBeenCalled();
    const fields = services.streamEntities.mock.calls[0][0]?.fields;
    expect(fields).toEqual(
      expect.arrayContaining([
        'spec.dependsOn',
        'spec.owner',
        'spec.lifecycle',
      ]),
    );
    expect(fields).not.toContain('spec');
    expect(fields).not.toContain('spec.definition');
  });

  it('preserves library first-seen ordering, equal-version winners, and non-semver comparison across pages', async () => {
    const alphaOld = entity('library', 'Alpha', '1.0.0');
    alphaOld.metadata.description = 'A needle';
    const betaOld = entity('library', 'Beta', 'release-10');
    betaOld.metadata.description = 'B needle';
    const betaNew = entity('library', 'Beta', 'release-9');
    betaNew.metadata.description = 'C needle';
    const alphaNew = entity('library', 'Alpha', '2.0.0', 'first-alpha');
    alphaNew.metadata.description = 'Z needle';
    const alphaTie = entity('library', 'Alpha', '2.0.0', 'second-alpha');
    alphaTie.metadata.description = 'ZZ needle';
    const alphaNonMatching = entity('library', 'Alpha', '3.0.0');
    alphaNonMatching.metadata.description = 'ZZZ excluded';
    const services = setup([
      alphaTie,
      betaNew,
      alphaNonMatching,
      alphaNew,
      betaOld,
      alphaOld,
    ]);
    const request = {
      ownershipType: 'all' as const,
      search: 'NEEDLE',
      orderBy: { field: 'description', direction: 'ascending' } as const,
      limit: 1,
    };

    const first = await services.library.listLibraries(request);
    const second = await services.library.listLibraries({
      ...request,
      offset: 1,
    });

    expect(first).toMatchObject({ offset: 0, limit: 1, totalCount: 2 });
    expect(second).toMatchObject({ offset: 1, limit: 1, totalCount: 2 });
    const items = [...first.items, ...second.items];
    expect(items.map(item => item.metadata.name)).toEqual([
      'first-alpha',
      'Beta-release-9',
    ]);
    expect(items.every(item => item.spec?.definition === undefined)).toBe(true);
    expect(services.getEntities).not.toHaveBeenCalled();
    expect(services.streamEntities).toHaveBeenCalledWith(
      expect.objectContaining({
        orderFields: { field: 'metadata.description', order: 'asc' },
      }),
      expect.anything(),
    );
  });

  it.each<ListingType>(['api', 'service', 'library'])(
    '%s processes each page before requesting the next and propagates stream failures',
    async type => {
      const first = entity(type, 'Example', '1.0.0');
      const annotations = first.metadata.annotations;
      const readAnnotations = jest.fn(() => annotations);
      Object.defineProperty(first.metadata, 'annotations', {
        get: readAnnotations,
      });
      const services = setup();
      const error = new Error('catalog stream failed');
      services.streamEntities.mockImplementation(
        async function* failingStream() {
          yield [first];
          expect(readAnnotations).toHaveBeenCalled();
          throw error;
        },
      );

      await expect(
        list(type, services, { ownershipType: 'all' }),
      ).rejects.toThrow(error);
      expect(services.getEntities).not.toHaveBeenCalled();
    },
  );

  it.each<ListingType>(['api', 'service', 'library'])(
    '%s queries all owned groups before grouping and skips owned requests for guests',
    async type => {
      const services = setup([
        {
          apiVersion: 'backstage.io/v1alpha1',
          kind: 'Group',
          metadata: { name: 'team', namespace: 'default' },
          relations: [{ type: 'hasMember', targetRef: 'user:default/alice' }],
        },
        {
          apiVersion: 'backstage.io/v1alpha1',
          kind: 'Group',
          metadata: { name: 'second', namespace: 'default' },
          relations: [{ type: 'hasMember', targetRef: 'user:default/alice' }],
        },
        entity(type, 'Example', '1.0.0'),
        entity(type, 'Example', '2.0.0', 'owned-newer', {
          owner: 'group:default/second',
        }),
        entity(type, 'Example', '3.0.0', 'unowned-newer', {
          owner: 'group:default/other',
        }),
        entity(type, 'Unowned', '1.0.0', 'unowned', {
          owner: 'group:default/other',
        }),
      ]);

      const result = await list(type, services, {
        ownershipType: 'owned',
        userEntityRef: 'user:default/alice',
      });

      expect(result.totalCount).toBe(1);
      expect(result.items[0]).toMatchObject(
        type === 'service'
          ? { versions: [{ version: '1.0.0' }, { version: '2.0.0' }] }
          : { metadata: { name: 'owned-newer' } },
      );
      expect(services.streamEntities).toHaveBeenCalledWith(
        expect.objectContaining({
          query: {
            'spec.owner': {
              $in: ['group:default/team', 'group:default/second'],
            },
          },
        }),
        expect.anything(),
      );
      expect(services.getEntities).toHaveBeenCalledTimes(1);
      expect(services.getEntities).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: [
            { kind: 'group', 'relations.hasMember': 'user:default/alice' },
          ],
        }),
        expect.anything(),
      );

      services.getEntities.mockClear();
      services.streamEntities.mockClear();
      expect(
        await list(type, services, {
          ownershipType: 'owned',
          userEntityRef: 'user:default/guest',
        }),
      ).toMatchObject({ items: [], totalCount: 0 });
      expect(services.getEntities).not.toHaveBeenCalled();
      expect(services.streamEntities).not.toHaveBeenCalled();
    },
  );

  it.each<ListingType>(['api', 'service', 'library'])(
    '%s returns an empty owned page without streaming when the user has no groups',
    async type => {
      const services = setup([entity(type, 'Unowned', '1.0.0')]);

      expect(
        await list(type, services, {
          ownershipType: 'owned',
          userEntityRef: 'user:default/alice',
        }),
      ).toMatchObject({ items: [], offset: 0, limit: 20, totalCount: 0 });
      expect(services.getEntities).toHaveBeenCalledTimes(1);
      expect(services.streamEntities).not.toHaveBeenCalled();
    },
  );

  it('ANDs ownership with existing OR filters and owner restrictions, preserving projection and order', async () => {
    const services = setup([
      {
        apiVersion: 'backstage.io/v1alpha1',
        kind: 'Group',
        metadata: { name: 'team', namespace: 'default' },
        relations: [{ type: 'hasMember', targetRef: 'user:default/alice' }],
      },
      {
        apiVersion: 'backstage.io/v1alpha1',
        kind: 'Group',
        metadata: { name: 'second', namespace: 'default' },
        relations: [{ type: 'hasMember', targetRef: 'user:default/alice' }],
      },
      entity('api', 'Api', '1.0.0', 'a-api'),
      entity('api', 'Api', '2.0.0', 'restricted-owner', {
        owner: 'group:default/second',
      }),
      entity('library', 'Library', '1.0.0', 'b-library', {
        system: 'other',
        owner: 'group:default/second',
      }),
      entity('library', 'Library', '2.0.0', 'unowned-library', {
        system: 'other',
        owner: 'group:default/unowned',
      }),
      entity('library', 'Excluded', '1.0.0', 'wrong-system'),
    ]);
    const filter: EntityFilterQuery = [
      {
        kind: 'API',
        'spec.system': 'demo',
        'spec.owner': 'group:default/team',
      },
      { kind: 'Component', 'spec.type': 'library', 'spec.system': 'other' },
    ];
    const fields = ['kind', 'metadata.name', 'spec.owner'];
    const order = { field: 'metadata.name', order: 'asc' } as const;
    const items: Entity[] = [];

    for await (const item of streamCatalogEntitiesWithOwnership({
      catalog: services.catalog,
      auth: services.auth,
      filter,
      fields,
      order,
      ownershipType: 'owned',
      userEntityRef: 'user:default/alice',
    })) {
      items.push(item);
    }

    expect(items).toEqual([
      {
        kind: 'API',
        metadata: { name: 'a-api' },
        spec: { owner: 'group:default/team' },
      },
      {
        kind: 'Component',
        metadata: { name: 'b-library' },
        spec: { owner: 'group:default/second' },
      },
    ]);
    expect(services.streamEntities).toHaveBeenCalledWith(
      {
        filter,
        query: {
          'spec.owner': { $in: ['group:default/team', 'group:default/second'] },
        },
        fields,
        orderFields: order,
      },
      expect.anything(),
    );
  });
});
