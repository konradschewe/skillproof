import { OrchestrationClient } from "@sap-ai-sdk/langchain";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { LLMProvider } from "./types.js";

const EVALUATOR_MODEL_ID = "anthropic--claude-4.6-sonnet";
const EXPLORER_MODEL_ID = "anthropic--claude-4.5-haiku";

export class AICoreProvider implements LLMProvider {
  readonly type = "aicore" as const;
  readonly modelId = EVALUATOR_MODEL_ID;
  readonly explorerModelId = EXPLORER_MODEL_ID;

  private get resourceGroup(): string | undefined {
    return process.env["AICORE_RESOURCE_GROUP"] || undefined;
  }

  createModel(): BaseChatModel {
    return new OrchestrationClient(
      { promptTemplating: { model: { name: EVALUATOR_MODEL_ID } } },
      {},
      this.resourceGroup ? { resourceGroup: this.resourceGroup } : undefined,
    ) as unknown as BaseChatModel;
  }

  createExplorerModel(): BaseChatModel {
    return new OrchestrationClient(
      { promptTemplating: { model: { name: EXPLORER_MODEL_ID } } },
      {},
      this.resourceGroup ? { resourceGroup: this.resourceGroup } : undefined,
    ) as unknown as BaseChatModel;
  }
}
