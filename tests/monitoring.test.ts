import { describe, it, expect } from 'vitest';
import { MonitoringService } from '../src/monitoring.js';
import { fixture, json, message, tokenResponse } from './helpers.js';
const countUnsupported = () => json({}, 404);
const count = (n: number) => new Response(String(n));
describe('monitoring calculations', () => {
  it('calculates deterministic health statistics and sorts failure counts', async () => {
    const { client, fetcher } = fixture();
    fetcher
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(countUnsupported())
      .mockResolvedValueOnce(
        json({
          d: {
            results: [
              message('A', 'COMPLETED'),
              message('B', 'FAILED', 'Z'),
              message('C', 'FAILED', 'Z'),
              message('D', 'PROCESSING'),
            ],
          },
        }),
      );
    const result = await new MonitoringService(client, () =>
      Date.parse('2026-01-02T00:00:00Z'),
    ).health({});
    expect(result).toMatchObject({
      totalMessages: 4,
      completed: 1,
      failed: 2,
      processing: 1,
      successPercentage: 25,
      failurePercentage: 50,
      scope: 'complete_window',
      countSource: 'sample',
      startTime: '2026-01-01T00:00:00.000Z',
    });
    expect(result.integrationsWithMostFailures).toEqual([
      { integrationFlow: 'Z', failed: 2 },
    ]);
  });
  it('returns finite percentages for no messages', async () => {
    const { client, fetcher } = fixture();
    fetcher
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(countUnsupported())
      .mockResolvedValueOnce(json({ d: { results: [] } }));
    expect(await new MonitoringService(client).health({})).toMatchObject({
      totalMessages: 0,
      successPercentage: 0,
      failurePercentage: 0,
    });
  });
  it('marks capped statistics as a sample', async () => {
    const { client, fetcher } = fixture();
    fetcher
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(countUnsupported())
      .mockResolvedValueOnce(
        json({
          d: {
            results: Array.from({ length: 500 }, (_, i) => message(String(i))),
            __next: 'MessageProcessingLogs?$skip=500',
          },
        }),
      );
    expect(await new MonitoringService(client).health({})).toMatchObject({
      truncated: true,
      scope: 'bounded_sample',
      countSource: 'sample',
    });
  });
  it('uses exact OData counts and ranks failures from failed messages only', async () => {
    const { client, fetcher } = fixture();
    fetcher
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(count(12000))
      .mockResolvedValueOnce(count(11000))
      .mockResolvedValueOnce(count(900))
      .mockResolvedValueOnce(count(50))
      .mockResolvedValueOnce(
        json({
          d: {
            results: [
              message('A', 'FAILED', 'Y'),
              message('B', 'FAILED', 'Z'),
              message('C', 'FAILED', 'Z'),
            ],
          },
        }),
      );
    const result = await new MonitoringService(client, () =>
      Date.parse('2026-01-02T00:00:00Z'),
    ).health({});
    expect(result).toMatchObject({
      totalMessages: 12000,
      completed: 11000,
      failed: 900,
      processing: 50,
      other: 50,
      countSource: 'odata_count',
      truncated: false,
      scope: 'complete_window',
      failureRankingScope: 'complete_window',
    });
    expect(result.failurePercentage).toBeCloseTo(7.5);
    expect(result.integrationsWithMostFailures).toEqual([
      { integrationFlow: 'Z', failed: 2 },
      { integrationFlow: 'Y', failed: 1 },
    ]);
    const countUrl = fetcher.mock.calls[1]![0] as URL;
    expect(countUrl.pathname).toBe('/api/v1/MessageProcessingLogs/$count');
    expect(countUrl.searchParams.get('$filter')).toContain(
      "LogStart ge datetime'2026-01-01T00:00:00.000'",
    );
    expect(
      (fetcher.mock.calls[3]![0] as URL).searchParams.get('$filter'),
    ).toContain("Status eq 'FAILED'");
    const rankingUrl = fetcher.mock.calls[5]![0] as URL;
    expect(rankingUrl.searchParams.get('$filter')).toContain(
      "Status eq 'FAILED'",
    );
  });
  it('never reports a negative other count when counts move between requests', async () => {
    const { client, fetcher } = fixture();
    fetcher
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(count(10))
      .mockResolvedValueOnce(count(9))
      .mockResolvedValueOnce(count(3))
      .mockResolvedValueOnce(count(0))
      .mockResolvedValueOnce(json({ d: { results: [] } }));
    expect(await new MonitoringService(client).health({})).toMatchObject({
      other: 0,
    });
  });
  it('analyzes a failure with classification and runtime status', async () => {
    const { client, fetcher } = fixture();
    fetcher
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(json({ d: message() }))
      .mockResolvedValueOnce(
        new Response('java.net.SocketTimeoutException: Read timed out'),
      )
      .mockResolvedValueOnce(json({ d: { Status: 'STARTED' } }));
    const result = await new MonitoringService(client).analyze('ABC123');
    expect(result).toMatchObject({
      integrationFlow: 'SALESFORCE_TO_S4',
      errorCategory: { category: 'TIMEOUT' },
      runtimeStatus: { supported: true, status: 'STARTED' },
      correlationIdentifier: 'correlation-1',
      endpointAdapterMetadata: { supported: false },
    });
    expect(result.suggestedInvestigationAreas.length).toBeGreaterThan(0);
  });
  it('analyzes a failure when diagnostics and runtime status are unavailable', async () => {
    const { client, fetcher } = fixture();
    fetcher
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(json({ d: message() }))
      .mockResolvedValueOnce(json({}, 404))
      .mockResolvedValueOnce(json({}, 404));
    expect(await new MonitoringService(client).analyze('ABC123')).toMatchObject(
      {
        errorCategory: { category: 'UNKNOWN' },
        sanitizedErrorText: undefined,
        runtimeStatus: { supported: false },
      },
    );
  });
  it('rejects unsupported package filtering', () => {
    const { client } = fixture();
    expect(() =>
      new MonitoringService(client).failed({ limit: 5, package: 'PACKAGE' }),
    ).toThrow(/not supported/);
  });
  it('computes a recent UTC window', async () => {
    const { client, fetcher } = fixture();
    fetcher
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(json({ d: { results: [] } }));
    await new MonitoringService(client, () =>
      Date.parse('2026-01-02T00:00:00Z'),
    ).recent(60, 'FLOW', 10);
    expect(
      (fetcher.mock.calls[1]![0] as URL).searchParams.get('$filter'),
    ).toContain('2026-01-01T23:00:00.000');
  });
});
