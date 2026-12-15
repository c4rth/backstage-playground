import { mockApis, renderInTestApp } from '@backstage/frontend-test-utils';
import { screen, waitFor } from '@testing-library/react';
import { ANNOTATION_API_NAME } from '@internal/plugin-api-platform-common';
import { ApiPlatformBackendClient } from '../../api';
import { apiPlatformBackendApiRef } from '../../plugin';
import { ApiTable } from './ApiTable';

describe('ApiTable type navigation', () => {
  const originalCss = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
  const api = new ApiPlatformBackendClient({
    discoveryApi: mockApis.discovery(),
    fetchApi: mockApis.fetch(),
    translationApi: mockApis.translation(),
  });
  const listApis = jest.spyOn(api, 'listApis');

  beforeAll(() => {
    if (!originalCss) {
      Object.defineProperty(globalThis, 'CSS', {
        configurable: true,
        value: { escape: (value: string) => value },
      });
    }
  });

  afterAll(() => {
    if (!originalCss) {
      Reflect.deleteProperty(globalThis, 'CSS');
    }
    listApis.mockRestore();
  });

  beforeEach(() => {
    sessionStorage.clear();
    listApis.mockReset().mockResolvedValue({
      items: [],
      totalCount: 0,
      offset: 0,
      limit: 20,
      hasMore: false,
    });
  });

  it('uses mca without showing or saving the type selector in mca mode', async () => {
    sessionStorage.setItem('apisTablePageType', 'enterprise');
    renderInTestApp(<ApiTable type="mca" />, {
      apis: [[apiPlatformBackendApiRef, api]],
    });

    await waitFor(() =>
      expect(listApis).toHaveBeenLastCalledWith(
        expect.objectContaining({ apiType: 'mca' }),
      ),
    );
    expect(await screen.findByText(/All MCA APIs/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /API Type/ })).toBeNull();
    expect(sessionStorage.getItem('apisTablePageType')).toBe('enterprise');
  });

  it.each([
    [null, 'all'],
    ['public', 'public'],
  ])('uses the saved filter in stored mode (%s)', async (saved, expected) => {
    if (saved) {
      sessionStorage.setItem('apisTablePageType', saved);
    }
    renderInTestApp(<ApiTable />, {
      apis: [[apiPlatformBackendApiRef, api]],
    });

    await waitFor(() =>
      expect(listApis).toHaveBeenLastCalledWith(
        expect.objectContaining({ apiType: expected }),
      ),
    );
  });

  it.each([
    ['all', '/api-platform/api'],
    ['mca', '/api-platform/mca-api'],
  ] as const)('uses the %s API route for API links', async (type, route) => {
    listApis.mockResolvedValue({
      items: [
        {
          apiVersion: 'backstage.io/v1alpha1',
          kind: 'API',
          metadata: {
            name: 'example',
            annotations: { [ANNOTATION_API_NAME]: 'example' },
          },
          spec: { system: 'example-system' },
        },
      ],
      offset: 0,
      limit: 20,
      totalCount: 1,
      hasMore: false,
    });

    renderInTestApp(<ApiTable type={type} />, {
      apis: [[apiPlatformBackendApiRef, api]],
    });

    expect(
      (await screen.findByRole('link', { name: 'example' })).getAttribute('href'),
    ).toBe(`${route}/example-system/example`);
  });
});
