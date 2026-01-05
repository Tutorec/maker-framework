/**
 * Core MAKER Framework Algorithms
 *
 * Faithful TypeScript port of maker/algorithms.py
 *
 * This module implements the three core algorithms of the MAKER framework:
 * 1. generateSolution: Orchestrates the overall task
 * 2. doVoting: Implements first-to-ahead-by-k voting
 * 3. getVote: Samples from the LLM with red-flagging
 *
 * Based on the paper "Solving a Million-Step LLM Task with Zero Errors"
 * arXiv:2511.09030
 */

import type {
  MakerAction,
  ModelCallable,
  ParseActionFn,
  ParseNextStateFn,
  CheckRedFlagsFn,
} from "./types"

/**
 * Algorithm 1: generateSolution
 *
 * Orchestrates the overall task by iterating through all steps and
 * applying the voting mechanism at each step.
 *
 * @param initialState - The initial state of the task
 * @param model - A callable that takes a state and returns an LLM response
 * @param k - The voting parameter (first-to-ahead-by-k)
 * @param numSteps - Total number of steps in the task
 * @param parseAction - Function to extract action from LLM response
 * @param parseNextState - Function to extract next state from LLM response
 * @param checkRedFlags - Function to check if response has red flags
 * @returns List of actions representing the complete solution
 */
export async function generateSolution(
  initialState: unknown,
  model: ModelCallable,
  k: number,
  numSteps: number,
  parseAction: ParseActionFn,
  parseNextState: ParseNextStateFn,
  checkRedFlags: CheckRedFlagsFn,
): Promise<MakerAction[]> {
  const actions: MakerAction[] = []
  let currentState = initialState

  for (let step = 0; step < numSteps; step++) {
    const { action, nextState } = await doVoting(
      currentState,
      model,
      k,
      parseAction,
      parseNextState,
      checkRedFlags,
    )
    actions.push(action)
    currentState = nextState
  }

  return actions
}

/**
 * Hash an action for vote counting.
 * Uses JSON stringification with sorted keys for consistent hashing.
 */
function hashAction(action: MakerAction): string {
  const normalized = {
    tool: action.tool,
    input: JSON.stringify(action.input, Object.keys(action.input).sort()),
  }
  return JSON.stringify(normalized)
}

/**
 * Algorithm 2: doVoting
 *
 * Implements the first-to-ahead-by-k voting mechanism.
 * Continues sampling until one candidate has k more votes than any other.
 *
 * @param state - The current state
 * @param model - A callable that takes a state and returns an LLM response
 * @param k - The voting parameter
 * @param parseAction - Function to extract action from LLM response
 * @param parseNextState - Function to extract next state from LLM response
 * @param checkRedFlags - Function to check if response has red flags
 * @param maxVotes - Maximum votes before giving up (prevents runaway)
 * @returns Tuple of (winning_action, next_state)
 */
export async function doVoting(
  state: unknown,
  model: ModelCallable,
  k: number,
  parseAction: ParseActionFn,
  parseNextState: ParseNextStateFn,
  checkRedFlags: CheckRedFlagsFn,
  maxVotes: number = 50,
): Promise<{ action: MakerAction; nextState: unknown }> {
  const voteCounts = new Map<string, { count: number; action: MakerAction; nextState: unknown }>()
  let totalVotes = 0

  while (totalVotes < maxVotes) {
    const vote = await getVote(state, model, parseAction, parseNextState, checkRedFlags)

    // Convert action to a hashable key for counting
    const actionKey = hashAction(vote.action)
    const existing = voteCounts.get(actionKey)

    if (existing) {
      existing.count++
    } else {
      voteCounts.set(actionKey, {
        count: 1,
        action: vote.action,
        nextState: vote.nextState,
      })
    }

    totalVotes++

    // Check if we have a winner (first-to-ahead-by-k)
    const sorted = [...voteCounts.values()].sort((a, b) => b.count - a.count)
    const maxVotesCount = sorted[0].count
    const secondMaxVotes = sorted.length > 1 ? sorted[1].count : 0

    if (maxVotesCount >= k + secondMaxVotes) {
      // Find the winning action
      return {
        action: sorted[0].action,
        nextState: sorted[0].nextState,
      }
    }
  }

  // If we hit maxVotes, return the most popular action
  const sorted = [...voteCounts.values()].sort((a, b) => b.count - a.count)
  if (sorted.length === 0) {
    throw new Error("No valid votes collected after maximum attempts")
  }
  return {
    action: sorted[0].action,
    nextState: sorted[0].nextState,
  }
}

