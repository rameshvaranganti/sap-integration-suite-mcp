import { categorize, investigationAreas } from './diagnostics.js';
import { IntegrationError } from './errors.js';
import type { SAPIntegrationSuiteClient } from './sap/client.js';
import type { Message, SearchInput } from './sap/adapter.js';

const MAX_MESSAGES = 500;

export class MonitoringService {
  constructor(
    readonly client: SAPIntegrationSuiteClient,
    private readonly now: () => number = Date.now,
  ) {}
  search(input: SearchInput) {
    return this.client.searchMessages(input);
  }
  failed(input: SearchInput & { package?: string }) {
    if (input.package)
      throw new IntegrationError(
        'UNSUPPORTED_FILTER',
        'Package filtering is not supported by the MessageProcessingLogs adapter',
      );
    return this.search({ ...input, status: 'FAILED' });
  }
  recent(minutes: number, integrationFlow: string | undefined, limit: number) {
    const end = this.now();
    return this.failed({
      startTime: new Date(end - minutes * 60000).toISOString(),
      endTime: new Date(end).toISOString(),
      integrationFlow,
      limit,
    });
  }
  async health(input: { startTime?: string; endTime?: string }) {
    const endTime = input.endTime ?? new Date(this.now()).toISOString();
    const startTime =
      input.startTime ?? new Date(Date.parse(endTime) - 86400000).toISOString();
    const exact = await this.exactCounts(startTime, endTime);
    if (exact) {
      // Counts are exact; rank failing flows from failed messages only so the
      // ranking is not crowded out by successful traffic.
      const failedSample = await this.search({
        startTime,
        endTime,
        status: 'FAILED',
        limit: MAX_MESSAGES,
      });
      return this.healthResult(startTime, endTime, exact, {
        countSource: 'odata_count',
        truncated: false,
        ranking: failedSample,
      });
    }
    const sample = await this.search({
      startTime,
      endTime,
      limit: MAX_MESSAGES,
    });
    const counts = { completed: 0, failed: 0, processing: 0, other: 0 };
    for (const m of sample.messages) {
      if (m.status === 'COMPLETED') counts.completed++;
      else if (m.status === 'FAILED') counts.failed++;
      else if (m.status === 'PROCESSING') counts.processing++;
      else counts.other++;
    }
    return this.healthResult(
      startTime,
      endTime,
      { total: sample.messages.length, ...counts },
      { countSource: 'sample', truncated: sample.truncated, ranking: sample },
    );
  }
  private async exactCounts(startTime: string, endTime: string) {
    const window = { startTime, endTime };
    const total = await this.client.countMessages(window);
    if (total === undefined) return undefined;
    const by = async (status: 'COMPLETED' | 'FAILED' | 'PROCESSING') =>
      (await this.client.countMessages({ ...window, status })) ?? 0;
    const completed = await by('COMPLETED');
    const failed = await by('FAILED');
    const processing = await by('PROCESSING');
    // Counts are separate requests; clamp in case traffic moved between them.
    const other = Math.max(0, total - completed - failed - processing);
    return { total, completed, failed, processing, other };
  }
  private healthResult(
    startTime: string,
    endTime: string,
    counts: {
      total: number;
      completed: number;
      failed: number;
      processing: number;
      other: number;
    },
    source: {
      countSource: 'odata_count' | 'sample';
      truncated: boolean;
      ranking: { messages: Message[]; truncated: boolean };
    },
  ) {
    const failures = new Map<string, number>();
    for (const m of source.ranking.messages)
      if (m.status === 'FAILED') {
        const flow = m.integrationFlow ?? 'UNKNOWN';
        failures.set(flow, (failures.get(flow) ?? 0) + 1);
      }
    const { total, ...rest } = counts;
    return {
      startTime,
      endTime,
      totalMessages: total,
      ...rest,
      successPercentage: total ? (counts.completed / total) * 100 : 0,
      failurePercentage: total ? (counts.failed / total) * 100 : 0,
      integrationsWithMostFailures: [...failures]
        .map(([integrationFlow, failed]) => ({ integrationFlow, failed }))
        .sort(
          (a, b) =>
            b.failed - a.failed ||
            a.integrationFlow.localeCompare(b.integrationFlow),
        ),
      commonErrorCategories: [],
      errorCategoriesAvailable: false,
      countSource: source.countSource,
      truncated: source.truncated,
      scope: source.truncated ? 'bounded_sample' : 'complete_window',
      failureRankingScope: source.ranking.truncated
        ? 'bounded_sample'
        : 'complete_window',
      maxMessages: MAX_MESSAGES,
    };
  }
  async analyze(messageId: string) {
    const message = await this.client.getMessageDetails(messageId);
    const diagnostics = await this.client.getErrorDetails(messageId);
    const category = categorize(
      'errorText' in diagnostics ? diagnostics.errorText : '',
    );
    const runtimeStatus = message.integrationFlow
      ? await this.client.getIflowStatus(message.integrationFlow)
      : { supported: false, reason: 'Integration flow identifier unavailable' };
    return {
      message,
      integrationFlow: message.integrationFlow,
      timestamps: { startTime: message.startTime, endTime: message.endTime },
      runtimeStatus,
      errorCategory: category,
      sanitizedErrorText:
        'errorText' in diagnostics ? diagnostics.errorText : undefined,
      correlationIdentifier: message.correlationId,
      diagnosticMetadata: diagnostics,
      endpointAdapterMetadata: {
        supported: false,
        reason: 'No endpoint or adapter metadata retrieved by the v1 adapter',
      },
      suggestedInvestigationAreas: investigationAreas[category.category],
      interpretation:
        'Deterministic indicators and investigation areas; not a root-cause determination',
    };
  }
}
