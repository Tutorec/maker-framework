/**
 * Automatic Task Decomposition for MAKER Framework
 *
 * Faithful TypeScript port of maker/decomposer.py
 *
 * Uses an LLM to automatically decompose tasks into micro-steps and generate prompts.
 */

import type { MakerDecomposition, MakerStepType } from "./types"
import { recommendK } from "./algorithms"

/**
 * System prompt for task decomposition
 */
export const DECOMPOSITION_SYSTEM_PROMPT = `You are an expert at breaking down complex tasks into the smallest possible atomic steps for execution by micro-agents in the MAKER framework.

Your goal is to decompose tasks following the principle of Maximal Agentic Decomposition (MAD), where each step should be:
1. As small and focused as possible
2. Independently executable
3. Have a clear input and output
4. Be verifiable

You will also generate focused micro-agent prompts for each step type.`

/**
 * Prompt template for task decomposition
 */
export const DECOMPOSITION_PROMPT_TEMPLATE = `Analyze the following task and decompose it into the smallest possible atomic steps:

**Task Description:**
{task_description}

**Success Criteria:**
{success_criteria}

**Available Tools:**
- edit: Edit files with old_string/new_string replacements
- bash: Execute shell commands
- read: Read file contents
- write: Write new files
- glob: Find files by pattern
- grep: Search file contents

Please provide:
1. The total estimated number of steps required
2. A breakdown of the different types of steps (there may be only one type, or several)
3. For each step type, a focused micro-agent prompt template
4. The specific steps with their objectives and context files

Respond with a JSON object in this exact format:
{{
  "estimated_steps": <number>,
  "step_types": [
    {{
      "name": "<step_type_name>",
      "description": "<what this step does>",
      "frequency": "<how often this step occurs>",
      "micro_agent_prompt": "<the prompt template for this step type>",
      "output_format": "<expected output format, preferably JSON>",
      "red_flag_indicators": ["<indicator1>", "<indicator2>"]
    }}
  ],
  "execution_order": "<description of how steps are sequenced>",
  "state_representation": "<how to represent state between steps>",
  "steps": [
    {{
      "index": <number>,
      "step_type": "<references step_types[].name>",
      "objective": "<clear, atomic instruction>",
      "context_files": [
        {{
          "path": "<file path>",
          "lines": [<start>, <end>]
        }}
      ],
      "embedded_context": "<pre-fetched patterns/examples if needed>",
      "expected_tool": "<edit|bash|read|write|glob|grep>"
    }}
  ]
}}

Be specific and practical. The micro-agent prompts should be clear, focused, and include the exact output format expected.`

/**
 * Interface for LLM client used by decomposer
 */
export interface DecomposerLLMClient {
  chatCompletion(params: {
    model: string
    messages: Array<{ role: string; content: string }>
    temperature?: number
    maxTokens?: number
  }): Promise<string>
}

/**
 * Task Decomposer class
 *
 * Automatically decomposes tasks using an LLM.
 */
export class TaskDecomposer {
  private client: DecomposerLLMClient
  private model: string

  /**
   * Initialize task decomposer.
   *
   * @param client - LLM client instance
   * @param model - Model to use for decomposition
   */
  constructor(client: DecomposerLLMClient, model: string = "anthropic/claude-sonnet-4-20250514") {
    this.client = client
    this.model = model
  }

  /**
   * Decompose a task into micro-steps and generate prompts.
   *
   * @param taskDescription - Description of the task to decompose
   * @param successCriteria - What constitutes successful completion
   * @returns Decomposition details with recommended k
   */
  async decomposeTask(
    taskDescription: string,
    successCriteria: string = "Task completed successfully",
  ): Promise<MakerDecomposition> {
    const prompt = DECOMPOSITION_PROMPT_TEMPLATE.replace("{task_description}", taskDescription).replace(
      "{success_criteria}",
      successCriteria,
    )

    const messages = [
      { role: "system", content: DECOMPOSITION_SYSTEM_PROMPT },
      { role: "user", content: prompt },
    ]

    const response = await this.client.chatCompletion({
      model: this.model,
      messages,
      temperature: 0.3, // Lower temperature for more consistent decomposition
      maxTokens: 4000,
    })

    // Parse JSON response
    const decomposition = this.parseResponse(response)

    // Add recommended k based on step count
    decomposition.k_recommended = recommendK(decomposition.estimated_steps)

    return decomposition
  }

