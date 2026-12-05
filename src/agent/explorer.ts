import { z } from "zod";
import { DynamicStructuredTool } from "@langchain/core/tools";
import { HumanMessage } from "@langchain/core/messages";
import { createAgent, toolStrategy } from "langchain";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { ExplorationSchema } from "./schemas.js";
import { buildExplorerUserPrompt, EXPLORER_SYSTEM_PROMPT } from "./prompts.js";
import { VerboseHandler } from "./verbose/index.js";
import { MessageAccumulatorHandler, type AgentMetrics } from "./metrics.js";
import { sanitizeTemplateMarkers } from "./tools/index.js";

const RECURSION_LIMIT = 16;

function isRecursionError(err: unknown): boolean {
  return (
    (err as any)?.name === "GraphRecursionError" ||
    (err instanceof Error && err.message.startsWith("Recursion limit"))
  );
}

export class ExplorerAgent {
  readonly metricsHandler = new MessageAccumulatorHandler();
  private exploring = false;

  constructor(
    private model: BaseChatModel,
    private tools: StructuredToolInterface[],
    private repoPath: string,
    private verbose = false,
  ) {}

  get metrics(): AgentMetrics {
    return this.metricsHandler.data;
  }

  async explore(question: string): Promise<string> {
    // Prevent parallel calls — each answer must inform the next question
    if (this.exploring) {
      return JSON.stringify({
        answer:
          "Another exploration is already in progress. Please wait for it to complete before asking a new question.",
        confidence: "low" as const,
        sources: [],
      });
    }
    this.exploring = true;
    try {
      const agent = createAgent({
        model: this.model,
        tools: this.tools,
        systemPrompt: EXPLORER_SYSTEM_PROMPT,
        responseFormat: toolStrategy(ExplorationSchema as any) as any,
      });

      const callbacks = this.verbose
        ? [new VerboseHandler("explorer"), this.metricsHandler]
        : [this.metricsHandler];

      const result = await agent.invoke(
        {
          messages: [
            new HumanMessage(buildExplorerUserPrompt(question, this.repoPath)),
          ],
        },
        { callbacks, recursionLimit: RECURSION_LIMIT } as any,
      );
      return JSON.stringify(result.structuredResponse, null, 2);
    } catch (err) {
      if (isRecursionError(err)) return this.handleRecursionLimit(question);
      this.logApiError(err);
      throw err;
    } finally {
      this.exploring = false;
    }
  }

  private async handleRecursionLimit(question: string): Promise<string> {
    console.warn(
      `  [warn]  explorer hit recursion limit (${RECURSION_LIMIT}) — summarizing partial findings with extra LLM call`,
    );
    const partialFindings = sanitizeTemplateMarkers(
      this.metricsHandler.toolResults
        .filter((t: string) => t.trim().length > 0)
        .join("\n---\n"),
    );
    try {
      const structured = this.model.withStructuredOutput(ExplorationSchema);
      const fallback = await structured.invoke(
        `The following file contents were read before hitting the exploration limit. ` +
          `Synthesize them into a structured answer for the original question: "${question}"\n\n` +
          `Partial findings:\n${partialFindings || "none gathered"}`,
      );
      return JSON.stringify(fallback, null, 2);
    } catch (err) {
      this.logApiError(err);
      throw err;
    }
  }

  private logApiError(err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    const body =
      (err as any)?.cause?.response?.data ??
      (err as any)?.response?.data ??
      (err as any)?.body ??
      null;
    console.error(`  [explorer] API error: ${message}`);
    if (body)
      console.error(`  [explorer] API error body:`, JSON.stringify(body));
  }

  asTool(): DynamicStructuredTool {
    return new DynamicStructuredTool({
      name: "explore_codebase",
      description:
        "Ask a targeted question about the codebase. Returns a direct answer with confidence level and source files. Call one at a time — each answer informs the next question.",
      schema: z.object({
        question: z
          .string()
          .describe(
            "A specific question about the codebase, e.g. 'Does main.py instantiate AgentCapabilities with an extensions= parameter?'",
          ),
      }),
      func: ({ question }) => this.explore(question),
    });
  }
}
