import {
  coreServices,
  createServiceFactory,
  createServiceRef,
  LoggerService,
  readSchedulerServiceTaskScheduleDefinitionFromConfig,
  SchedulerService,
} from '@backstage/backend-plugin-api';
import {
  McaBaseTypeListRequest,
  McaComponentListRequest,
  McaJavadocAsset,
  McaService,
} from './types';
import { McaComponentStore, mcaComponentStoreServiceRef } from '../database';
import {
  McaBaseType,
  McaBaseTypeListResult,
  McaComponent,
  McaComponentListResult,
  McaComponentType,
  McaVersions,
} from '@internal/plugin-mca-common';
import { Config } from '@backstage/config';
import { McaOperationScheduledTask, McaBaseTypeScheduledTask } from '../task';
import {
  getMcaBaseTypeJavadoc,
  getMcaBaseTypeJavadocAsset,
  getParsedMcaBaseTypeJavadoc,
} from './javadoc';
import { ParsedJavadoc } from './parseJavadoc';
import { getMcaXmlData } from './osml';
import { XMLParser } from 'fast-xml-parser';
import {
  CustomErrorBase,
  NotFoundError,
  ServiceUnavailableError,
  toError,
} from '@backstage/errors';

export interface McaServiceOptions {
  logger: LoggerService;
  mcaComponentsStore: McaComponentStore;
  scheduler: SchedulerService;
  config: Config;
}

const DEFAULT_MCA_VERSIONS: McaVersions = {
  p1Version: 'P+1',
  p2Version: 'P+2',
  p3Version: 'P+3',
  p4Version: 'P+4',
};

export class McaComponentService implements McaService {
  private readonly logger: LoggerService;
  private readonly mcaComponentsStore: McaComponentStore;
  private readonly baseTypesUrl: string;
  private readonly appBaseUrl: string;
  private readonly operationsUrl: string;

  constructor(options: McaServiceOptions) {
    this.logger = options.logger;
    this.mcaComponentsStore = options.mcaComponentsStore;
    this.baseTypesUrl = options.config.getString(
      'mcaComponents.baseTypes.baseUrl',
    );
    this.appBaseUrl = options.config
      .getString('app.baseUrl')
      .replace(/\/$/, '');
    this.operationsUrl = options.config.getString(
      'mcaComponents.operations.baseUrl',
    );
    this.logger.info('Initializing McaService');
    this.createScheduledTask(
      options.config,
      options.logger,
      options.mcaComponentsStore,
      options.scheduler,
    );
  }

  async createScheduledTask(
    config: Config,
    logger: LoggerService,
    mcaComponentsStore: McaComponentStore,
    scheduler: SchedulerService,
  ) {
    const operationsTaskEnabled =
      config.getOptionalBoolean('mcaComponents.operations.scheduleEnabled') ??
      true;

    if (!operationsTaskEnabled) {
      logger.info('Operations processing is disabled in the configuration');
    } else {
      const scheduleOperations =
        readSchedulerServiceTaskScheduleDefinitionFromConfig(
          config.getConfig('mcaComponents.operations.schedule'),
        );
      await scheduler.scheduleTask({
        ...scheduleOperations,
        id: 'update-all-operations-csv',
        fn: async () => {
          await McaOperationScheduledTask.create({
            logger,
            mcaComponentsStore,
            config,
          }).runAsync();
        },
      });
    }

    const baseTypesTaskEnabled =
      config.getOptionalBoolean('mcaComponents.baseTypes.scheduleEnabled') ??
      true;

    if (!baseTypesTaskEnabled) {
      logger.info('BaseTypes processing is disabled in the configuration');
    } else {
      const scheduleBaseTypes =
        readSchedulerServiceTaskScheduleDefinitionFromConfig(
          config.getConfig('mcaComponents.baseTypes.schedule'),
        );
      await scheduler.scheduleTask({
        ...scheduleBaseTypes,
        id: 'update-basetypes',
        fn: async () => {
          await McaBaseTypeScheduledTask.create({
            logger,
            mcaComponentsStore,
            config,
          }).runAsync();
        },
      });
    }
  }

  async getMcaComponentsCount(request: {
    type: McaComponentType;
  }): Promise<number> {
    const count = await this.mcaComponentsStore.getMcaComponentsCount(
      request.type,
    );
    return count ?? 0;
  }

  async listMcaComponents(
    request: McaComponentListRequest,
  ): Promise<McaComponentListResult> {
    const offset = request.offset ?? 0;
    const limit = request.limit ?? 20;
    return await this.mcaComponentsStore.getMcaComponents(
      offset,
      limit,
      request.type,
      request.orderBy,
      request.search,
    );
  }

