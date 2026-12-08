import { mockServices } from '@backstage/backend-test-utils';
import {
  Entity,
  parseEntityRef,
  RELATION_CONSUMES_API,
  RELATION_PROVIDES_API,
} from '@backstage/catalog-model';
import { CatalogService } from '@backstage/plugin-catalog-node';
import {
  ANNOTATION_API_NAME,
  ANNOTATION_API_PROJECT,
  ANNOTATION_API_VERSION,
  ANNOTATION_SERVICE_IMAGE_VERSION,
  ANNOTATION_SERVICE_NAME,
  ANNOTATION_SERVICE_PLATFORM,
  ANNOTATION_SERVICE_VERSION,
} from '@internal/plugin-api-platform-common';
import { ServiceServiceImpl } from './ServiceServiceImpl';

describe('ServiceServiceImpl.getServiceRelations', () => {
  const logger = mockServices.logger.mock();
  const auth = mockServices.auth.mock();
  const catalog: jest.Mocked<CatalogService> = {
    getEntities: jest.fn(),
    getEntitiesByRefs: jest.fn(),
    queryEntities: jest.fn(),
    getEntityAncestors: jest.fn(),
    getEntityByRef: jest.fn(),
    removeEntityByUid: jest.fn(),
    refreshEntity: jest.fn(),
    getEntityFacets: jest.fn(),
    getLocations: jest.fn(),
    queryLocations: jest.fn(),
    streamLocations: jest.fn(),
    getLocationById: jest.fn(),
    getLocationByRef: jest.fn(),
    addLocation: jest.fn(),
    removeLocationById: jest.fn(),
    updateLocation: jest.fn(),
    getLocationByEntity: jest.fn(),
    validateEntity: jest.fn(),
    analyzeLocation: jest.fn(),
    streamEntities: jest.fn(),
  };
  const service = new ServiceServiceImpl({ logger, auth, catalog });
  const component: Entity = {
    apiVersion: 'backstage.io/v1alpha1',
    kind: 'Component',
    metadata: {
      name: 'example-production',
      namespace: 'default',
      annotations: {
        [ANNOTATION_SERVICE_NAME]: 'ExampleService',
        [ANNOTATION_SERVICE_VERSION]: '2.0.0',
        [ANNOTATION_SERVICE_IMAGE_VERSION]: 'image-2',
        [ANNOTATION_SERVICE_PLATFORM]: 'cloud',
      },
    },
    spec: {
      system: 'demo',
      owner: 'team',
      lifecycle: 'production',
    },
  };
  const request = { system: 'demo', serviceName: 'ExampleService' };

  function apiEntity(entityRef: string): Entity {
    const { name, namespace } = parseEntityRef(entityRef);
    return {
      apiVersion: 'backstage.io/v1alpha1',
      kind: 'API',
      metadata: {
        name,
        namespace,
        annotations: {
          [ANNOTATION_API_NAME]: `${name}-logical`,
          [ANNOTATION_API_PROJECT]: 'project',
          [ANNOTATION_API_VERSION]: '1.0.0',
        },
      },
      spec: { system: 'api-system' },
    };
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('projects API fields, deduplicates lookups, and preserves relations with missing APIs', async () => {
    catalog.getEntities.mockResolvedValue({
      items: [
        {
          ...component,
          relations: [
            { type: RELATION_CONSUMES_API, targetRef: 'api:default/first' },
            { type: RELATION_CONSUMES_API, targetRef: 'api:default/missing' },
            { type: RELATION_CONSUMES_API, targetRef: 'api:other/second' },
            { type: RELATION_PROVIDES_API, targetRef: 'api:default/first' },
            { type: 'ownedBy', targetRef: 'group:default/team' },
          ],
        },
        {
          ...component,
          metadata: {
            ...component.metadata,
            annotations: {
              ...component.metadata.annotations,
              [ANNOTATION_SERVICE_IMAGE_VERSION]: 'excluded-image',
            },
          },
          relations: [
            { type: RELATION_CONSUMES_API, targetRef: 'api:default/excluded' },
          ],
        },
      ],
    });
    catalog.getEntitiesByRefs.mockResolvedValue({
      items: [
        apiEntity('api:default/first'),
        undefined,
        apiEntity('api:other/second'),
      ],
    });

    const result = await service.getServiceRelations({
      ...request,
      imageVersion: 'image-2',
    });

    expect(catalog.getEntitiesByRefs).toHaveBeenCalledTimes(1);
    expect(catalog.getEntitiesByRefs).toHaveBeenCalledWith(
      {
        entityRefs: [
          'api:default/first',
          'api:default/missing',
          'api:other/second',
        ],
        fields: [
          'kind',
          'metadata.name',
          'metadata.namespace',
          'metadata.annotations.api.depo.be/name',
          'metadata.annotations.api.depo.be/project',
          'metadata.annotations.api.depo.be/version',
          'spec.system',
        ],
      },
      { credentials: await auth.getOwnServiceCredentials() },
    );
    expect(catalog.getEntityByRef).not.toHaveBeenCalled();
    const firstApi = {
      name: 'first-logical',
      system: 'api-system',
      namespace: 'default',
      entityRef: 'api:default/first',
      owner: 'project',
      version: '1.0.0',
    };
    expect(result).toEqual([
      {
        name: 'ExampleService',
        system: 'demo',
        namespace: 'default',
        entityRef: 'component:default/example-production',
        owner: 'team',
        environment: 'production',
        version: '2.0.0',
        imageVersion: 'image-2',
        platform: 'cloud',
        apis: {
          consumed: [
            firstApi,
            {
              ...firstApi,
              name: 'second-logical',
              namespace: 'other',
              entityRef: 'api:other/second',
            },
          ],
          provided: [firstApi],
        },
      },
    ]);
  });

  it('resolves large relation sets in sequential batches and preserves reference mapping', async () => {
    const refs = Array.from({ length: 201 }, (_, i) => `api:default/api-${i}`);
    catalog.getEntities.mockResolvedValue({
      items: [
        {
          ...component,
          relations: refs.map(targetRef => ({
            type: RELATION_CONSUMES_API,
            targetRef,
          })),
        },
      ],
    });
    let activeRequests = 0;
    let maxActiveRequests = 0;
    catalog.getEntitiesByRefs.mockImplementation(async ({ entityRefs }) => {
      activeRequests++;
      maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
      await new Promise<void>(resolve => setImmediate(resolve));
      activeRequests--;
      return { items: entityRefs.map(apiEntity) };
    });

    const result = await service.getServiceRelations(request);

    expect(
      catalog.getEntitiesByRefs.mock.calls.map(([batch]) => batch.entityRefs),
    ).toEqual([refs.slice(0, 100), refs.slice(100, 200), refs.slice(200)]);
    expect(maxActiveRequests).toBe(1);
    expect(
      result[0].apis.consumed.map(api => ({
        entityRef: api.entityRef,
        name: api.name,
      })),
    ).toEqual(
      refs.map((entityRef, i) => ({
        entityRef,
        name: `api-${i}-logical`,
      })),
    );
    expect(catalog.getEntityByRef).not.toHaveBeenCalled();
  });

  it('skips API lookups when there are no API relations', async () => {
    catalog.getEntities.mockResolvedValue({ items: [component] });

    const result = await service.getServiceRelations(request);

    expect(result[0].apis).toEqual({ consumed: [], provided: [] });
    expect(catalog.getEntitiesByRefs).not.toHaveBeenCalled();
    expect(catalog.getEntityByRef).not.toHaveBeenCalled();
  });

  it('propagates catalog lookup failures rather than returning partial relations', async () => {
    catalog.getEntities.mockResolvedValue({
      items: [
        {
          ...component,
          relations: [
            { type: RELATION_CONSUMES_API, targetRef: 'api:default/first' },
          ],
        },
      ],
    });
    const error = new Error('Catalog unavailable');
    catalog.getEntitiesByRefs.mockRejectedValue(error);

    await expect(service.getServiceRelations(request)).rejects.toBe(error);
  });
});
