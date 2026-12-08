import { Config } from '@backstage/config';
import { LoggerService } from '@backstage/backend-plugin-api';
import * as cheerio from 'cheerio';
import { McaComponentStore } from '../database';
import { ServiceUnavailableError, toError } from '@backstage/errors';

const BASE_TYPE_BATCH_SIZE = 10;

export type McaBaseTypeScheduledTaskOptions = {
  logger: LoggerService;
  mcaComponentsStore: McaComponentStore;
  config: Config;
};

export class McaBaseTypeScheduledTask {
  private readonly logger: LoggerService;
  private readonly mcaComponentsStore: McaComponentStore;
  private readonly config: Config;

  constructor(options: McaBaseTypeScheduledTaskOptions) {
    this.logger = options.logger;
    this.mcaComponentsStore = options.mcaComponentsStore;
    this.config = options.config;
  }

  static create(options: McaBaseTypeScheduledTaskOptions) {
    return new McaBaseTypeScheduledTask(options);
  }

  async runAsync() {
    const listBaseTypesBaseUrl = this.config.getString(
      'mcaComponents.baseTypes.listBaseUrl',
    );
    this.logger.info(
      `Scheduled task: get basetypes from ${listBaseTypesBaseUrl}`,
    );

    try {
      let response: Response;
      try {
        response = await fetch(listBaseTypesBaseUrl);
      } catch (error) {
        throw new ServiceUnavailableError(
          'Failed to fetch BaseTypes HTML',
          error,
        );
      }
      if (!response.ok) {
        throw new ServiceUnavailableError(
          `Failed to fetch BaseTypes HTML: ${response.status} ${response.statusText}`,
        );
      }

      const htmlPage = await response.text();
      this.logger.info('BaseTypes HTML fetched successfully');

      const $ = cheerio.load(htmlPage);
      const baseTypes: Array<{ baseType: string; packageName: string }> = [];

      // Extract all base types first
      $('div.indexContainer li').each((_index, element) => {
        const $element = $(element);
        const $link = $element.find('a');
        const url = $link.attr('href');

        if (url) {
          const baseType = $link.text().trim();
          const packageName = ($link.attr('title') ?? 'not found')
            .replace(/^(class in|interface in)\s*/, '')
            .trim();

          baseTypes.push({ baseType, packageName });
        }
      });

      if (baseTypes.length > 0) {
        for (
          let offset = 0;
          offset < baseTypes.length;
          offset += BASE_TYPE_BATCH_SIZE
        ) {
          await Promise.all(
            baseTypes
              .slice(offset, offset + BASE_TYPE_BATCH_SIZE)
              .map(item => this.mcaComponentsStore.addOrUpdateBaseType(item)),
          );
        }
        this.logger.info(`Processed ${baseTypes.length} base types`);
      }
    } catch (error) {
      this.logger.error(
        `Error fetching BaseTypes HTML: ${toError(error).message}`,
      );
    }
  }
}
