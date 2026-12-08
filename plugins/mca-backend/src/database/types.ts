import {
  McaBaseType,
  McaBaseTypeListResult,
  McaComponent,
  McaComponentListResult,
  McaComponentType,
  McaVersions,
} from '@internal/plugin-mca-common';
import {
  McaBaseTypeOrderByOptions,
  McaComponentOrderByOptions,
} from '../services/types';

export const MCA_COMPONENT_SYNC_BATCH_SIZE = 100;

export interface McaComponentStore {
  getMcaComponent(component: string): Promise<McaComponent | undefined>;
  getMcaComponents(
    limit: number,
    offset: number,
    type: McaComponentType,
    orderBy?: McaComponentOrderByOptions,
    search?: string,
  ): Promise<McaComponentListResult>;
  getMcaComponentsCount(type: McaComponentType): Promise<number>;
  getMcaVersions(): Promise<McaVersions | undefined>;
  getMcaBaseTypes(
    limit: number,
    offset: number,
    orderBy?: McaBaseTypeOrderByOptions,
    search?: string,
  ): Promise<McaBaseTypeListResult>;
  getMcaBaseTypesCount(): Promise<number>;
  getMcaBaseType(baseTypeName: string): Promise<McaBaseType | undefined>;

  addOrUpdateMcaVersions(mcaVersions: McaVersions): Promise<void>;
  addOrUpdateMcaComponent(mcaComponent: McaComponent): Promise<void>;
  addOrUpdateBaseType(baseType: McaBaseType): Promise<void>;

  beginMcaComponentSync(): Promise<string>;
  stageMcaComponents(token: string, components: McaComponent[]): Promise<void>;
  discardMcaComponentSync(token: string): Promise<void>;
  syncMcaComponents(snapshot: {
    token: string;
    versions: McaVersions;
    lastModified?: Date;
  }): Promise<number>;

  setLastModifiedDate(date: Date): Promise<void>;
  getLastModifiedDate(): Promise<Date | undefined>;
}