/**
 * Algorithm 3: getVote
 *
 * Samples a response from the model and checks for red flags.
 * If red flags are detected, resamples until a valid response is obtained.
 *
 * @param state - The current state
 * @param model - A callable that takes a state and returns an LLM response
 * @param parseAction - Function to extract action from LLM response
 * @param parseNextState - Function to extract next state from LLM response
 * @param checkRedFlags - Function to check if response has red flags
 * @param maxRetries - Maximum retries before giving up
 * @returns Tuple of (action, next_state)
 */
export async function getVote(
  state: unknown,
  model: ModelCallable,
  parseAction: ParseActionFn,
  parseNextState: ParseNextStateFn,
  checkRedFlags: CheckRedFlagsFn,
  maxRetries: number = 10,
): Promise<{ action: MakerAction; nextState: unknown }> {
  let retries = 0

  while (retries < maxRetries) {
    const response = await model(state)

    if (!checkRedFlags(response)) {
      // No red flags detected, parse and return
      const action = parseAction(response)
      const nextState = parseNextState(response)
      return { action, nextState }
    }

    // If red flags detected, loop continues and resamples
    retries++
  }

  throw new Error(`Failed to get valid vote after ${maxRetries} retries due to red flags`)
}

/**
 * Factory function to create a red-flag checking function.
 *
 * @param maxTokens - Maximum allowed token count (approximate by word count)
 * @param requiredFormatValidator - Function that returns true if format is valid
 * @returns A function that checks for red flags in responses
 */
export function createRedFlagChecker(
  maxTokens?: number,
  requiredFormatValidator?: (response: string) => boolean,
): CheckRedFlagsFn {
  return function checkRedFlags(response: string): boolean {
    // Returns true if red flags are detected, false otherwise

    // Check for overly long responses
    if (maxTokens !== undefined) {
      // Approximate token count by word count (rough estimate)
      const wordCount = response.split(/\s+/).length
      if (wordCount > maxTokens) {
        return true
      }
    }

    // Check for format violations
    if (requiredFormatValidator !== undefined) {
      if (!requiredFormatValidator(response)) {
        return true
      }
    }

    return false
  }
}

/**
 * Estimate the minimum k value needed to achieve target success rate.
 *
 * Based on Equation 14 from the paper:
 * k_min = ln(t^(-m/s) - 1) / ln((1-p)/p)
 *
 * For maximal decomposition (m=1):
 * k_min = ln(t^(-1/s) - 1) / ln((1-p)/p)
 *
 * @param numSteps - Total number of steps in the task
 * @param perStepSuccessRate - Success rate for a single step (p)
 * @param targetSuccessRate - Desired overall success rate (t)
 * @returns Estimated minimum k value
 */
export function estimateKmin(
  numSteps: number,
  perStepSuccessRate: number,
  targetSuccessRate: number = 0.9,
): number {
  const p = perStepSuccessRate
  const t = targetSuccessRate
  const s = numSteps

  // For maximal decomposition (m=1)
  const numerator = Math.log(Math.pow(t, -1 / s) - 1)
  const denominator = Math.log((1 - p) / p)

  const kMin = numerator / denominator

  // Round up to nearest integer
  return Math.ceil(kMin)
}

/**
 * Estimate recommended k based on step count.
 * Practical guidelines from the paper.
 */
export function recommendK(numSteps: number): number {
  if (numSteps < 100) return 2
  if (numSteps < 1000) return 3
  if (numSteps < 10000) return 4
  return 5
}
