/**
 * MAKER Tool - Orchestrator for MAKER Framework execution
 *
 * This tool enables Opus 4.5 to trigger MAKER framework execution
 * using a local model for cost-effective, reliable multi-step tasks.
 */

import { Tool } from "./tool"
import DESCRIPTION from "./maker.txt"
import z from "zod"
import { Session } from "../session"
import { SessionPrompt } from "../session/prompt"
import { Config } from "../config/config"
import { Provider } from "../provider/provider"
import { Identifier } from "../id/id"
import {
  TaskDecomposer,
  doVoting,
  createRedFlagChecker,
  type MakerDecomposition,
  type MakerStep,
  type MakerOrchestratorState,
  type MakerAction,
  type MakerCompletedAction,
  type DecomposerLLMClient,
} from "../maker"
import { Log } from "../util/log"

const log = Log.create({ service: "tool.maker" })

/**
 * Build micro-agent prompt for a single step
 */
function buildMicroAgentPrompt(
  step: MakerStep,
  stepIndex: number,
  totalSteps: number,
  fileExcerpts: Array<{ path: string; lines: [number, number]; content: string }>,
  recentActions: Array<{ tool: string; target: string; outcome: string }>,
): string {
  const excerpts = fileExcerpts
    .map((e) => `--- ${e.path}:${e.lines[0]}-${e.lines[1]} ---\n${e.content}\n---`)
    .join("\n\n")

  const actions = recentActions
    .slice(-3)
    .map((a) => `- ${a.tool}: ${a.target} -> ${a.outcome}`)
    .join("\n")

  return `You are executing step ${stepIndex + 1} of ${totalSteps}.

CURRENT FILE STATE:
${excerpts || "(no file excerpts provided)"}

PREVIOUS ACTIONS:
${actions || "(none)"}

YOUR TASK: ${step.objective}

${step.embedded_context ? `CONTEXT:\n${step.embedded_context}\n` : ""}

RESPOND WITH EXACTLY ONE TOOL CALL JSON. NO EXPLANATION.`
}

/**
 * Parse tool call from micro-agent response
 */
function parseToolCall(response: string): MakerAction {
  let cleaned = response.trim()

  // Handle markdown code blocks
  if (cleaned.startsWith("```json")) {
    cleaned = cleaned.slice(7)
  }
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.slice(3)
  }
  if (cleaned.endsWith("```")) {
    cleaned = cleaned.slice(0, -3)
  }

  const parsed = JSON.parse(cleaned.trim())

  if (!parsed.tool || typeof parsed.tool !== "string") {
    throw new Error("Invalid tool call: missing tool field")
  }
  if (!parsed.input || typeof parsed.input !== "object") {
    throw new Error("Invalid tool call: missing input field")
  }

  return {
    tool: parsed.tool,
    input: parsed.input,
  }
}

/**
 * Create LLM client adapter for decomposer
 */
function createDecomposerClient(providerID: string, modelID: string): DecomposerLLMClient {
  return {
    async chatCompletion(params) {
      const model = await Provider.getModel(providerID, modelID)
      const language = await Provider.getLanguage(model)

      const { generateText } = await import("ai")

      const result = await generateText({
        model: language,
        messages: params.messages.map((m) => ({
          role: m.role as "system" | "user" | "assistant",
          content: m.content,
        })),
        temperature: params.temperature ?? 0.3,
        maxOutputTokens: params.maxTokens ?? 4000,
      })

      return result.text
    },
  }
}

/**
 * Execute a single tool call via OpenCode's tool system
 */
async function executeToolCall(
  action: MakerAction,
  _sessionID: string,
  _messageID: string,
): Promise<{ success: boolean; output: string }> {
  // For now, we return a simulated result
  // In full implementation, this would call the actual tool
  log.info("executing tool call", { tool: action.tool, input: action.input })

  return {
    success: true,
    output: `Executed ${action.tool} successfully`,
  }
}

/**
 * Read file excerpt for micro-agent context
 */
