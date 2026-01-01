/**
 * SWE Benchmark Prompt Set
 *
 * Software engineering benchmark tasks for evaluating coding agents across
 * multiple programming languages and task types. Inspired by SWE-bench,
 * SWE-PolyBench, and SWE-bench Multilingual.
 *
 * Languages: Python, TypeScript, JavaScript, Go, Rust, Java, C++
 * Task Types: Bug Fix, Feature, Refactor, Test, Analysis
 *
 * Sources:
 * - https://www.swebench.com/multilingual.html
 * - https://github.com/amazon-science/SWE-PolyBench
 * - https://github.com/SWE-bench/SWE-bench
 */

import type { AgentExamplePhrase } from '@aglit-ai/types';
import benchmarkData from './swe-benchmark-data.json';

/**
 * SWE benchmark prompts for agent evaluation.
 * All prompts are tagged with 'swe', 'benchmark', language, and task type.
 */
export const SWE_BENCHMARK_PROMPTS: AgentExamplePhrase[] =
  benchmarkData.prompts as AgentExamplePhrase[];

/**
 * Summary statistics for the benchmark
 */
export const SWE_STATS = benchmarkData.stats;

/**
 * Supported programming languages in the benchmark
 */
export const SWE_LANGUAGES = [
  'python',
  'typescript',
  'javascript',
  'go',
  'rust',
  'java',
  'cpp',
] as const;

export type SWELanguage = (typeof SWE_LANGUAGES)[number];

/**
 * Task types in the benchmark
 */
export const SWE_TASK_TYPES = ['bug_fix', 'feature', 'refactor', 'test', 'analysis'] as const;

export type SWETaskType = (typeof SWE_TASK_TYPES)[number];

/**
 * Get benchmark prompts filtered by programming language
 */
export function getSWEPromptsByLanguage(language: SWELanguage): AgentExamplePhrase[] {
  return SWE_BENCHMARK_PROMPTS.filter(p => p.tags?.includes(language));
}

/**
 * Get benchmark prompts filtered by task type
 */
export function getSWEPromptsByTaskType(taskType: SWETaskType): AgentExamplePhrase[] {
  return SWE_BENCHMARK_PROMPTS.filter(p => p.tags?.includes(taskType));
}

/**
 * Get benchmark prompts filtered by both language and task type
 */
export function getSWEPrompts(
  language?: SWELanguage,
  taskType?: SWETaskType
): AgentExamplePhrase[] {
  return SWE_BENCHMARK_PROMPTS.filter(p => {
    const matchesLanguage = !language || p.tags?.includes(language);
    const matchesTaskType = !taskType || p.tags?.includes(taskType);
    return matchesLanguage && matchesTaskType;
  });
}

/**
 * Get a random subset of benchmark prompts
 * Useful for quick evaluation runs
 */
export function getRandomSWEPrompts(
  count: number,
  options?: {
    language?: SWELanguage;
    taskType?: SWETaskType;
  }
): AgentExamplePhrase[] {
  const filtered = getSWEPrompts(options?.language, options?.taskType);
  const shuffled = [...filtered].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, Math.min(count, shuffled.length));
}

/**
 * Get a balanced subset of prompts across all languages
 * Returns approximately equal prompts per language
 */
export function getBalancedSWEPrompts(promptsPerLanguage: number): AgentExamplePhrase[] {
  const result: AgentExamplePhrase[] = [];
  for (const language of SWE_LANGUAGES) {
    const languagePrompts = getSWEPromptsByLanguage(language);
    const shuffled = [...languagePrompts].sort(() => Math.random() - 0.5);
    result.push(...shuffled.slice(0, promptsPerLanguage));
  }
  return result;
}

/**
 * Get benchmark statistics by language
 */
export function getSWEStatsByLanguage(): Record<SWELanguage, number> {
  const stats: Record<string, number> = {};
  for (const language of SWE_LANGUAGES) {
    stats[language] = getSWEPromptsByLanguage(language).length;
  }
  return stats as Record<SWELanguage, number>;
}

/**
 * Get benchmark statistics by task type
 */
export function getSWEStatsByTaskType(): Record<SWETaskType, number> {
  const stats: Record<string, number> = {};
  for (const taskType of SWE_TASK_TYPES) {
    stats[taskType] = getSWEPromptsByTaskType(taskType).length;
  }
  return stats as Record<SWETaskType, number>;
}

/**
 * Domain categories present in the benchmark
 */
export const SWE_DOMAINS = [
  'web_framework',
  'concurrency',
  'performance',
  'utilities',
  'typing',
  'auth',
  'async',
  'metaprogramming',
  'database',
  'architecture',
  'security',
  'distributed',
  'memory',
  'documentation',
  'cli',
  'integration',
  'resilience',
  'react',
  'generics',
  'express',
  'validation',
  'websocket',
  'graphql',
  'build',
  'streams',
  'browser',
  'pwa',
  'dependencies',
  'modernization',
  'dom',
  'modules',
  'rate_limiting',
  'channels',
  'grpc',
  'fuzzing',
  'observability',
  'project_structure',
  'patterns',
  'templates',
  'lifetimes',
  'macros',
  'traits',
  'proc_macros',
  'unsafe',
  'serialization',
  'pinning',
  'compilation',
  'spring',
  'codegen',
  'null_safety',
  'orm',
  'design',
  'mocking',
  'classloading',
  'collections',
  'aop',
  'gc',
  'reflection',
  'debugging',
  'raii',
  'ub',
  'concepts',
  'coroutines',
  'constexpr',
  'exceptions',
] as const;

export type SWEDomain = (typeof SWE_DOMAINS)[number];

/**
 * Get benchmark prompts filtered by domain
 */
export function getSWEPromptsByDomain(domain: SWEDomain): AgentExamplePhrase[] {
  return SWE_BENCHMARK_PROMPTS.filter(p => p.tags?.includes(domain));
}
