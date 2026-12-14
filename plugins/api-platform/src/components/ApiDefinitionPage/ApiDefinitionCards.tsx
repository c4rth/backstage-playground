import { CodeSnippet, CopyTextButton } from '@backstage/core-components';
import { useTranslationRef, coreApis } from '@backstage/frontend-plugin-api';
import { apiPlatformTranslationRef } from '../../translation';
import { ApiEntity, Entity } from '@backstage/catalog-model';
import {
  EntityInfoCard,
  EntityRefLink,
  useEntity,
} from '@backstage/plugin-catalog-react';
import { AboutField } from '@backstage/plugin-catalog';
import {
  ANNOTATION_API_NAME,
  ANNOTATION_API_PROJECT,
  ANNOTATION_API_TYPE,
  ANNOTATION_API_VERSION,
  X_OPERATION_ID,
} from '@internal/plugin-api-platform-common';
import { OpenApiDefinitionWidget } from '@internal/plugin-api-swagger-docs';
import { ApiRelationCard } from './ApiRelationCard';
import { useApi } from '@backstage/core-plugin-api';
import { ApiAllRelationsCard } from './ApiAllRelationsCard';
import { ComponentAboutContent } from '../common/ComponentAboutContent';
import { Box, Tab, TabList, TabPanel, Tabs, Link, Flex } from '@backstage/ui';
import {
  ComponentDisplayName,
  LinkComponentDisplayName,
} from '@internal/plugin-components-react';

export const ApiDefinitionSwaggerCard = () => {
  const { entity } = useEntity<ApiEntity>();
  const definition = entity.spec.definition.toString();

  return <OpenApiDefinitionWidget definition={definition} />;
};

export const ApiDefinitionRawCard = () => {
  const { entity } = useEntity<ApiEntity>();
  const definition = entity.spec.definition.toString();

  return <CodeSnippet text={definition} language="yaml" showCopyCodeButton />;
};

export const ApiDefinitionServicesCard = () => {
  const { t } = useTranslationRef(apiPlatformTranslationRef);
  const { entity } = useEntity<ApiEntity>();
  const apiVersion =
    entity.metadata.annotations?.[ANNOTATION_API_VERSION]?.toString();

  return (
    <Tabs key="tabs-services" defaultSelectedKey="tab-api-version">
      <TabList>
        <Tab id="tab-api-version">{apiVersion}</Tab>
        <Tab id="tab-api-all-versions">{t('apiDefinition.allVersions')}</Tab>
      </TabList>
      <TabPanel id="tab-api-version">
        <Flex direction="column" gap="4">
          <ApiRelationCard dependency="provider" />
          <ApiRelationCard dependency="consumer" />
        </Flex>
      </TabPanel>
      <TabPanel id="tab-api-all-versions">
        <Flex direction="column" gap="4">
          <ApiAllRelationsCard dependency="provider" />
          <ApiAllRelationsCard dependency="consumer" />
        </Flex>
      </TabPanel>
    </Tabs>
  );
};

