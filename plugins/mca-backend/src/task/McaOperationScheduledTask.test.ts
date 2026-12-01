import { mockServices, TestDatabases } from '@backstage/backend-test-utils';
import { ConfigReader } from '@backstage/config';
import { Knex } from 'knex';
import { McaComponentStore } from '../database';
import { McaComponentDbStore } from '../database/McaComponentDbStore';
import { McaOperationScheduledTask } from './McaOperationScheduledTask';

const header = 'Component;PRD;P1;Application;Package\n';
const initialCsv = `${header}OperationKeep;1;2;app;old.package\nElementStale;1;2;app;stale.package\n`;
const updatedCsv = `${header}OperationKeep;"3;release";4;app;"new.package"\nElementNew;3;4;app;new.package\n`;
const lastModified = 'Mon, 01 Dec 2025 00:00:00 GMT';

describe('MCA component CSV synchronization', () => {
  const databases = TestDatabases.create({ ids: ['SQLITE_3', 'POSTGRES_17'] });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each(databases.eachSupportedId())(
    'updates components and deletes stale names on %s',
    async databaseId => {
      const { store, task, fetchMock } = await setup(databaseId);
      fetchMock.mockResolvedValueOnce(response(initialCsv));
      await task.runAsync();
      fetchMock.mockResolvedValueOnce(response(updatedCsv));
      await task.runAsync();

      expect(await store.getMcaComponent('ElementStale')).toBeUndefined();
      expect(await store.getMcaComponent('OperationKeep')).toMatchObject({
        packageName: 'new.package',
        prdVersion: '3;release',
      });
      expect(await store.getMcaComponent('ElementNew')).toBeDefined();
      expect(await store.getMcaVersions()).toMatchObject({ p1Version: 'P1' });
      expect(await store.getLastModifiedDate()).toEqual(new Date(lastModified));
    },
  );

  it.each(databases.eachSupportedId())(
    'preserves the previous snapshot on invalid input and fetch failure on %s',
    async databaseId => {
      const { store, task, fetchMock } = await setup(databaseId);
      fetchMock.mockResolvedValueOnce(response(initialCsv));
      await task.runAsync();

      for (const invalidCsv of [
        '',
        header,
        `${header}OperationKeep;1;2;app\n`,
        `${header}OperationKeep;1;2;app;pkg;extra\n`,
        `${header}OperationKeep;1;2;app;pkg\nOperationKeep;1;2;app;pkg\n`,
      ]) {
        fetchMock.mockResolvedValueOnce(
          response(invalidCsv, 'Tue, 02 Dec 2025 00:00:00 GMT'),
        );
        await expect(task.runAsync()).rejects.toThrow();
      }
      fetchMock.mockRejectedValueOnce(new Error('network error'));
      await expect(task.runAsync()).rejects.toThrow('Failed to fetch CSV');
      fetchMock.mockResolvedValueOnce(
        new Response('unavailable', { status: 503 }),
      );
      await expect(task.runAsync()).rejects.toThrow('Failed to fetch CSV');

      expect(await store.getMcaComponent('OperationKeep')).toMatchObject({
        packageName: 'old.package',
      });
      expect(await store.getMcaComponent('ElementStale')).toBeDefined();
      expect(await store.getMcaVersions()).toMatchObject({ p1Version: 'P1' });
      expect(await store.getLastModifiedDate()).toEqual(new Date(lastModified));
    },
  );

  it.each(databases.eachSupportedId())(
    'deletes stale components across multiple batches on %s',
    async databaseId => {
      const { store, task, fetchMock } = await setup(databaseId);
      fetchMock.mockResolvedValueOnce(response(initialCsv));
      await task.runAsync();
      const component = await store.getMcaComponent('OperationKeep');
      if (!component) throw new Error('Missing fixture component');
      await store.syncMcaComponents({
        token: await store.beginMcaComponentSync(),
        components: Array.from({ length: 205 }, (_, i) => ({
          ...component,
          component: `Operation${i}`,
        })),
        versions: {
          p1Version: '',
          p2Version: '',
          p3Version: '',
          p4Version: '',
        },
      });

      fetchMock.mockResolvedValueOnce(response(updatedCsv));
      await task.runAsync();
      expect(await store.getMcaComponentsCount('all')).toBe(2);
      expect(await store.getMcaComponent('Operation204')).toBeUndefined();
    },
  );

  it.each(databases.eachSupportedId())(
    'rolls back all changes when a database transaction fails on %s',
    async databaseId => {
      const { store, task, fetchMock, knex } = await setup(databaseId);
      fetchMock.mockResolvedValueOnce(response(initialCsv));
      await task.runAsync();
      const token = await store.beginMcaComponentSync();
      const component = await store.getMcaComponent('OperationKeep');
      if (!component) throw new Error('Missing fixture component');

      await knex.schema.renameTable('mca_versions', 'mca_versions_unavailable');
      await expect(
        store.syncMcaComponents({
          token,
          components: [{ ...component, packageName: 'changed' }],
          versions: {
            p1Version: 'changed',
            p2Version: '',
            p3Version: '',
            p4Version: '',
          },
          lastModified: new Date('2025-12-02T00:00:00Z'),
        }),
      ).rejects.toThrow();
      await knex.schema.renameTable('mca_versions_unavailable', 'mca_versions');
      expect(await store.getMcaComponent('OperationKeep')).toMatchObject({
        packageName: 'old.package',
      });
      expect(await store.getMcaComponent('ElementStale')).toBeDefined();
      expect(await store.getMcaVersions()).toMatchObject({ p1Version: 'P1' });
      expect(await store.getLastModifiedDate()).toEqual(new Date(lastModified));
    },
  );

  it.each(databases.eachSupportedId())(
    'prevents a slower older run from overwriting a newer snapshot on %s',
    async databaseId => {
      const { store, task, fetchMock } = await setup(databaseId);
      let finishOldFetch: (value: Response) => void = () => {
        throw new Error('Old fetch has not started');
      };
      let startedOldFetch: () => void = () => {};
      const started = new Promise<void>(resolve => {
        startedOldFetch = resolve;
      });
      fetchMock.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finishOldFetch = resolve;
            startedOldFetch();
          }),
      );
      const older = task.runAsync();
      await started;
      fetchMock.mockResolvedValueOnce(response(updatedCsv));
      await task.runAsync();
      finishOldFetch(response(initialCsv));
      await expect(older).rejects.toThrow('superseded');
      expect(await store.getMcaComponent('OperationKeep')).toMatchObject({
        packageName: 'new.package',
      });
      expect(await store.getMcaComponent('ElementNew')).toBeDefined();
      expect(await store.getMcaComponent('ElementStale')).toBeUndefined();
    },
  );

  async function setup(
    databaseId: Parameters<typeof databases.init>[0],
  ): Promise<{
    store: McaComponentStore;
    task: McaOperationScheduledTask;
    fetchMock: jest.SpiedFunction<typeof fetch>;
    knex: Knex;
  }> {
    const knex = await databases.init(databaseId);
    const logger = mockServices.logger.mock();
    const store = await McaComponentDbStore.create({
      database: mockServices.database({ knex }),
      logger,
      skipMigrations: false,
    });
    const task = McaOperationScheduledTask.create({
      logger,
      mcaComponentsStore: store,
      config: new ConfigReader({
        mcaComponents: {
          operations: { csvBaseUrl: 'http://example.test/data.csv' },
        },
      }),
    });
    return { store, task, knex, fetchMock: jest.spyOn(globalThis, 'fetch') };
  }
});

function response(body: string, modified = lastModified): Response {
  return new Response(body, { headers: { 'Last-Modified': modified } });
}
