/**
 * MAKER Framework Types
 *
 * TypeScript interfaces for the MAKER (Maximal Agentic decomposition,
 * first-to-ahead-by-K Error correction, and Red-flagging) framework.
 *
 * Based on the paper "Solving a Million-Step LLM Task with Zero Errors"
 * arXiv:2511.09030
 */

import z from "zod"

/**
 * MAKER action - represents a tool call
 */
export interface MakerAction {
  tool: string
  input: Record<string, unknown>
}

/**
 * Step definition from decomposition
 */
export interface MakerStep {
  index: number
  step_type: string
  objective: string
  context_files: Array<{
    path: string
    lines?: [number, number]
  }>
  embedded_context?: string
  expected_tool: string
}

/**
 * Step type from decomposition
 */
export interface MakerStepType {
  name: string
  description: string
  frequency: string
  micro_agent_prompt: string
  output_format: string
  red_flag_indicators: string[]
}

/**
 * Full decomposition output
 */
export interface MakerDecomposition {
  estimated_steps: number
  k_recommended: number
  step_types: MakerStepType[]
  execution_order: string
  state_representation: string
  steps: MakerStep[]
}

/**
 * Completed action record
 */
export interface MakerCompletedAction {
  step: number
  tool: string
  target: string
  outcome: "success" | "error"
}

/**
 * Orchestrator state (maintained by MakerTool, not passed to micro-agents)
 */
export interface MakerOrchestratorState {
  step_index: number
  total_steps: number
  decomposition: MakerDecomposition
  files: Map<string, string>
  completed_actions: MakerCompletedAction[]
  execution_log: string[]
}

/**
 * Micro-agent context (what each micro-agent actually receives)
 */
export interface MicroAgentContext {
  step_objective: string
  file_excerpts: Array<{
    path: string
    lines: [number, number]
    content: string
  }>
  recent_actions: Array<{
    tool: string
    target: string
    outcome: string
  }>
}

/**
 * Red flag configuration
 */
export const MakerRedFlagsConfig = z
  .object({
    maxLength: z.number().default(750),
    requireValidJson: z.boolean().default(true),
  })
  .strict()

export type MakerRedFlagsConfig = z.infer<typeof MakerRedFlagsConfig>

/**
 * MAKER configuration schema
 */
export const MakerConfig = z
  .object({
    enabled: z.boolean().default(true),
    k: z.number().int().min(1).max(10).default(3),
    maxResponseTokens: z.number().default(500),
    planningModel: z.string().optional(),
    executionModel: z.string().optional(),
    requireApproval: z.boolean().default(true),
    maxVotesPerStep: z.number().int().default(50),
    redFlags: MakerRedFlagsConfig.optional(),
  })
  .strict()

export type MakerConfig = z.infer<typeof MakerConfig>

/**
 * Vote tracking for first-to-ahead-by-k
 */
export interface VoteEntry {
  count: number
  action: MakerAction
  nextState: unknown
}

/**
 * Execution result
 */
export interface MakerExecutionResult {
  success: boolean
  steps_completed: number
  total_steps: number
  actions: MakerCompletedAction[]
  execution_log: string[]
  error?: string
}

/**
 * Model callable type (for algorithm compatibility)
 */
export type ModelCallable = (state: unknown) => Promise<string>

/**
 * Parse action function type
 */
export type ParseActionFn = (response: string) => MakerAction

/**
 * Parse next state function type
 */
export type ParseNextStateFn = (response: string) => unknown

/**
 * Check red flags function type
 */
export type CheckRedFlagsFn = (response: string) => boolean
