/**
 * MAKER Framework - Core Implementation
 *
 * Maximal Agentic decomposition, first-to-ahead-by-K Error correction, and Red-flagging
 *
 * Based on the paper "Solving a Million-Step LLM Task with Zero Errors"
 * arXiv:2511.09030
 */

// Algorithms
export {
  generateSolution,
  doVoting,
  getVote,
  createRedFlagChecker,
  estimateKmin,
  recommendK,
} from "./algorithms"

// Decomposer
export {
  TaskDecomposer,
  createMicroAgentFromDecomposition,
  DECOMPOSITION_SYSTEM_PROMPT,
  DECOMPOSITION_PROMPT_TEMPLATE,
  type DecomposerLLMClient,
} from "./decomposer"

// Types
export {
  type MakerAction,
  type MakerStep,
  type MakerStepType,
  type MakerDecomposition,
  type MakerCompletedAction,
  type MakerOrchestratorState,
  type MicroAgentContext,
  type MakerRedFlagsConfig,
  type MakerConfig,
  type VoteEntry,
  type MakerExecutionResult,
  type ModelCallable,
  type ParseActionFn,
  type ParseNextStateFn,
  type CheckRedFlagsFn,
  MakerConfig as MakerConfigSchema,
  MakerRedFlagsConfig as MakerRedFlagsConfigSchema,
} from "./types"
