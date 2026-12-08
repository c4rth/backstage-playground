import { mockServices } from '@backstage/backend-test-utils';
import { ConfigReader } from '@backstage/config';
import { McaComponentStore } from '../database';
import { McaBaseTypeScheduledTask } from '../task';
import { McaComponentService } from './McaComponentService';

describe('MCA base-type scheduled task callback', () => {
  const mcaComponentsStore: jest.Mocked<McaComponentStore> = {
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

  function setup() {
    const scheduler = mockServices.scheduler.mock();
    const service = new McaComponentService({
      logger: mockServices.logger.mock(),
      mcaComponentsStore,
      scheduler,
      config: new ConfigReader({
        app: { baseUrl: 'https://backstage.example.com' },
        mcaComponents: {
          operations: {
            baseUrl: 'https://operations.example.com',
            scheduleEnabled: false,
          },
          baseTypes: {
            baseUrl: 'https://javadoc.example.com',
            schedule: {
              frequency: { hours: 6 },
              timeout: { seconds: 30 },
            },
          },
        },
      }),
    });
    const [task] = scheduler.scheduleTask.mock.calls[0];
    return { task, service };
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('remains pending until the base-type import completes', async () => {
    let finishImport!: () => void;
    const importPromise = new Promise<void>(resolve => {
      finishImport = resolve;
    });
    jest
      .spyOn(McaBaseTypeScheduledTask.prototype, 'runAsync')
      .mockReturnValue(importPromise);
    const { task } = setup();
    let completed = false;

    const completion = Promise.resolve(
      task.fn(new AbortController().signal),
    ).then(() => {
      completed = true;
    });
    await new Promise<void>(resolve => setImmediate(resolve));

    expect(completed).toBe(false);
    finishImport();
    await completion;
    expect(completed).toBe(true);
  });

  it('propagates a rejected import promise to the scheduler', async () => {
    const error = new Error('Import failed');
    jest
      .spyOn(McaBaseTypeScheduledTask.prototype, 'runAsync')
      .mockRejectedValue(error);
    const { task } = setup();

    await expect(task.fn(new AbortController().signal)).rejects.toBe(error);
  });
});
