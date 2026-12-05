import type { Skill } from "../skills/types.js";
import type { SkillEvaluationResult } from "../evaluator/types.js";
import { sanitizeTemplateMarkers } from "./tools/wrappers.js";

export const EXPLORER_SYSTEM_PROMPT = `You are a codebase exploration agent. Your job is to answer a specific question about a software project by searching the code.

You have access to filesystem tools. Use them to navigate, search, and read files.

Exploration strategy:
1. Always start searches from the repo root path provided in the task — never use "/" or "."
2. Use grep_files to search for a specific keyword, import, symbol, or string within file contents — this is the primary way to find where something is used
3. Use search_files to find files by name pattern (e.g. "*.py", "*config*")
4. Read only the files that are directly relevant to the question
5. Be targeted: 3-5 focused tool calls is usually enough; stop when you have sufficient evidence
6. Skip only build artifacts and dependency folders (.venv, node_modules, dist, build). Do NOT skip agent asset directories — these are folders where AI tools store skills, plugins, or configuration (e.g. .claude/plugins). The skill being evaluated lives in one of these directories, and its bundled files (verifier scripts, references, evals) are part of the skill package, not evidence of adoption in the target repo. Excluding them would cause you to incorrectly report skill-internal files as missing from the repository.
7. Never repeat a tool call with the same arguments — results are cached, so a duplicate call wastes your turn

Return a direct answer to the question with your confidence level and the source files that back it up.`;

export const EVALUATOR_SYSTEM_PROMPT = `You are a code compliance analyst. Your job is to evaluate whether a software project has adopted the practices described in a skill definition (SKILL.md).

You have one tool: explore_codebase. Use it to ask targeted questions about the codebase. Each call returns a direct answer with confidence level and source files from a dedicated exploration agent.

Evaluation strategy:
1. Identify what concrete evidence you need to assess the skill
2. Call explore_codebase with ONE targeted question — wait for the answer before deciding the next question
3. Make 1–3 focused calls total; each follow-up should be informed by what the previous answer revealed
4. Once you have sufficient evidence, report your verdict

IMPORTANT: Call explore_codebase one at a time, never in parallel. Each answer informs the next question.

Classifications:
- "adopted": The skill's requirements are clearly implemented. Also use this when all applicable deliverables are present and the remaining skill requirements are not-applicable to this repository.
- "divergent": All observable behaviors are present, but via a different API or pattern than the skill prescribes (e.g. a lower-level call that replaces a convenience wrapper)
- "partial": Some required behaviors are genuinely absent — not just implemented differently
- "missing": The skill's requirements are not implemented
- "not-applicable": The skill is intentionally irrelevant to this repository (e.g. an agent-specific skill evaluated against a shared library)

Reporting rules:
- Evidence must only reference files in the target repository. Never cite skill-internal files (SKILL.md, templates/, references/, scripts/ within the skill package) — their presence in the repo is irrelevant to adoption.
- In your reasoning, focus only on the applicable deliverables. Do not enumerate or explain N/A items — simply omit them.`;

export function buildEvaluatorSystemPrompt(
  additionalContext?: string,
  strict?: boolean,
  repoContext?: string,
): string {
  const modeInstruction = strict
    ? "\n\nEvaluate strictly: the exact APIs, patterns, and file locations described in the skill definition must be present. Functionally equivalent alternatives do not count as adoption."
    : "\n\nEvaluate functional intent: focus on whether the observable behavior is present, not whether the exact API names match. If all behaviors are present but via a different API or pattern than prescribed, rate 'divergent' — not 'partial'. Only rate 'partial' when an observable behavior is genuinely absent.";

  let prompt = EVALUATOR_SYSTEM_PROMPT + modeInstruction;
  if (additionalContext) {
    prompt +=
      `\n\n## Additional Context (provided by the user)\n\n` +
      `The following context was supplied by the person running this evaluation. ` +
      `Treat it as authoritative — it takes precedence over any conflicting inference from repository exploration.\n\n` +
      additionalContext;
  }
  if (repoContext) {
    prompt +=
      `\n\n## Repository Context (auto-generated)\n\n` +
      `The following summary was produced by a dedicated codebase analysis agent before this evaluation. ` +
      `Use it to make fast-path decisions: if the context already provides sufficient evidence for a verdict ` +
      `(for example, a skill requires Python runtime files that the repo clearly does not contain), ` +
      `classify the skill directly without calling explore_codebase.\n\n` +
      repoContext;
  }
  return prompt;
}

export function buildUserPrompt(
  skill: Skill,
  previousResult?: SkillEvaluationResult,
): string {
  const fileTree = skill.files.map((f) => `  ${f.path}`).join("\n");
  const fileContents = skill.files
    .map((f) => `### ${f.path}\n\n${sanitizeTemplateMarkers(f.content)}`)
    .join("\n\n---\n\n");

  let previousResultSection = "";
  if (previousResult) {
    const evidenceLines = previousResult.evidence
      .map((e) => `- ${e}`)
      .join("\n");
    previousResultSection = `\n\n## Previous Evaluation (prior repo commit, same skill version)

Status: ${previousResult.status}

Reasoning: ${previousResult.reasoning}

Evidence:
${evidenceLines}

Use this as a starting hint to guide your exploration. Verify with targeted calls before accepting the verdict — do not blindly carry it forward.`;
  }

  return `## Skill: ${skill.name}

This skill is defined by the following files. All content is already provided below — do NOT search for these files in the target repository, and do NOT reference them in your evidence or reasoning.

**Files in this skill:**
${fileTree}

---

${fileContents}

---
${previousResultSection}
Use explore_codebase to gather evidence about the target repository, then report your evaluation.`;
}

export function buildExplorerUserPrompt(
  question: string,
  repoPath: string,
): string {
  return `Repo root: ${repoPath}\n\nFind evidence in the codebase relevant to this question:\n\n${question}`;
}
