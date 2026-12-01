import { LoggerService } from '@backstage/backend-plugin-api';
import { Config } from '@backstage/config';
import { ServiceUnavailableError, toError } from '@backstage/errors';
import { McaComponent, McaVersions } from '@internal/plugin-mca-common';
import csv from 'csv-parser';
import { Readable } from 'stream';
import { McaComponentStore } from '../database';

export type McaOperationScheduledTaskOptions = {
  logger: LoggerService;
  mcaComponentsStore: McaComponentStore;
  config: Config;
};

export class McaOperationScheduledTask {
  private readonly logger: LoggerService;
  private readonly mcaComponentsStore: McaComponentStore;
  private readonly config: Config;

  constructor(options: McaOperationScheduledTaskOptions) {
    this.logger = options.logger;
    this.mcaComponentsStore = options.mcaComponentsStore;
    this.config = options.config;
  }

  static create(options: McaOperationScheduledTaskOptions) {
    return new McaOperationScheduledTask(options);
  }

  _getColumns(columnNumber: number) {
    return {
      component: '_0',
      prdVersion: '_1',
      p1Version: columnNumber >= 5 ? '_2' : undefined,
      p2Version: columnNumber >= 6 ? '_3' : undefined,
      p3Version: columnNumber >= 7 ? '_4' : undefined,
      p4Version: columnNumber >= 8 ? '_5' : undefined,
      applicationCode: `_${columnNumber - 2}`,
      packageName: `_${columnNumber - 1}`,
    };
  }

  async runAsync(): Promise<void> {
    const url = this.config.getString('mcaComponents.operations.csvBaseUrl');
    this.logger.info(`Scheduled task: get all operations CSV from ${url}`);

    try {
      const token = await this.mcaComponentsStore.beginMcaComponentSync();
      let response: Response;
      try {
        response = await fetch(url);
      } catch (error) {
        throw new ServiceUnavailableError('Failed to fetch CSV', error);
      }
      if (!response.ok) {
        throw new ServiceUnavailableError(
          `Failed to fetch CSV: ${response.status} ${response.statusText}`,
        );
      }

      const lastModifiedHeader = response.headers.get('Last-Modified');
      let lastModified: Date | undefined;
      if (lastModifiedHeader) {
        const date = new Date(lastModifiedHeader);
        if (Number.isNaN(date.getTime())) {
          this.logger.warn(
            `Invalid CSV Last-Modified header: ${lastModifiedHeader}`,
          );
        } else {
          lastModified = date;
        }
      }

      const csvData = await response.text();
      const components: McaComponent[] = [];
      const names = new Set<string>();
      let versions: McaVersions | undefined;
      let columnCount = 0;
      let columns:
        ReturnType<McaOperationScheduledTask['_getColumns']> | undefined;
      const parser = Readable.from([csvData]).pipe(
        csv({
          separator: ';',
          headers: true,
          mapValues: ({ value }) => value.trim(),
        }),
      );

      for await (const row of parser) {
        const data: Record<string, string> = row;
        if (!columns) {
          columnCount = Object.keys(data).length;
          if (columnCount < 4 || columnCount > 8) {
            throw new Error(`Invalid CSV column count: ${columnCount}`);
          }
          columns = this._getColumns(columnCount);
          versions = {
            p1Version: columns.p1Version ? data[columns.p1Version] : '',
            p2Version: columns.p2Version ? data[columns.p2Version] : '',
            p3Version: columns.p3Version ? data[columns.p3Version] : '',
            p4Version: columns.p4Version ? data[columns.p4Version] : '',
          };
          continue;
        }
        const name = data[columns.component];
        if (!name?.startsWith('Operation') && !name?.startsWith('Element')) {
          continue;
        }
        if (
          Object.keys(data).length !== columnCount ||
          !data[columns.packageName]
        ) {
          throw new Error(`Invalid CSV row for component ${name}`);
        }
        if (names.has(name)) {
          throw new Error(`Duplicate component in CSV: ${name}`);
        }
        names.add(name);
        components.push({
          component: name,
          prdVersion: data[columns.prdVersion],
          p1Version: columns.p1Version ? data[columns.p1Version] : '',
          p2Version: columns.p2Version ? data[columns.p2Version] : '',
          p3Version: columns.p3Version ? data[columns.p3Version] : '',
          p4Version: columns.p4Version ? data[columns.p4Version] : '',
          applicationCode: data[columns.applicationCode],
          packageName: data[columns.packageName],
        });
      }

      if (!versions || components.length === 0) {
        throw new Error('CSV contains no components; synchronization aborted');
      }
      const deleted = await this.mcaComponentsStore.syncMcaComponents({
        token,
        components,
        versions,
        lastModified,
      });
      this.logger.info(
        `CSV synchronized: processed ${components.length} components, deleted ${deleted}`,
      );
    } catch (error) {
      this.logger.error(`Error synchronizing CSV: ${toError(error).message}`);
      throw error;
    }
  }
}
