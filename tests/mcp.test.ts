import { describe, it, expect } from 'vitest';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createServer } from '../src/mcp.js';
import { Logger } from '../src/logger.js';
import { MonitoringService } from '../src/monitoring.js';
import { fixture, json, message, tokenResponse } from './helpers.js';
import { readMcpResponse } from './transport-helpers.js';
const headers = {
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
  'MCP-Protocol-Version': '2025-03-26',
};
describe('MCP protocol registration and validation', () => {
  it('lists exactly the eight read-only tools', async () => {
    const { client } = fixture();
    const handler = createMcpHandler(
      () => createServer(new MonitoringService(client)),
      { responseMode: 'json' },
    );
    try {
      const response = await handler.fetch(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/list',
            params: {},
          }),
        }),
      );
      const body = (await readMcpResponse(response)) as {
        result: {
          tools: { name: string; annotations: { readOnlyHint: boolean } }[];
        };
      };
      expect(body.result.tools.map((t) => t.name).sort()).toEqual(
        [
          'analyze_failure',
          'get_error_details',
          'get_failed_messages',
          'get_iflow_status',
          'get_message_details',
          'get_recent_failures',
          'search_messages',
          'summarize_integration_health',
        ].sort(),
      );
      expect(body.result.tools.every((t) => t.annotations.readOnlyHint)).toBe(
        true,
      );
    } finally {
      await handler.close();
    }
  });
  it('rejects a caller limit above the maximum before any SAP request', async () => {
    const { client, fetcher } = fixture();
    const handler = createMcpHandler(
      () => createServer(new MonitoringService(client)),
      { responseMode: 'json' },
    );
    try {
      const response = await handler.fetch(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'search_messages', arguments: { limit: 501 } },
          }),
        }),
      );
      const body = (await readMcpResponse(response)) as {
        error?: unknown;
        result?: { isError?: boolean };
      };
      expect(Boolean(body.error) || body.result?.isError).toBe(true);
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      await handler.close();
    }
  });
  async function callTool(
    service: MonitoringService,
    name: string,
    args: Record<string, unknown>,
  ) {
    const handler = createMcpHandler(
      () => createServer(service, new Logger('silent')),
      {
        responseMode: 'json',
      },
    );
    try {
      const response = await handler.fetch(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name, arguments: args },
          }),
        }),
      );
      return (
        (await readMcpResponse(response)) as {
          result: {
            isError?: boolean;
            content: { text: string }[];
            structuredContent?: Record<string, unknown>;
          };
        }
      ).result;
    } finally {
      await handler.close();
    }
  }
  it('returns structured analysis from analyze_failure', async () => {
    const { client, fetcher } = fixture();
    fetcher
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(json({ d: message() }))
      .mockResolvedValueOnce(new Response('HTTP status 503 from receiver'))
      .mockResolvedValueOnce(json({ d: { Status: 'STARTED' } }));
    const result = await callTool(
      new MonitoringService(client),
      'analyze_failure',
      { messageId: 'ABC123' },
    );
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      errorCategory: { category: 'HTTP_5XX' },
      runtimeStatus: { status: 'STARTED' },
    });
    expect(JSON.parse(result.content[0]!.text)).toEqual(
      result.structuredContent,
    );
  });
  it('classifies error details through get_error_details', async () => {
    const { client, fetcher } = fixture();
    fetcher
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(new Response('PKIX path building failed'));
    const result = await callTool(
      new MonitoringService(client),
      'get_error_details',
      { messageId: 'ABC123' },
    );
    expect(result.structuredContent).toMatchObject({
      supported: true,
      classification: { category: 'CERTIFICATE' },
    });
  });
  it('returns a normalized tool error for SAP failures', async () => {
    const { client, fetcher } = fixture();
    fetcher
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(json({}, 403));
    const result = await callTool(
      new MonitoringService(client),
      'get_message_details',
      { messageId: 'ABC123' },
    );
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      code: 'AUTHORIZATION',
      status: 403,
    });
  });
  it('hides unexpected internal error messages', async () => {
    const { client } = fixture();
    const service = new MonitoringService(client);
    service.analyze = () => Promise.reject(new Error('internal detail secret'));
    const result = await callTool(service, 'analyze_failure', {
      messageId: 'ABC123',
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).not.toContain('secret');
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      code: 'TOOL_ERROR',
    });
  });
  it('reports unsupported package filtering as a tool error', async () => {
    const { client, fetcher } = fixture();
    const result = await callTool(
      new MonitoringService(client),
      'get_failed_messages',
      { package: 'PKG' },
    );
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('UNSUPPORTED_FILTER');
    expect(fetcher).not.toHaveBeenCalled();
  });
});
