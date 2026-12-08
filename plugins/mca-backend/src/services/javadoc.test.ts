import * as cheerio from 'cheerio';
import {
  InputError,
  NotFoundError,
  ServiceUnavailableError,
} from '@backstage/errors';
import { getMcaBaseTypeJavadoc, getParsedMcaBaseTypeJavadoc } from './javadoc';
import { parseJavadoc } from './parseJavadoc';

jest.mock('cheerio', () => {
  const actual = jest.requireActual<typeof import('cheerio')>('cheerio');
  return { ...actual, load: jest.fn(actual.load) };
});

const realLoad = jest.requireActual<typeof import('cheerio')>('cheerio').load;
const baseTypesUrl = 'https://javadoc.example.com/javadoc';
const appBaseUrl = 'https://backstage.example.com';
const request = {
  baseType: 'Example',
  packageName: 'dexia.opmk.basetypes.demo',
};
const source = `
  <html><head><title>Example documentation</title>
    <link rel="stylesheet" href="../../../../stylesheet.css">
    <script src="../../../../script.js"></script>
  </head><body>
    <div class="topNav">Top navigation</div>
    <div class="header"><h1 class="title">Class Example</h1></div>
    <section class="class-description">
      <div class="type-signature">public class Example&lt;T&gt;</div>
      <div class="block"><p>Example &amp; <a href="Related.html">Related</a>.</p>
        <div class="navList">Hidden navigation</div>
        <img src="diagram.png">
      </div>
      <dl><dt>Since:</dt><dd>1.0</dd></dl>
    </section>
    <section class="method-details"><section class="detail">
      <h3>run</h3><div class="member-signature">public void run()</div>
      <div class="block">Run <a href="Related.html">Related</a>.<br>Never null.</div>
      <dl><dt>See Also:</dt><dd>Related</dd></dl>
    </section></section>
  </body></html>
`;

describe('shared Javadoc document handling', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(cheerio.load).mockImplementation(realLoad);
    jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response(source));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('fetches and parses once without serializing an intermediate document for MCP', async () => {
    const serialize = jest.fn(() => {
      throw new Error('Document must not be serialized');
    });
    jest.mocked(cheerio.load).mockImplementation((...args) => {
      const document = realLoad(...args);
      jest.spyOn(document, 'html').mockImplementation(serialize);
      return document;
    });

    const result = await getParsedMcaBaseTypeJavadoc(
      request,
      baseTypesUrl,
      appBaseUrl,
    );

    expect(cheerio.load).toHaveBeenCalledTimes(1);
    expect(serialize).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      new URL(`${baseTypesUrl}/dexia/opmk/basetypes/demo/Example.html`),
    );
    expect(result).toMatchObject({
      title: 'Class Example',
      signature: 'public class Example<T>',
      description: 'Example & Related.',
      tags: [{ label: 'Since', values: ['1.0'] }],
      methods: [
        {
          name: 'run',
          signature: 'public void run()',
          description: 'Run Related.\nNever null.',
          tags: [{ label: 'See Also', values: ['Related'] }],
        },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(
      /navigation|postMessage|stylesheet|script\.js/,
    );
  });

  it('preserves UI HTML and returns the same data as parsing the rendered HTML', async () => {
    const html = await getMcaBaseTypeJavadoc(request, baseTypesUrl, appBaseUrl);
    const legacy = parseJavadoc(html);
    const result = await getParsedMcaBaseTypeJavadoc(
      request,
      baseTypesUrl,
      appBaseUrl,
    );

    expect(result).toEqual(legacy);
    expect(html).toContain('mca-basetype-navigation');
    expect(html).toContain(`href="${appBaseUrl}/mca/basetypes/Related"`);
    expect(html).toContain(
      '/api/mca/basetypes/javadoc/assets?path=stylesheet.css',
    );
    expect(html).toContain('data-mca-basetype="Related"');
    expect(html).not.toContain('<title>');
    expect(html).not.toContain('Top navigation');
    expect(html).not.toContain('Hidden navigation');
  });

  it('preserves fetch, response, and invalid-document errors in the structured path', async () => {
    jest.mocked(fetch).mockRejectedValueOnce(new Error('network unavailable'));
    await expect(
      getParsedMcaBaseTypeJavadoc(request, baseTypesUrl, appBaseUrl),
    ).rejects.toThrow('Failed to fetch Javadoc');
    jest
      .mocked(fetch)
      .mockResolvedValueOnce(new Response('missing', { status: 404 }));
    await expect(
      getParsedMcaBaseTypeJavadoc(request, baseTypesUrl, appBaseUrl),
    ).rejects.toBeInstanceOf(NotFoundError);
    jest
      .mocked(fetch)
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
    await expect(
      getParsedMcaBaseTypeJavadoc(request, baseTypesUrl, appBaseUrl),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
    const unreadable = new Response(source);
    jest
      .spyOn(unreadable, 'text')
      .mockRejectedValueOnce(new Error('body interrupted'));
    jest.mocked(fetch).mockResolvedValueOnce(unreadable);
    await expect(
      getParsedMcaBaseTypeJavadoc(request, baseTypesUrl, appBaseUrl),
    ).rejects.toThrow('Failed to read Javadoc response');
    jest
      .mocked(fetch)
      .mockResolvedValueOnce(new Response('<body>Not found</body>'));
    await expect(
      getParsedMcaBaseTypeJavadoc(request, baseTypesUrl, appBaseUrl),
    ).rejects.toThrow('Invalid Javadoc: class declaration not found');
  });

  it('validates the structured Javadoc path before fetching or parsing', async () => {
    await expect(
      getParsedMcaBaseTypeJavadoc(
        { ...request, baseType: '../Example' },
        baseTypesUrl,
        appBaseUrl,
      ),
    ).rejects.toBeInstanceOf(InputError);
    expect(fetch).not.toHaveBeenCalled();
    expect(cheerio.load).not.toHaveBeenCalled();
  });
});
