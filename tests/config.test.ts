import { describe, it, expect } from 'vitest';
import { loadConfig } from '../src/config.js';

const base = {
  SAP_BASE_URL: 'https://tenant.example.test',
  SAP_TOKEN_URL: 'https://auth.example.test/oauth/token',
  SAP_CLIENT_ID: 'test-client',
  SAP_CLIENT_SECRET: 'test-secret',
};
describe('configuration', () => {
  it('derives default allowed hosts from the default port', () => {
    expect(loadConfig(base).MCP_ALLOWED_HOSTS).toBe(
      'localhost:3000,127.0.0.1:3000',
    );
  });
  it('derives default allowed hosts from a custom MCP_PORT', () => {
    expect(loadConfig({ ...base, MCP_PORT: '3999' }).MCP_ALLOWED_HOSTS).toBe(
      'localhost:3999,127.0.0.1:3999',
    );
  });
  it('treats an empty MCP_ALLOWED_HOSTS as unset', () => {
    expect(
      loadConfig({ ...base, MCP_PORT: '8080', MCP_ALLOWED_HOSTS: ' ' })
        .MCP_ALLOWED_HOSTS,
    ).toBe('localhost:8080,127.0.0.1:8080');
  });
  it('keeps an explicit MCP_ALLOWED_HOSTS unchanged', () => {
    expect(
      loadConfig({
        ...base,
        MCP_PORT: '3999',
        MCP_ALLOWED_HOSTS: 'mcp.example.test',
      }).MCP_ALLOWED_HOSTS,
    ).toBe('mcp.example.test');
  });
  it('requires a strong token for non-loopback binds', () => {
    expect(() => loadConfig({ ...base, MCP_HOST: '0.0.0.0' })).toThrow(
      /MCP_HTTP_TOKEN/,
    );
    expect(
      loadConfig({
        ...base,
        MCP_HOST: '0.0.0.0',
        MCP_HTTP_TOKEN: 'x'.repeat(32),
      }).MCP_HOST,
    ).toBe('0.0.0.0');
  });
  it('rejects non-HTTPS SAP URLs', () => {
    expect(() =>
      loadConfig({ ...base, SAP_BASE_URL: 'http://tenant.example.test' }),
    ).toThrow(/HTTPS/);
  });
});