export const ApiDefinitionInfoCard = () => {
  const { t } = useTranslationRef(apiPlatformTranslationRef);
  const { entity } = useEntity<ApiEntity>();
  const configApi = useApi(coreApis.config);

  const organization = configApi.getString('apiPlatform.organization');
  const feedName = configApi.getString('apiPlatform.feedName');
  const apiDns = configApi.getString('apiPlatform.dns');
  const groupPrefix = configApi.getString('apiPlatform.groupPrefix');

  const project =
    entity.metadata.annotations?.[ANNOTATION_API_PROJECT]?.toString() ?? '';
  const apiName =
    entity.metadata.annotations?.[ANNOTATION_API_NAME]?.toString() ?? '';
  const apiVersion =
    entity.metadata.annotations?.[ANNOTATION_API_VERSION]?.toString();
  const groupId = `${groupPrefix}.${project}.apis`;
  const artifactId = `${apiName}-openapi`;

  const artifactUrl = `https://dev.azure.com/${organization}/${project}/_artifacts/feed/${feedName}/maven/${groupId}%2F${artifactId}/overview/${apiVersion?.toUpperCase()}`;
  const artifactText = `${groupId}:${artifactId}:${apiVersion}`;
  const platformUrl = `https://${apiDns}/api-resolved/${project}/${apiName}/${apiVersion}`;
  const mockUrl = `https://${apiDns}/api-mock/${project}/${apiName}/${apiVersion}`;

  const mavenXml = `
<dependency>
    <groupId>${groupId}</groupId>
    <artifactId>${artifactId}</artifactId>
    <version>${apiVersion?.replace('-snapshot', '-SNAPSHOT')}</version>
    <type>yaml</type>
</dependency>
`;

  const isMcaApi = entity.metadata.annotations?.[ANNOTATION_API_TYPE] === 'mca';
  const mcaOperations = new Map<string, string>();
  if (isMcaApi) {
    const temp = (entity as Entity).spec?.[X_OPERATION_ID];
    let operationIds: string[] = [];
    if (Array.isArray(temp)) {
      operationIds = temp.filter(
        (value): value is string => typeof value === 'string',
      );
    } else if (typeof temp === 'string') {
      operationIds = [temp];
    }

    for (const operationId of operationIds) {
      mcaOperations.set(
        operationId,
        operationId.startsWith('Operation')
          ? operationId
          : `Operation${operationId}`,
      );
    }
  }
  const isDeadCommonComponents =
    entity.metadata.annotations?.[ANNOTATION_API_NAME] ===
    'common-components' &&
    entity.metadata.annotations?.[ANNOTATION_API_PROJECT] === 'dead';

  return (
    <EntityInfoCard title={t('apiDefinition.about')}>
      <Box mb="4">
        <AboutField label={t('apiDefinition.catalogReference')}>
          <EntityRefLink entityRef={entity!} />
        </AboutField>
      </Box>
      <ComponentAboutContent entity={entity} />
      {!isDeadCommonComponents && (
        <>
          <Box mt="6">
            <AboutField label={t('apiDefinition.artifact')}>
              <LinkComponentDisplayName
                href={artifactUrl}
                text={artifactText}
                type="azdo"
                target="_blank"
                rel="noopener noreferrer"
                regular
              />
            </AboutField>
          </Box>
          <Box mt="6">
            <AboutField label={t('apiDefinition.mavenSnippet')}>
              <CodeSnippet
                text={mavenXml}
                language="xmlDoc"
                showCopyCodeButton
              />
            </AboutField>
          </Box>
          <Box mt="6">
            <AboutField label={t('apiDefinition.platformUrl')}>
              <Flex gap="2" align="center">
                <LinkComponentDisplayName
                  href={platformUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  text={platformUrl}
                  type="url"
                  regular
                />
                <CopyTextButton text={platformUrl} />
              </Flex>
            </AboutField>
          </Box>
          <Box mt="6">
            <AboutField label={t('apiDefinition.mockUrl')}>
              <Flex gap="2" align="center">
                <LinkComponentDisplayName
                  href={mockUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  text={mockUrl}
                  type="url"
                  regular
                />
                <CopyTextButton text={mockUrl} />
              </Flex>
            </AboutField>
          </Box>
        </>
      )}
      {isMcaApi && (
        <Box mt="6">
          <AboutField label={t('apiDefinition.mcaOperation')}>
            <Flex gap="2" direction="column" mt="4">
              {[...mcaOperations].map(([operationId, operationName]) => (
                <LinkComponentDisplayName
                  href={`/mca/components/${operationName}`}
                  text={operationId}
                  type="api"
                />
              ))}
            </Flex>
          </AboutField>
        </Box>
      )}
      {isDeadCommonComponents && (
        <Box mt="6">
          <AboutField label={t('apiDefinition.platformUrl')}>
            <Link
              href={`https://${apiDns}/api-domains/common/${apiName}/${apiVersion}`}
              weight="bold"
              color="info"
              target="_blank"
              rel="noopener noreferrer"
              standalone
            >
              <ComponentDisplayName
                text={`https://${apiDns}/api-domains/common/${apiName}/${apiVersion}`}
                type="url"
              />
            </Link>
          </AboutField>
        </Box>
      )}
    </EntityInfoCard>
  );
};
