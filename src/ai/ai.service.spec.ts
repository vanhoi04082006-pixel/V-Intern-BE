import { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import type { BusinessAgentEngine } from '../agents/runtime/business-agent-engine';
import type { AiProvider } from './ai-provider.interface';
import type { AiRuntimeService } from './ai-runtime.service';
import { AiService } from './ai.service';
import type { AiRun } from './entities/ai-run.entity';

describe('AiService', () => {
  it('discards a late provider result after the worker reconciles the run', async () => {
    const runId = 'interrupted-ai-run';
    const update = jest.fn().mockResolvedValue({ affected: 0 });
    const ledger = {
      update,
      findOneOrFail: jest.fn().mockResolvedValue({ id: runId, status: 'failed' }),
    } as unknown as Repository<AiRun>;
    const database = {
      transaction: async (operation: (manager: object) => Promise<unknown>) => operation({
        create: jest.fn(),
        save: jest.fn().mockResolvedValue({ id: runId }),
      }),
    } as unknown as DataSource;
    const provider: AiProvider = {
      name: 'fixture',
      model: 'fixture',
      generateStructured: jest.fn().mockResolvedValue({
        data: { late: true },
        model: 'fixture',
        latencyMs: 5,
        inputTokens: 2,
        outputTokens: 1,
      }),
    };
    const ai = new AiService(ledger, database, new ConfigService(), provider,
      {} as AiRuntimeService, {} as BusinessAgentEngine);

    await expect(ai.generateStructuredWithRun({
      feature: 'unit.fixture',
      userId: null,
      resourceType: 'unit_fixture',
      resourceId: 'fixture-id',
      promptVersion: 'fixture-v1',
      request: { task: 'fixture', schemaName: 'fixture', systemPrompt: '', input: {}, validate: value => value },
    })).rejects.toMatchObject({ code: 'AI_RUN_INTERRUPTED' });
    expect(update).toHaveBeenCalledTimes(2);
    for (const [filter] of update.mock.calls) {
      expect(filter).toEqual({ id: runId, status: 'running' });
    }
  });
});
