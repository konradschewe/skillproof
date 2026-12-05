import { discoverSkills } from "../skills/discover.js";
import { EvaluationAgent } from "../agent/index.js";
import { RepoContextAgent } from "../agent/repo-context.js";
import { FileCache } from "../cache/index.js";
import { createProvider } from "../providers/index.js";
import { printSkillBanner } from "../agent/verbose/index.js";
import { hashDirectory, getRepoHash } from "../utils/hash.js";
import { dirname } from "path";
import type { ProviderType } from "../providers/types.js";
import type { EvaluationReport, SkillEvaluationResult } from "./types.js";

export interface EvaluatorOptions {
  skillsDir: string;
  repoPath: string;
  provider: ProviderType;
  cacheDir: string;
  filter?: string;
  systemPrompt?: string;
  strict?: boolean;
  verbose?: boolean;
  concurrency?: number;
  noCache?: boolean;
}

export async function runEvaluator(
  options: EvaluatorOptions,
): Promise<EvaluationReport> {
  const {
    skillsDir,
    repoPath,
    provider,
    cacheDir,
    filter,
    systemPrompt,
    strict,
    verbose,
    concurrency = 1,
    noCache = false,
  } = options;

  const cache = new FileCache(cacheDir);
  await cache.load();

  const repoHash = getRepoHash(repoPath);

  const skills = await discoverSkills(skillsDir);
  const filteredSkills = filter
    ? skills.filter((s) => s.name.includes(filter))
    : skills;

  if (filteredSkills.length === 0) {
    throw new Error(
      filter
        ? `No skills matching "${filter}" found in: ${skillsDir}`
        : `No SKILL.md files found in: ${skillsDir}`,
    );
  }

  console.error(`Found ${filteredSkills.length} skill(s).`);

  const llmProvider = createProvider(provider);

  const cachedContextEntry = noCache ? null : cache.getRepoContext(repoHash);
  let repoContext: string;
  if (cachedContextEntry) {
    console.error(`  [cache]   repo context`);
    repoContext = cachedContextEntry.context;
  } else {
    console.error(`  [context] Generating repo context...`);
    const contextAgent = new RepoContextAgent(
      llmProvider,
      verbose,
      systemPrompt,
    );
    repoContext = await contextAgent.generateContext(repoPath);
    cache.setRepoContext(repoHash, repoContext);
    await cache.save();
  }

  const agent = new EvaluationAgent(
    llmProvider,
    verbose,
    systemPrompt,
    strict,
    repoContext,
  );

  const results: SkillEvaluationResult[] = new Array(filteredSkills.length);
  let nextIndex = 0;

  const evaluateOne = async () => {
    while (nextIndex < filteredSkills.length) {
      const i = nextIndex++;
      const skill = filteredSkills[i];
      const skillHash = await hashDirectory(dirname(skill.path));
      const cached = noCache
        ? null
        : cache.get(skill.name, skillHash, repoHash);
      if (cached) {
        console.error(`  [cache] ${skill.name}`);
        results[i] = cached.result as SkillEvaluationResult;
        continue;
      }

      const previousResult = noCache
        ? null
        : cache.getLatestBySkillHash(skill.name, skillHash);

      if (verbose) {
        printSkillBanner(skill.name, i + 1, filteredSkills.length);
      } else {
        console.error(`  [eval]  ${skill.name}`);
      }
      const result = await agent.evaluate(
        skill,
        repoPath,
        previousResult?.result as SkillEvaluationResult | undefined,
      );
      if (result.metrics) {
        const m = result.metrics;
        const totalTokens =
          m.evaluator.inputTokens +
          m.evaluator.outputTokens +
          m.explorer.inputTokens +
          m.explorer.outputTokens;
        console.error(
          `          tokens=${totalTokens} (eval_in=${m.evaluator.inputTokens} eval_out=${m.evaluator.outputTokens}` +
            ` expl_in=${m.explorer.inputTokens} expl_out=${m.explorer.outputTokens})` +
            ` cost=$${m.estimatedCostUsd.toFixed(4)} duration=${(m.durationMs / 1000).toFixed(1)}s`,
        );
      }
      cache.set(skill.name, skillHash, repoHash, result);
      results[i] = result;
    }
  };

  try {
    await Promise.all(
      Array.from(
        { length: Math.min(concurrency, filteredSkills.length) },
        evaluateOne,
      ),
    );
  } finally {
    await cache.save();
  }

  return {
    repoPath,
    skillsDir,
    evaluatedAt: new Date().toISOString(),
    results,
  };
}
