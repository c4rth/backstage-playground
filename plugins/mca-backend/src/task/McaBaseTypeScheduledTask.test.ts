import { mockServices } from '@backstage/backend-test-utils';
import { ConfigReader } from '@backstage/config';
import { McaComponentStore } from '../database';
import { McaBaseTypeScheduledTask } from './McaBaseTypeScheduledTask';

describe('MCA base-type import batching', () => {
  const baseTypes = Array.from({ length: 25 }, (_, i) => ({
    baseType: `BaseType${i}`,
    packageName: 'example.types',
  }));
  const html = `<div class="indexContainer"><ul>${baseTypes
    .map(
      ({ baseType, packageName }) =>
        `<li><a href="${baseType}.html" title="class in ${packageName}">${baseType}</a></li>`,
    )
    .join('')}</ul></div>`;

  function setup() {
    const logger = mockServices.logger.mock();
    const store: jest.Mocked<McaComponentStore> = {
      getMcaComponent: jest.fn(),
      getMcaComponents: jest.fn(),
      getMcaComponentsCount: jest.fn(),
      getMcaVersions: jest.fn(),
      getMcaBaseTypes: jest.fn(),
      getMcaBaseTypesCount: jest.fn(),
      getMcaBaseType: jest.fn(),
      addOrUpdateMcaVersions: jest.fn(),
      addOrUpdateMcaComponent: jest.fn(),
      addOrUpdateBaseType: jest.fn(),
      beginMcaComponentSync: jest.fn(),
      stageMcaComponents: jest.fn(),
      discardMcaComponentSync: jest.fn(),
      syncMcaComponents: jest.fn(),
      setLastModifiedDate: jest.fn(),
      getLastModifiedDate: jest.fn(),
    };
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(html));
    const task = McaBaseTypeScheduledTask.create({
      logger,
      mcaComponentsStore: store,
      config: new ConfigReader({
        mcaComponents: {
          baseTypes: {
            listBaseUrl: 'https://javadoc.example.com/allclasses-frame.html',
          },
        },
      }),
    });
    return { task, store, logger };
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('imports every base type with at most ten writes in flight, including the final partial batch', async () => {
    const { task, store, logger } = setup();
    let activeWrites = 0;
    let maxActiveWrites = 0;
    store.addOrUpdateBaseType.mockImplementation(async () => {
      activeWrites++;
      maxActiveWrites = Math.max(maxActiveWrites, activeWrites);
      await new Promise<void>(resolve => setImmediate(resolve));
      activeWrites--;
    });

    await task.runAsync();

    expect(maxActiveWrites).toBeLessThanOrEqual(10);
    expect(activeWrites).toBe(0);
    expect(
      store.addOrUpdateBaseType.mock.calls.map(([baseType]) => baseType),
    ).toEqual(baseTypes);
    expect(logger.info).toHaveBeenCalledWith('Processed 25 base types');
  });

  it('logs a failed write and does not start subsequent batches or report success', async () => {
    const { task, store, logger } = setup();
    store.addOrUpdateBaseType
      .mockResolvedValue(undefined)
      .mockRejectedValueOnce(new Error('Database unavailable'));

    await task.runAsync();

    expect(store.addOrUpdateBaseType).toHaveBeenCalledTimes(10);
    expect(logger.error).toHaveBeenCalledWith(
      'Error fetching BaseTypes HTML: Database unavailable',
    );
    expect(logger.info).not.toHaveBeenCalledWith('Processed 25 base types');
  });
});