  async getMcaComponent(request: {
    component: string;
  }): Promise<McaComponent | undefined> {
    return this.mcaComponentsStore.getMcaComponent(request.component);
  }

  async getMcaComponentDefinition(request: {
    component: string;
    refP: string;
  }): Promise<string | undefined> {
    return getMcaXmlData(this.operationsUrl, request.component, request.refP);
  }

  async getMcaVersions(): Promise<McaVersions> {
    const versions = await this.mcaComponentsStore.getMcaVersions();
    return versions ?? DEFAULT_MCA_VERSIONS;
  }

  async listMcaBaseTypes(
    request: McaBaseTypeListRequest,
  ): Promise<McaBaseTypeListResult> {
    const offset = request.offset ?? 0;
    const limit = request.limit ?? 20;
    return this.mcaComponentsStore.getMcaBaseTypes(
      offset,
      limit,
      request.orderBy,
      request.search,
    );
  }

  async getMcaBaseTypesCount(): Promise<number> {
    return (await this.mcaComponentsStore.getMcaBaseTypesCount()) ?? 0;
  }

  async getMcaBaseType(request: {
    baseType: string;
  }): Promise<McaBaseType | undefined> {
    return this.mcaComponentsStore.getMcaBaseType(request.baseType);
  }

  async getMcaBaseTypeJavadoc(request: {
    baseType: string;
    packageName: string;
  }): Promise<string> {
    return getMcaBaseTypeJavadoc(request, this.baseTypesUrl, this.appBaseUrl);
  }

  async getMcaBaseTypeJavadocAsset(request: {
    path: string;
  }): Promise<McaJavadocAsset> {
    return getMcaBaseTypeJavadocAsset(request, this.baseTypesUrl);
  }

  async getParsedMcaBaseTypeJavadoc(request: {
    baseType: string;
    packageName: string;
  }): Promise<ParsedJavadoc> {
    return getParsedMcaBaseTypeJavadoc(
      request,
      this.baseTypesUrl,
      this.appBaseUrl,
    );
  }

  async getLastModifiedDate(): Promise<Date | undefined> {
    return this.mcaComponentsStore.getLastModifiedDate();
  }

  async getParsedMcaComponentDefinition(request: {
    component: string;
    refP: string;
  }): Promise<{ result?: unknown; error?: Error }> {
    try {
      const definition = await this.getMcaComponentDefinition(request);
      if (!definition) {
        throw new NotFoundError(
          `Component definition for ${request.component} not found`,
        );
      }
      const xmlParser = new XMLParser({
        ignoreAttributes: false,
        attributeNamePrefix: '',
        allowBooleanAttributes: true,
        trimValues: true,
        transformTagName: tagName => {
          if (tagName === 'constructor') {
            return '_constructor';
          }
          return tagName;
        },
      });
      const parsedDefinition = xmlParser.parse(definition);
      let output;
      if (
        !parsedDefinition ||
        (!parsedDefinition.OPERATION && !parsedDefinition.element)
      ) {
        throw new ServiceUnavailableError(
          `Failed to parse component definition for ${request.component} - not an operation nor an element`,
        );
      }
      if (parsedDefinition.OPERATION) {
        const operation =
          parsedDefinition.OPERATION.SPECIFICATION?.OperationAnalyse;
        if (!operation) {
          throw new ServiceUnavailableError(
            `Invalid operation specification for ${request.component}`,
          );
        }
        output = operation;
      } else {
        if (!parsedDefinition.element.fields) {
          throw new ServiceUnavailableError(
            `Invalid element specification for ${request.component}`,
          );
        }
        output = parsedDefinition.element.fields;
      }
      return { result: output };
    } catch (error) {
      return {
        error:
          error instanceof CustomErrorBase
            ? error
            : new ServiceUnavailableError(
                `Failed to parse component definition for ${request.component}`,
                toError(error),
              ),
      };
    }
  }
}

export const mcaComponentServiceRef = createServiceRef<McaService>({
  id: 'mca.component.service',
  defaultFactory: async service =>
    createServiceFactory({
      service,
      deps: {
        logger: coreServices.logger,
        mcaComponentsStore: mcaComponentStoreServiceRef,
        config: coreServices.rootConfig,
        scheduler: coreServices.scheduler,
      },
      async factory({ logger, mcaComponentsStore, config, scheduler }) {
        const mcaComponentService = new McaComponentService({
          logger,
          mcaComponentsStore,
          config,
          scheduler,
        });
        return mcaComponentService;
      },
    }),
});