  /**
   * Parse the LLM response into a MakerDecomposition object.
   */
  private parseResponse(response: string): MakerDecomposition {
    // Extract JSON from response (handle markdown code blocks)
    let responseClean = response.trim()
    if (responseClean.startsWith("```json")) {
      responseClean = responseClean.slice(7)
    }
    if (responseClean.startsWith("```")) {
      responseClean = responseClean.slice(3)
    }
    if (responseClean.endsWith("```")) {
      responseClean = responseClean.slice(0, -3)
    }

    try {
      const parsed = JSON.parse(responseClean.trim())

      // Validate required fields
      if (typeof parsed.estimated_steps !== "number") {
        throw new Error("Missing or invalid estimated_steps")
      }
      if (!Array.isArray(parsed.step_types)) {
        throw new Error("Missing or invalid step_types")
      }
      if (!Array.isArray(parsed.steps)) {
        throw new Error("Missing or invalid steps")
      }

      return {
        estimated_steps: parsed.estimated_steps,
        k_recommended: recommendK(parsed.estimated_steps),
        step_types: parsed.step_types,
        execution_order: parsed.execution_order ?? "sequential",
        state_representation: parsed.state_representation ?? "file state",
        steps: parsed.steps,
      }
    } catch (e) {
      throw new Error(`Failed to parse decomposition response: ${e}\nResponse: ${response}`)
    }
  }

  /**
   * Estimate optimal parameters based on decomposition.
   *
   * @param decomposition - Task decomposition dictionary
   * @returns Tuple of (estimated_steps, recommended_k)
   */
  estimateParameters(decomposition: MakerDecomposition): [number, number] {
    const estimatedSteps = decomposition.estimated_steps ?? 100

    // Recommend k based on task size
    const recommendedK = recommendK(estimatedSteps)

    return [estimatedSteps, recommendedK]
  }

  /**
   * Generate a human-readable implementation guide.
   *
   * @param decomposition - Task decomposition
   * @returns Formatted guide string
   */
  generateImplementationGuide(decomposition: MakerDecomposition): string {
    let guide = `
Task Decomposition Analysis
${"=".repeat(80)}

Estimated Total Steps: ${decomposition.estimated_steps.toLocaleString()}
Recommended k: ${decomposition.k_recommended}

Step Types:
`

    decomposition.step_types.forEach((stepType, i) => {
      guide += `
${i + 1}. ${stepType.name}
   Description: ${stepType.description}
   Frequency: ${stepType.frequency}

   Micro-agent Prompt:
   ${"-".repeat(70)}
${stepType.micro_agent_prompt}
   ${"-".repeat(70)}

   Expected Output Format:
   ${stepType.output_format}

   Red Flag Indicators:
   ${stepType.red_flag_indicators.join(", ")}

`
    })

    guide += `
Execution Order:
${decomposition.execution_order}

State Representation:
${decomposition.state_representation}

Steps Summary:
${decomposition.steps.map((s) => `  ${s.index}. [${s.expected_tool}] ${s.objective}`).join("\n")}
`

    return guide
  }
}

/**
 * Create a micro-agent function from a step type definition.
 *
 * @param stepType - Step type dictionary from decomposition
 * @param client - LLM client
 * @param model - Model to use
 * @returns Callable micro-agent function
 */
export function createMicroAgentFromDecomposition(
  stepType: MakerStepType,
  client: DecomposerLLMClient,
  model: string,
): (state: Record<string, unknown>) => Promise<string> {
  return async function microAgent(state: Record<string, unknown>): Promise<string> {
    // Format the prompt with current state
    let prompt = stepType.micro_agent_prompt

    // Replace state placeholders
    for (const [key, value] of Object.entries(state)) {
      const placeholder = `{${key}}`
      if (prompt.includes(placeholder)) {
        prompt = prompt.replace(new RegExp(placeholder, "g"), String(value))
      }
    }

    const messages = [
      {
        role: "system",
        content: "You are a focused micro-agent. Respond only with the requested output format, no additional text.",
      },
      { role: "user", content: prompt },
    ]

    const response = await client.chatCompletion({
      model,
      messages,
      temperature: 0.7,
      maxTokens: 500,
    })

    return response
  }
}
