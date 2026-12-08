import {
  createTranslationRef,
  TranslationFunction,
} from '@backstage/frontend-plugin-api';

export const healthDashboardMetadata = {
  title: 'Health Dashboards',
  v1Title: 'Health Dashboard V1',
  v2Title: 'Health Dashboard V2',
  mockDescription:
    'Enable the mock health dashboard endpoint for testing purposes',
} as const;

export const healthDashboardTranslationRef = createTranslationRef({
  id: 'plugin.health-dashboards',
  messages: {
    dashboardV1Page: {
      title: 'Health Dashboard v1',
      description:
        'View the health dashboard for applications deployed in k8s. This screen displays each application and the health status reported for each environment.',
      statusDescription:
        'The health status reflects the response returned by the applications, helping you quickly identify which services are healthy and which require attention.',
      applicationColumn: 'Application',
      legend: {
        label: 'Status color legend',
        title: 'Health Status',
        move: 'Move health status legend by dragging or using arrow keys',
        ok: 'OK',
        accepted: 'KO SL7',
        notFound: 'Not Found',
        unavailable: 'Unavailable',
        error: 'Error',
        other: 'other',
        item: '{{label}} ({{status}})',
      },
      details: {
        title: '{{application}} - {{environment}}',
        showHealth: 'Show {{environment}} health details for {{application}}',
      },
      errors: {
        render: 'Failed to render Health data',
      },
    },
    dashboardV2Page: {
      title: 'Health Dashboard v2',
      description:
        'View application health by platform component and environment.',
      statusDescription:
        'Application rectangles summarize health by environment: Red means at least one probe is red, Green means all probes are green, and Gray means the status is unknown. Select a component status dot to view its probe details.',
      filters: {
        applications: 'Applications',
        applicationLabel: 'Application',
        showPtp: 'Show PTP',
        allApplications: 'All',
      },
      columns: {
        application: 'Application',
        component: 'Component',
      },
      summary: {
        toggle: 'Toggle components for {{application}}',
        status: {
          GREEN: 'Green',
          RED: 'Red',
          UNKNOWN: 'Unknown',
        },
      },
      details: {
        title: '{{application}} - {{component}} - {{environment}}',
        showHealth:
          'Show {{environment}} health details for {{application}} - {{component}}',
      },
      errors: {
        load: 'Failed to load Health data',
        unknown: 'Unknown error',
      },
    },
    dashboardCommon: {
      emptyState: 'No health data found.',
      sourceError: 'Failed to get {{source}} health data',
    },
    refreshControls: {
      button: 'Refresh',
      intervalLabel: 'Auto-refresh interval',
      off: 'Off',
      fiveSeconds: '5s',
      tenSeconds: '10s',
      thirtySeconds: '30s',
      oneMinute: '1m',
      fiveMinutes: '5m',
    },
    healthDetails: {
      close: 'Close health details',
    },
    api: {
      errors: {
        noV1Endpoints: 'No v1 probe endpoints configured',
        noV2Endpoints: 'No v2 probe endpoints configured',
        http: 'HTTP {{status}}: Failed to fetch health data - {{error}}',
        invalidResponse: 'Invalid response: expected health data object',
        fetch: 'Failed to get health data: {{error}}',
        unknown: 'Unknown error',
      },
    },
  },
});

export type HealthDashboardTranslator = TranslationFunction<
  typeof healthDashboardTranslationRef.T
>;
