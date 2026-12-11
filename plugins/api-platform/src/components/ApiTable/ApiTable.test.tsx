import { mockApis, renderInTestApp } from '@backstage/frontend-test-utils';
import { fireEvent, screen, waitFor } from '@testing-library/react';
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

  it('starts with mca even when another type is saved, and allows changing it', async () => {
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

    fireEvent.click(screen.getByRole('button', { name: /API Type/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Public' }));
    await waitFor(() =>
      expect(listApis).toHaveBeenLastCalledWith(
        expect.objectContaining({ apiType: 'public' }),
      ),
    );

    expect(sessionStorage.getItem('apisTablePageType')).toBe('public');
  });

  it.each([
    [null, 'all'],
    ['public', 'public'],
  ])('uses the saved filter in stored mode (%s)', async (saved, expected) => {
    if (saved) {
      sessionStorage.setItem('apisTablePageType', saved);
    }
    renderInTestApp(<ApiTable type="stored" />, {
      apis: [[apiPlatformBackendApiRef, api]],
    });

    await waitFor(() =>
      expect(listApis).toHaveBeenLastCalledWith(
        expect.objectContaining({ apiType: expected }),
      ),
    );
  });
});
