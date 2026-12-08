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
      fetchMock.mockResolvedValueOnce(response(null));
      await expect(task.runAsync()).rejects.toThrow('CSV response has no body');

      expect(await store.getMcaComponent('OperationKeep')).toMatchObject({
        packageName: 'old.package',
      });
      expect(await store.getMcaComponent('ElementStale')).toBeDefined();
      expect(await store.getMcaVersions()).toMatchObject({ p1Version: 'P1' });
      expect(await store.getLastModifiedDate()).toEqual(new Date(lastModified));
    },
  );

  it.each(databases.eachSupportedId())(
    'streams CSV bytes split inside UTF-8 characters and quoted fields on %s',
    async databaseId => {
      const { store, task, fetchMock } = await setup(databaseId);
      const bytes = new TextEncoder().encode(
        `${header}OperationKeep;"3;release";4; app ;"caf\u00e9.""quoted"";package"\r\nElementNew;3;4;app;new.package`,
      );
      let offset = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (offset < bytes.length) {
            controller.enqueue(bytes.subarray(offset, ++offset));
          } else {
            controller.close();
          }
        },
      });
      const streamedResponse = response(body);
      const readText = jest.spyOn(streamedResponse, 'text');
      fetchMock.mockResolvedValueOnce(streamedResponse);

      await task.runAsync();

      expect(readText).not.toHaveBeenCalled();
      expect(await store.getMcaComponent('OperationKeep')).toMatchObject({
        prdVersion: '3;release',
        p1Version: '4',
        applicationCode: 'app',
        packageName: 'caf\u00e9."quoted";package',
      });
      expect(await store.getMcaComponent('ElementNew')).toBeDefined();
      expect(await store.getMcaVersions()).toMatchObject({ p1Version: 'P1' });
      expect(await store.getLastModifiedDate()).toEqual(new Date(lastModified));
    },
  );

  it.each(databases.eachSupportedId())(
    'cancels the unfinished HTTP body when CSV validation fails on %s',
    async databaseId => {
      const { store, task, fetchMock } = await setup(databaseId);
      fetchMock.mockResolvedValueOnce(response(initialCsv));
      await task.runAsync();
      const sync = jest.spyOn(store, 'syncMcaComponents');
      const cancel = jest.fn();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(`${header}OperationKeep;1;2;app\n`),
          );
        },
        cancel,
      });
      fetchMock.mockResolvedValueOnce(response(body));

      await expect(task.runAsync()).rejects.toThrow(
        'Invalid CSV row for component OperationKeep',
      );

      expect(cancel).toHaveBeenCalledTimes(1);
      expect(sync).not.toHaveBeenCalled();
      expect(await store.getMcaComponent('OperationKeep')).toMatchObject({
        packageName: 'old.package',
      });
      expect(await store.getMcaComponent('ElementStale')).toBeDefined();
    },
  );

  it.each(databases.eachSupportedId())(
    'preserves the previous snapshot when the HTTP body fails mid-download on %s',
    async databaseId => {
      const { store, task, fetchMock, knex } = await setup(databaseId);
      fetchMock.mockResolvedValueOnce(response(initialCsv));
      await task.runAsync();
      const sync = jest.spyOn(store, 'syncMcaComponents');
      const stageRows = store.stageMcaComponents.bind(store);
      let finishBatch!: () => void;
      const staged = new Promise<void>(resolve => {
        finishBatch = resolve;
      });
      const stage = jest
        .spyOn(store, 'stageMcaComponents')
        .mockImplementation(async (token, components) => {
          await stageRows(token, components);
          finishBatch();
        });
      let sent = false;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (!sent) {
            sent = true;
            controller.enqueue(
              new TextEncoder().encode(
                header +
                  Array.from(
                    { length: 100 },
                    (_, i) => `Operation${i};3;4;app;new.package\n`,
                  ).join(''),
              ),
            );
          } else {
            await staged;
            controller.error(new Error('CSV download interrupted'));
          }
        },
        cancel() {
          finishBatch();
        },
      });
      fetchMock.mockResolvedValueOnce(
        response(body, 'Tue, 02 Dec 2025 00:00:00 GMT'),
      );

      await expect(task.runAsync()).rejects.toThrow('CSV download interrupted');

      expect(stage).toHaveBeenCalledTimes(1);
      expect(sync).not.toHaveBeenCalled();
      expect(await store.getMcaComponent('OperationKeep')).toMatchObject({
        packageName: 'old.package',
      });
      expect(await store.getMcaComponent('ElementStale')).toBeDefined();
      expect(await store.getLastModifiedDate()).toEqual(new Date(lastModified));
      expect(await knex('mca_component_staging').select('*')).toEqual([]);
    },
  );

  it.each(databases.eachSupportedId())(
    'deletes stale components across multiple batches on %s',
    async databaseId => {
      const { store, task, fetchMock } = await setup(databaseId);
      fetchMock.mockResolvedValueOnce(
        response(
          header +
            Array.from(
              { length: 205 },
              (_, i) => `Operation${i};1;2;app;old.package\n`,
            ).join(''),
        ),
      );
      await task.runAsync();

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

      await knex.schema.renameTable('mca_versions', 'mca_versions_unavailable');
      try {
        fetchMock.mockResolvedValueOnce(
          response(updatedCsv, 'Tue, 02 Dec 2025 00:00:00 GMT'),
        );
        await expect(task.runAsync()).rejects.toThrow();
      } finally {
        await knex.schema.renameTable(
          'mca_versions_unavailable',
          'mca_versions',
        );
      }
      expect(await store.getMcaComponent('OperationKeep')).toMatchObject({
        packageName: 'old.package',
      });
      expect(await store.getMcaComponent('ElementStale')).toBeDefined();
      expect(await store.getMcaVersions()).toMatchObject({ p1Version: 'P1' });
      expect(await store.getLastModifiedDate()).toEqual(new Date(lastModified));
      expect(await knex('mca_component_staging').select('*')).toEqual([]);
    },
  );

  it.each(databases.eachSupportedId())(
    'stages before download completion and publishes with batches bounded to 100 rows on %s',
    async databaseId => {
      const { store, task, fetchMock, knex } = await setup(databaseId);
      fetchMock.mockResolvedValueOnce(response(initialCsv));
      await task.runAsync();
      let finishFirstBatch!: () => void;
      const firstBatch = new Promise<void>(resolve => {
        finishFirstBatch = resolve;
      });
      const stageRows = store.stageMcaComponents.bind(store);
      let activeWrites = 0;
      let peakWrites = 0;
      let downloadFinished = false;
      const downloadStates: boolean[] = [];
      const stage = jest.spyOn(store, 'stageMcaComponents');
      stage.mockImplementation(async (token, components) => {
        const first = stage.mock.calls.length === 1;
        activeWrites++;
        peakWrites = Math.max(peakWrites, activeWrites);
        try {
          await stageRows(token, components);
          downloadStates.push(downloadFinished);
          expect(await store.getMcaComponentsCount('all')).toBe(2);
          expect(await store.getMcaComponent('OperationKeep')).toMatchObject({
            packageName: 'old.package',
          });
          if (first) {
            finishFirstBatch();
          }
        } finally {
          activeWrites--;
        }
      });
      const lines = Array.from(
        { length: 257 },
        (_, i) => `Operation${i};3;4;app;new.package\n`,
      );
      let started = false;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (!started) {
            started = true;
            controller.enqueue(
              new TextEncoder().encode(header + lines.slice(0, 100).join('')),
            );
          } else {
            await firstBatch;
            downloadFinished = true;
            controller.enqueue(
              new TextEncoder().encode(lines.slice(100).join('')),
            );
            controller.close();
          }
        },
        cancel() {
          finishFirstBatch();
        },
      });
      const publicationReads: Knex.Sql[] = [];
      const recordQuery = (query: Knex.Sql) => {
        if (
          query.sql.startsWith('select') &&
          query.sql.includes('mca_component_staging')
        ) {
          publicationReads.push(query);
        }
      };
      knex.on('query', recordQuery);
      fetchMock.mockResolvedValueOnce(response(body));

      try {
        await task.runAsync();
      } finally {
        knex.off('query', recordQuery);
      }

      expect(
        stage.mock.calls.map(([, components]) => components.length),
      ).toEqual([100, 100, 57]);
      expect(peakWrites).toBe(1);
      expect(downloadStates).toEqual([false, true, true]);
      expect(publicationReads.length).toBeGreaterThan(1);
      for (const query of publicationReads) {
        expect(query.sql).toContain('limit');
        expect(query.bindings?.slice(-1)).toEqual([100]);
      }
      expect(await store.getMcaComponentsCount('all')).toBe(257);
      expect(await store.getMcaComponent('Operation256')).toBeDefined();
      expect(await store.getMcaComponent('ElementStale')).toBeUndefined();
      expect(await knex('mca_component_staging').select('*')).toEqual([]);
    },
  );

  it.each(databases.eachSupportedId())(
    'discards previously staged batches after duplicate or malformed rows on %s',
    async databaseId => {
      const { store, task, fetchMock, knex } = await setup(databaseId);
      fetchMock.mockResolvedValueOnce(response(initialCsv));
      await task.runAsync();
      const stage = jest.spyOn(store, 'stageMcaComponents');
      const sync = jest.spyOn(store, 'syncMcaComponents');
      const prefix =
        header +
        Array.from(
          { length: 100 },
          (_, i) => `Operation${i};1;2;app;new.package\n`,
        ).join('');
      for (const [lastRow, error] of [
        [
          'Operation0;1;2;app;duplicate.package\n',
          'Duplicate component in CSV',
        ],
        ['OperationInvalid;1;2;app\n', 'Invalid CSV row'],
      ]) {
        stage.mockClear();
        fetchMock.mockResolvedValueOnce(
          response(prefix + lastRow, 'Tue, 02 Dec 2025 00:00:00 GMT'),
        );

        await expect(task.runAsync()).rejects.toThrow(error);

        expect(stage.mock.calls[0][1]).toHaveLength(100);
        expect(sync).not.toHaveBeenCalled();
        expect(await knex('mca_component_staging').select('*')).toEqual([]);
        expect(await store.getMcaComponent('OperationKeep')).toMatchObject({
          packageName: 'old.package',
        });
        expect(await store.getMcaComponent('ElementStale')).toBeDefined();
        expect(await store.getLastModifiedDate()).toEqual(
          new Date(lastModified),
        );
      }
    },
  );

  it.each(databases.eachSupportedId())(
    'retains the import error when cleanup fails and clears orphaned staging on the next run on %s',
    async databaseId => {
      const { store, task, fetchMock, knex, logger } = await setup(databaseId);
      fetchMock.mockResolvedValueOnce(response(initialCsv));
      await task.runAsync();
      const discard = jest
        .spyOn(store, 'discardMcaComponentSync')
        .mockRejectedValue(new Error('cleanup unavailable'));
      fetchMock.mockResolvedValueOnce(
        response(
          `${
            header +
            Array.from(
              { length: 100 },
              (_, i) => `Operation${i};1;2;app;new.package\n`,
            ).join('')
          }OperationInvalid;1;2;app\n`,
        ),
      );

      await expect(task.runAsync()).rejects.toThrow('Invalid CSV row');

      expect(logger.error).toHaveBeenCalledWith(
        'Error discarding staged CSV: cleanup unavailable',
      );
      expect(await knex('mca_component_staging').select('*')).toHaveLength(100);
      expect(await store.getMcaComponent('OperationKeep')).toMatchObject({
        packageName: 'old.package',
      });

      fetchMock.mockResolvedValueOnce(response(updatedCsv));
      await task.runAsync();

      expect(discard).toHaveBeenCalledTimes(1);
      expect(await knex('mca_component_staging').select('*')).toEqual([]);
      expect(await store.getMcaComponent('OperationKeep')).toMatchObject({
        packageName: 'new.package',
      });
    },
  );

  it.each(databases.eachSupportedId())(
    'isolates staging tokens, rejects empty publication, and bounds store batches on %s',
    async databaseId => {
      const { store, task, fetchMock, knex } = await setup(databaseId);
      fetchMock.mockResolvedValueOnce(response(initialCsv));
      await task.runAsync();
      const component = await store.getMcaComponent('OperationKeep');
      if (!component) throw new Error('Missing fixture component');
      const versions = {
        p1Version: 'new',
        p2Version: '',
        p3Version: '',
        p4Version: '',
      };
      const old = await store.beginMcaComponentSync();
      await store.stageMcaComponents(old, [component]);
      const current = await store.beginMcaComponentSync();
      expect(await knex('mca_component_staging').select('*')).toEqual([]);
      await store.stageMcaComponents(current, [
        { ...component, component: 'OperationNew', packageName: 'new.package' },
      ]);

      await expect(store.stageMcaComponents(old, [component])).rejects.toThrow(
        'superseded',
      );
      await expect(
        store.syncMcaComponents({ token: old, versions }),
      ).rejects.toThrow('superseded');
      await store.discardMcaComponentSync(old);
      expect(await store.syncMcaComponents({ token: current, versions })).toBe(
        2,
      );
      expect(await store.getMcaComponent('OperationNew')).toMatchObject({
        packageName: 'new.package',
      });

      const empty = await store.beginMcaComponentSync();
      await expect(
        store.syncMcaComponents({ token: empty, versions }),
      ).rejects.toThrow('empty component snapshot');
      await expect(
        store.stageMcaComponents(
          empty,
          Array.from({ length: 101 }, () => component),
        ),
      ).rejects.toThrow('1-100 rows');
      expect(await store.getMcaComponent('OperationNew')).toBeDefined();
      expect(await knex('mca_component_staging').select('*')).toEqual([]);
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
    logger: ReturnType<typeof mockServices.logger.mock>;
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
    return {
      store,
      task,
      knex,
      logger,
      fetchMock: jest.spyOn(globalThis, 'fetch'),
    };
  }
});

function response(body: BodyInit | null, modified = lastModified): Response {
  return new Response(body, { headers: { 'Last-Modified': modified } });
}