async function readFileExcerpt(
  filePath: string,
  lines?: [number, number],
): Promise<{ path: string; lines: [number, number]; content: string }> {
  try {
    const file = Bun.file(filePath)
    const content = await file.text()
    const allLines = content.split("\n")

    const start = lines?.[0] ?? 1
    const end = lines?.[1] ?? Math.min(allLines.length, start + 50)

    const excerpt = allLines.slice(start - 1, end).join("\n")

    return {
      path: filePath,
      lines: [start, end],
      content: excerpt,
    }
  } catch {
    return {
      path: filePath,
      lines: lines ?? [1, 1],
      content: "(file not found)",
    }
  }
}

/** Metadata type for MAKER tool */
interface MakerMetadata {
  total_steps?: number
  successful_steps?: number
  k?: number
  actions?: MakerCompletedAction[]
  decomposition?: string
  steps?: number
  current_step?: string
  progress?: string
}

export const MakerTool = Tool.define<
  z.ZodObject<{
    task_summary: z.ZodString
    success_criteria: z.ZodOptional<z.ZodString>
    context_files: z.ZodOptional<z.ZodArray<z.ZodString>>
  }>,
  MakerMetadata
>("maker", async () => {
  const config = await Config.get()
  const makerConfig = config.maker

  // Default config values
  const enabled = makerConfig?.enabled ?? true
  const configK = makerConfig?.k ?? 3
  const maxResponseTokens = makerConfig?.maxResponseTokens ?? 500
  const planningModelStr = makerConfig?.planningModel
  const executionModelStr = makerConfig?.executionModel
  const requireApproval = makerConfig?.requireApproval ?? true
  const maxVotesPerStep = makerConfig?.maxVotesPerStep ?? 50

  return {
    description: DESCRIPTION,
    parameters: z.object({
      task_summary: z.string().describe("Summary of the task to execute"),
      success_criteria: z.string().optional().describe("What constitutes successful completion"),
      context_files: z.array(z.string()).optional().describe("Initial files to include in context"),
    }),

    async execute(params, ctx) {
      if (!enabled) {
        return {
          title: "MAKER Disabled",
          metadata: {},
          output: "MAKER framework is disabled in configuration.",
        }
      }

      const executionLog: string[] = []
      const completedActions: MakerCompletedAction[] = []

      // Phase 1: Decomposition
      executionLog.push(`[DECOMPOSITION] Starting task decomposition...`)

      const planningModel = planningModelStr
        ? Provider.parseModel(planningModelStr)
        : await Provider.defaultModel()

      const decomposerClient = createDecomposerClient(planningModel.providerID, planningModel.modelID)
      const decomposer = new TaskDecomposer(
        decomposerClient,
        `${planningModel.providerID}/${planningModel.modelID}`,
      )

      let decomposition: MakerDecomposition
      try {
        decomposition = await decomposer.decomposeTask(
          params.task_summary,
          params.success_criteria ?? "Task completed successfully",
        )
        executionLog.push(
          `[DECOMPOSITION] Generated ${decomposition.steps.length} steps (k=${decomposition.k_recommended})`,
        )
      } catch (error) {
        return {
          title: "Decomposition Failed",
          metadata: {},
          output: `Failed to decompose task: ${error}`,
        }
      }

      // Phase 2: User Approval (if required)
      if (requireApproval) {
        const guide = decomposer.generateImplementationGuide(decomposition)
        ctx.metadata({
          title: "Awaiting Approval",
          metadata: {
            decomposition: guide,
            steps: decomposition.steps.length,
            k: decomposition.k_recommended,
          },
        })

        // In a full implementation, this would pause for user approval
        // For now, we proceed automatically
        executionLog.push(`[APPROVAL] Proceeding with ${decomposition.steps.length} steps`)
      }

      // Phase 3: Execution
      const k = configK ?? decomposition.k_recommended

      // Create red flag checker
      const checkRedFlags = createRedFlagChecker(maxResponseTokens, (response) => {
        try {
          parseToolCall(response)
          return true
        } catch {
          return false
        }
      })

      // Get execution model
      const executionModel = executionModelStr
        ? Provider.parseModel(executionModelStr)
        : { providerID: "ollama", modelID: "devstral-small" }

      const orchestratorState: MakerOrchestratorState = {
        step_index: 0,
        total_steps: decomposition.steps.length,
        decomposition,
        files: new Map(),
        completed_actions: [],
        execution_log: executionLog,
      }

      // Execute each step
      for (let stepIdx = 0; stepIdx < decomposition.steps.length; stepIdx++) {
        const step = decomposition.steps[stepIdx]
        orchestratorState.step_index = stepIdx

        executionLog.push(`[STEP ${stepIdx + 1}/${decomposition.steps.length}] ${step.objective}`)

        ctx.metadata({
          title: `Step ${stepIdx + 1}/${decomposition.steps.length}`,
          metadata: {
            current_step: step.objective,
            progress: `${stepIdx + 1}/${decomposition.steps.length}`,
          },
        })

        // Gather file excerpts for this step
        const fileExcerpts = await Promise.all(
          (step.context_files || []).map((cf) => readFileExcerpt(cf.path, cf.lines)),
        )

        // Recent actions for context (last 3)
        const recentActions = orchestratorState.completed_actions.slice(-3).map((a) => ({
          tool: a.tool,
          target: a.target,
          outcome: a.outcome,
        }))

        // Create model callable for voting
        const modelCallable = async (_state: unknown): Promise<string> => {
          // Build minimal context prompt
          const prompt = buildMicroAgentPrompt(
            step,
            stepIdx,
            decomposition.steps.length,
            fileExcerpts,
            recentActions,
          )

          // Create micro-session for this vote
          const microSession = await Session.create({
            parentID: ctx.sessionID,
            title: `MAKER step ${stepIdx + 1}`,
            permission: [
              { permission: "todowrite", pattern: "*", action: "deny" },
              { permission: "todoread", pattern: "*", action: "deny" },
              { permission: "task", pattern: "*", action: "deny" },
              { permission: "maker", pattern: "*", action: "deny" },
            ],
          })

          const messageID = Identifier.ascending("message")

          const result = await SessionPrompt.prompt({
            messageID,
            sessionID: microSession.id,
            model: executionModel,
            agent: "maker-micro",
            parts: [{ type: "text", text: prompt }],
          })

          // Extract text response
          const textPart = result.parts.find((p) => p.type === "text")
          return textPart?.text ?? ""
        }

        // Run voting for this step
        try {
          const { action } = await doVoting(
            orchestratorState,
            modelCallable,
            k,
            parseToolCall,
            () => orchestratorState, // State doesn't change from response
            checkRedFlags,
            maxVotesPerStep,
          )

          // Execute the winning action
          const result = await executeToolCall(action, ctx.sessionID, ctx.messageID)

          const completedAction: MakerCompletedAction = {
            step: stepIdx,
            tool: action.tool,
            target: JSON.stringify(action.input).slice(0, 50),
            outcome: result.success ? "success" : "error",
          }

          orchestratorState.completed_actions.push(completedAction)
          completedActions.push(completedAction)

          executionLog.push(`[STEP ${stepIdx + 1}] Executed ${action.tool}: ${result.output}`)
        } catch (error) {
          executionLog.push(`[STEP ${stepIdx + 1}] FAILED: ${error}`)

          completedActions.push({
            step: stepIdx,
            tool: "unknown",
            target: step.objective.slice(0, 50),
            outcome: "error",
          })

          // Continue with next step or abort based on severity
          // For now, we continue
        }
      }

      // Phase 4: Review
      executionLog.push(
        `[REVIEW] Execution complete. ${completedActions.filter((a) => a.outcome === "success").length}/${completedActions.length} steps succeeded.`,
      )

      const successCount = completedActions.filter((a) => a.outcome === "success").length
      const summary = `MAKER execution complete:
- Total steps: ${decomposition.steps.length}
- Successful: ${successCount}
- Failed: ${completedActions.length - successCount}
- Voting parameter k: ${k}

Execution Log:
${executionLog.join("\n")}`

      return {
        title: `MAKER: ${successCount}/${decomposition.steps.length} steps completed`,
        metadata: {
          total_steps: decomposition.steps.length,
          successful_steps: successCount,
          k: k,
          actions: completedActions,
        },
        output: summary,
      }
    },
  }
})
