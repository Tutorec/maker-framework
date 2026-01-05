# PRD: MAKER Framework Integration into OpenCode

## Document Purpose

This PRD is intended for AI agents to understand and implement the integration of the MAKER framework into OpenCode. It provides technical specifications, architectural decisions, and implementation requirements.

**Key Principle**: MAKER is integrated as a **tool** that Opus 4.5 can summon (like TaskTool spawns agents). The MAKER algorithms are ported faithfully from Python to TypeScript with no modifications to the core logic.

---

## 1. Project Overview

### 1.1 Objective

Integrate the MAKER (Maximal Agentic decomposition, first-to-ahead-by-K Error correction, and Red-flagging) framework into OpenCode to enable reliable execution of complex multi-step coding tasks using a local LLM while leveraging a cloud-based frontier model for planning and review.

### 1.2 Problem Statement

- Cloud-based frontier models (Opus 4.5) are expensive for high-volume tool calls
- Local models are cheaper but less reliable for complex reasoning
- Current agentic systems fail on long tasks due to error accumulation
- No existing solution combines cloud planning with local execution using consensus voting

### 1.3 Solution

A hybrid architecture where:
- Opus 4.5 (cloud) handles conversation, task decomposition, and final review
- Local LLM (GPT-OSS 20B, Devstral 2 Small) handles execution with MAKER voting
- OpenCode's existing tool system (edit, bash, read, etc.) provides the execution layer
- MAKER's voting mechanism ensures local model reliability

---

## 2. MAKER Framework Specification

### 2.1 Core Algorithms

Source: `maker/algorithms.py`

#### 2.1.1 generate_solution

```
function generate_solution(initial_state, model, k, num_steps, parse_action, parse_next_state, check_red_flags):
    actions = []
    current_state = initial_state

    for step in range(num_steps):
        action, next_state = do_voting(current_state, model, k, parse_action, parse_next_state, check_red_flags)
        actions.append(action)
        current_state = next_state

    return actions
```

Purpose: Orchestrates the complete task by iterating through steps and collecting consensus actions.

#### 2.1.2 do_voting

```
function do_voting(state, model, k, parse_action, parse_next_state, check_red_flags):
    vote_counts = {}

    while true:
        action, next_state = get_vote(state, model, parse_action, parse_next_state, check_red_flags)

        action_key = hash(action)
        vote_counts[action_key] += 1

        max_votes = max(vote_counts.values())
        second_max = second_highest(vote_counts.values()) or 0

        if max_votes >= k + second_max:
            return winning_action, next_state
```

Purpose: Implements first-to-ahead-by-k voting. Continues sampling until one candidate has k more votes than any other.

Key property: A result wins when `votes(winner) >= k + votes(runner_up)`

#### 2.1.3 get_vote

```
function get_vote(state, model, parse_action, parse_next_state, check_red_flags):
    while true:
        response = model(state)

        if not check_red_flags(response):
            action = parse_action(response)
            next_state = parse_next_state(response)
            return action, next_state

        # Red flag detected, resample
```

Purpose: Samples from LLM with red-flag filtering. Resamples until valid response obtained.

#### 2.1.4 Red Flags

Two types of red flags (from paper):
1. **Length red flag**: Response exceeds max_tokens threshold
2. **Format red flag**: Response does not match required format (e.g., invalid JSON, missing fields)

### 2.2 Key Parameters

| Parameter | Description | Recommended Value |
|-----------|-------------|-------------------|
| k | Voting threshold (first-to-ahead-by-k) | 2-5 depending on task size |
| max_tokens | Red flag threshold for response length | 500-750 tokens |
| per_step_success_rate | Expected accuracy of local model per step | 0.7-0.9 |

### 2.3 k_min Estimation

From paper (Equation 14):
```
k_min = ln(t^(-1/s) - 1) / ln((1-p)/p)
```

Where:
- t = target overall success rate (e.g., 0.9)
- s = number of steps
- p = per-step success rate

Practical guidelines:
- steps < 100: k = 2
- steps < 1000: k = 3
- steps < 10000: k = 4
- steps >= 10000: k = 5

---

## 3. OpenCode Architecture Reference

### 3.1 Relevant Source Files

Base path: `opencode-1.1.1/packages/opencode/src/`

| File | Purpose | Relevance |
|------|---------|-----------|
| `session/processor.ts` | Handles LLM streaming and tool execution | Primary integration point for voting loop |
| `session/llm.ts` | LLM call abstraction | Needs voting wrapper |
| `session/index.ts` | Session management | State management between steps |
| `agent/agent.ts` | Agent definitions | Add MAKER agent type |
| `provider/provider.ts` | Multi-provider LLM support | Local model configuration |
| `tool/tool.ts` | Tool registry | No changes needed |
| `tool/edit.ts` | File editing | Used by MAKER execution |
| `tool/bash.ts` | Command execution | Used by MAKER execution |
| `tool/read.ts` | File reading | Used by MAKER execution |
| `config/config.ts` | Configuration schema | Add MAKER config block |
| `command/index.ts` | Slash commands | Add /maker command |

### 3.2 Current Tool Execution Flow

Location: `session/processor.ts:44-400`

```
SessionProcessor.process(streamInput):
    while true:
        stream = LLM.stream(streamInput)

        for value in stream.fullStream:
            switch value.type:
                case "tool-call":
                    # Record tool call
                    toolcalls[value.toolCallId] = part

                case "tool-result":
                    # Update with result
                    Session.updatePart({...match, state: {status: "completed", output: value.output}})

                case "finish-step":
                    # Step complete, check if more steps needed

        # Continue loop if more tool calls needed
```

### 3.3 Provider System

Location: `provider/provider.ts`

OpenCode already supports OpenAI-compatible providers via `@ai-sdk/openai-compatible`.

Ollama integration:
```jsonc
{
  "provider": {
    "ollama": {
      "npm": "@ai-sdk/openai-compatible",
      "api": "http://localhost:11434/v1",
      "env": ["OLLAMA_API_KEY"],
      "models": {
        "gpt-oss-20b": {...}
      }
    }
  }
}
```

### 3.4 Agent System

Location: `agent/agent.ts`

Agents are defined with:
- `name`: Identifier
- `mode`: "primary" | "subagent" | "all"
- `model`: Optional model override (providerID/modelID)
- `prompt`: System prompt
- `permission`: Tool permissions
- `options`: Additional config

### 3.5 Task Delegation

Location: `tool/task.ts`

The TaskTool spawns child sessions with:
- Separate session ID
- Inherited or overridden model
- Restricted permissions
- Result aggregation back to parent

---

## 4. Integration Architecture

### 4.1 High-Level Flow

```
┌─────────────────────────────────────────────────────────────────┐
│  PHASE 1: CONVERSATION (Opus 4.5 via API)                       │
│  ├── User interacts with OpenCode normally                      │
│  ├── Primary agent: Opus 4.5 (cloud)                            │
│  ├── Brainstorm, discuss, clarify requirements                  │
│  └── User and agent agree on task to execute                    │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼ User says "execute" or /maker run
┌─────────────────────────────────────────────────────────────────┐
│  PHASE 2: DECOMPOSITION (Opus 4.5 calls MakerTool)              │
│  ├── MakerTool invokes TaskDecomposer                           │
│  ├── Generates MakerDecomposition object:                       │
│  │   ├── List of atomic micro-steps                             │
│  │   ├── Micro-agent prompt template per step type              │
│  │   ├── Context needed per step (file excerpts, not full)      │
│  │   ├── State schema                                           │
│  │   └── Recommended k value                                    │
│  └── Shows decomposition to user for approval                   │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│  PHASE 3: EXECUTION (Local Model via Ollama)                    │
│  ├── For each step in decomposition:                            │
│  │   └── do_voting() loop:                                      │
│  │       ├── Spawn ephemeral micro-session (local model)        │
│  │       ├── Micro-agent receives MINIMAL context (see 4.5)     │
│  │       ├── Micro-agent proposes ONE tool call                 │
│  │       ├── Check red flags (length, format)                   │
│  │       ├── If valid: count vote for that tool call            │
│  │       ├── Repeat until k-ahead consensus                     │
│  │       └── Execute winning tool call via OpenCode tools       │
│  └── Update state, move to next step                            │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│  PHASE 4: REVIEW (Opus 4.5)                                     │
│  ├── Receives execution log + file diffs                        │
│  ├── Verifies completion criteria                               │
│  ├── Reports issues or success to user                          │
│  └── Handles any follow-up                                      │
└─────────────────────────────────────────────────────────────────┘
```

### 4.2 Two-Layer Memory Architecture

**Critical**: Micro-agents must NOT inherit full conversation context. This would bloat to 32k and cause hallucination.

```
┌───────────────────────────────────────────────────────────────┐
│  OPUS LAYER (Full Context - 200k)                             │
│  ├── Complete conversation history                            │
│  ├── Full decomposition rationale                             │
│  ├── All file contents available                              │
│  └── Reviews entire execution log                             │
└───────────────────────────────────────────────────────────────┘
                              │
                    Compressed handoff (step definition)
                              │
                              ▼
┌───────────────────────────────────────────────────────────────┐
│  MICRO-AGENT LAYER (Minimal Context - 4-6k tokens)            │
│  ├── Step objective only                                      │
│  ├── Relevant file excerpts only (not full files)             │
│  ├── Last 2-3 action summaries only                           │
│  └── NO history, NO reasoning, NO conversation                │
└───────────────────────────────────────────────────────────────┘
```

Opus does the **thinking**. Micro-agents do the **doing**.

### 4.3 State Representation

**Orchestrator state** (maintained by MakerTool, not passed to micro-agents):
```typescript
interface MakerOrchestratorState {
  step_index: number;
  total_steps: number;
  decomposition: MakerDecomposition;
  files: Map<string, string>;           // path → current content
  completed_actions: Array<{
    step: number;
    tool: string;
    target: string;                     // e.g., "src/foo.ts:45-60"
    outcome: "success" | "error";
  }>;
  execution_log: string[];              // For review phase
}
```

**Micro-agent context** (what each micro-agent actually receives):
```typescript
interface MicroAgentContext {
  step_objective: string;               // What to do NOW
  file_excerpts: Array<{
    path: string;
    lines: [number, number];
    content: string;
  }>;
  recent_actions: Array<{               // Last 2-3 only, compressed
    tool: string;
    target: string;
    outcome: string;
  }>;
}
```

### 4.4 Tool Call as Action

In MAKER context, an "action" is a tool call:
```typescript
interface MakerAction {
  tool: string;  // "edit" | "bash" | "read" | etc.
  input: object;  // Tool-specific parameters
}
```

Voting compares actions by:
1. Same tool name
2. Same input parameters (deep equality using normalized hash)

### 4.5 Micro-Agent Context Budget

**Target: 4-6k tokens per micro-agent call** (constant, never grows)

| Component | Tokens | Notes |
|-----------|--------|-------|
| System prompt | 300 | Role + format spec |
| File excerpt 1 | 1500 | Primary file being edited |
| File excerpt 2 | 800 | Related file if needed |
| Recent actions | 400 | Last 3, compressed summaries |
| Step objective | 200 | Clear, atomic instruction |
| **Total input** | **~3200** | |
| Response budget | 800 | Tool call JSON |
| **Total** | **~4000** | Well under 32k |

**What gets EXCLUDED from micro-agent context:**
- Full conversation history with Opus
- Previous steps' reasoning or explanations
- Files not relevant to current step
- Full file contents (use excerpts only)
- Any accumulated "understanding"

### 4.6 Micro-Agent Prompt Template

```
You are executing step {step_index} of {total_steps}.

CURRENT FILE STATE:
{file_excerpts}

PREVIOUS ACTIONS:
{recent_actions_compressed}

YOUR TASK: {step_objective}

RESPOND WITH EXACTLY ONE TOOL CALL:
{
  "tool": "edit" | "bash" | "read" | "write" | "glob" | "grep",
  "input": {...}
}

NO EXPLANATION. ONLY THE TOOL CALL JSON.
```

### 4.7 Context for Steps Needing More Information

Some steps genuinely need more context (e.g., "refactor to match pattern in other file").

**Solution**: Opus pre-fetches and embeds during decomposition:

```typescript
interface StepDefinition {
  index: number;
  objective: string;
  embedded_context?: string;            // Pattern/example pre-fetched by Opus
  context_files: Array<{
    path: string;
    lines?: [number, number];           // Only these lines needed
  }>;
  expected_tool: string;
}
```

The context comes from Opus's planning, not micro-agent exploration.

---

## 5. Implementation Requirements

### 5.1 Files to ADD

| Path | Purpose |
|------|---------|
| `packages/opencode/src/maker/index.ts` | Namespace exports for MAKER module |
| `packages/opencode/src/maker/algorithms.ts` | Faithful TypeScript port of `maker/algorithms.py` |
| `packages/opencode/src/maker/decomposer.ts` | Faithful TypeScript port of `maker/decomposer.py` |
| `packages/opencode/src/maker/types.ts` | TypeScript interfaces (MakerState, MakerAction, etc.) |
| `packages/opencode/src/tool/maker.ts` | `MakerTool` - the tool Opus calls to trigger MAKER |
| `packages/opencode/src/tool/maker.txt` | Tool description (like task.txt pattern) |
| `packages/opencode/src/agent/maker-micro.ts` | Micro-agent definition for local model |

#### 5.1.1 `maker/algorithms.ts`

Direct port of `maker/algorithms.py` with NO logic changes:

```typescript
// Faithful port - same algorithm, TypeScript syntax
export function generateSolution(...) { ... }  // ← generate_solution()
export function doVoting(...) { ... }          // ← do_voting()
export function getVote(...) { ... }           // ← get_vote()
export function createRedFlagChecker(...) { ... }  // ← create_red_flag_checker()
export function estimateKmin(...) { ... }      // ← estimate_kmin()
```

#### 5.1.2 `maker/decomposer.ts`

Direct port of `maker/decomposer.py`:

```typescript
// Same prompts: DECOMPOSITION_SYSTEM_PROMPT, DECOMPOSITION_PROMPT_TEMPLATE
export class TaskDecomposer { ... }
export function createMicroAgentFromDecomposition(...) { ... }
```

#### 5.1.3 `tool/maker.ts`

The orchestrator tool that Opus 4.5 calls:

```typescript
export const MakerTool = Tool.define("maker", async () => ({
  description: "Execute task using MAKER framework with local model voting",
  parameters: z.object({
    task_summary: z.string(),
    context_files: z.array(z.string()).optional(),
  }),
  async execute(params, ctx) {
    // 1. Call TaskDecomposer (uses Opus or configured planning model)
    // 2. Show decomposition, get user approval
    // 3. For each step: run doVoting() with ephemeral micro-sessions
    // 4. Execute winning tool calls via OpenCode tools
    // 5. Call reviewer (Opus) with execution log
    // 6. Return summary
  }
}));
```

#### 5.1.4 `agent/maker-micro.ts`

```typescript
export const MakerMicroAgent: Agent.Info = {
  name: "maker-micro",
  description: "Micro-agent for MAKER execution - single step, minimal context",
  mode: "subagent",
  // Model set dynamically from config.maker.executionModel
  prompt: MICRO_AGENT_SYSTEM_PROMPT,
  permission: { /* step-relevant tools only */ },
}
```

### 5.2 Files to EDIT

| Path | Change |
|------|--------|
| `packages/opencode/src/tool/registry.ts` | Register `MakerTool` in tool list |
| `packages/opencode/src/agent/agent.ts` | Add `maker-micro` to native agents |
| `packages/opencode/src/config/config.ts` | Add `maker` config block |

#### 5.2.1 `config/config.ts`

Add to schema:
```typescript
maker: z.object({
  enabled: z.boolean().default(true),
  k: z.number().int().min(1).max(10).default(3),
  maxResponseTokens: z.number().default(500),
  executionModel: z.string().optional(),        // "ollama/devstral-small"
  requireApproval: z.boolean().default(true),   // Show decomposition before execution
  redFlags: z.object({
    maxLength: z.number().default(750),
    requireValidJson: z.boolean().default(true),
  }).optional(),
}).optional()
```

### 5.3 Files to REMOVE

None.

### 5.4 Integration Pattern (follows TaskTool)

MakerTool follows the same pattern as `tool/task.ts`:

```typescript
// Micro-session creation (like TaskTool does)
const microSession = await Session.create({
  parentID: ctx.sessionID,
  title: `MAKER step ${stepIndex}`,
  permission: [
    { permission: "todowrite", pattern: "*", action: "deny" },
    { permission: "task", pattern: "*", action: "deny" },
    // Only allow tools relevant to this step
  ],
});

// Model override for local execution
const model = {
  providerID: "ollama",
  modelID: config.maker.executionModel ?? "devstral-small",
};

// Single-turn prompt (no conversation history)
const result = await SessionPrompt.prompt({
  sessionID: microSession.id,
  model,
  agent: "maker-micro",
  parts: [{ type: "text", text: buildMicroAgentPrompt(step, context) }],
});
```

### 5.5 Voting Loop Integration

The voting loop runs OUTSIDE SessionPrompt, calling it multiple times:

```typescript
async function doVoting(step, orchestratorState, config) {
  const voteCounts = new Map();

  while (true) {
    // Build minimal context for this attempt
    const microContext = buildMicroAgentContext(step, orchestratorState);

    // Get one vote via ephemeral micro-session
    const response = await getVote(microContext, config);

    // Check red flags
    if (checkRedFlags(response, config)) continue;  // Resample

    // Parse and count vote
    const action = parseToolCall(response);
    const actionKey = hashAction(action);
    const count = (voteCounts.get(actionKey)?.count ?? 0) + 1;
    voteCounts.set(actionKey, { count, action });

    // Check for winner: first-to-ahead-by-k
    const sorted = [...voteCounts.values()].sort((a, b) => b.count - a.count);
    if (sorted[0].count >= config.k + (sorted[1]?.count ?? 0)) {
      return sorted[0].action;  // Winner!
    }
  }
}
```

---

## 6. Configuration Examples

### 6.1 Full Configuration (`opencode.jsonc`)

```jsonc
{
  "$schema": "https://opencode.ai/config.json",

  "provider": {
    "anthropic": {
      // Cloud provider for planning/review
    },
    "ollama": {
      "npm": "@ai-sdk/openai-compatible",
      "api": "http://localhost:11434/v1",
      "models": {
        "gpt-oss-20b": {
          "name": "GPT-OSS 20B",
          "limit": {
            "context": 32768,
            "output": 4096
          },
          "cost": {
            "input": 0,
            "output": 0
          },
          "tool_call": true,
          "temperature": true
        },
        "devstral-small": {
          "name": "Devstral 2 Small",
          "limit": {
            "context": 32768,
            "output": 4096
          },
          "cost": {
            "input": 0,
            "output": 0
          },
          "tool_call": true,
          "temperature": true
        }
      }
    }
  },

  "maker": {
    "enabled": true,
    "k": 3,
    "maxResponseTokens": 500,
    "planningModel": "anthropic/claude-opus-4-5-20251101",
    "executionModel": "ollama/gpt-oss-20b",
    "autoTrigger": false,
    "redFlags": {
      "maxLength": 750,
      "requireValidJson": true
    }
  },

  "agent": {
    "maker_executor": {
      "model": "ollama/gpt-oss-20b",
      "mode": "subagent",
      "description": "Executes micro-steps with MAKER voting consensus"
    }
  }
}
```

### 6.2 Environment Setup

```bash
# Cloud provider (planning/review)
export ANTHROPIC_API_KEY="sk-..."

# Local Ollama (execution)
# Ollama runs locally, no API key needed
# Ensure model is pulled: ollama pull gpt-oss-20b
```

---

## 7. Execution Flow Detail

### 7.1 Decomposition Output Format

Uses same format as `maker/decomposer.py`:

```typescript
interface MakerDecomposition {
  estimated_steps: number;
  k_recommended: number;           // Based on estimate_parameters()

  step_types: Array<{
    name: string;                  // e.g., "file_edit", "command_run"
    description: string;
    frequency: string;
    micro_agent_prompt: string;    // Template with {placeholders}
    output_format: string;         // Expected JSON structure
    red_flag_indicators: string[];
  }>;

  execution_order: string;         // Description of sequencing
  state_representation: string;    // How to track progress

  // OpenCode-specific additions:
  steps: Array<{
    index: number;
    step_type: string;             // References step_types[].name
    objective: string;
    context_files: Array<{
      path: string;
      lines?: [number, number];
    }>;
    embedded_context?: string;     // Pre-fetched patterns/examples
    expected_tool: string;
  }>;
}
```

### 7.2 Voting Loop Implementation

```typescript
async function doVoting(
  state: MakerState,
  step: MakerStep,
  config: MakerConfig,
  tools: ToolRegistry
): Promise<{action: MakerAction, nextState: MakerState}> {

  const voteCounts = new Map<string, {count: number, action: MakerAction, state: MakerState}>();

  while (true) {
    const vote = await getVote(state, step, config, tools);

    if (vote === null) continue;  // Red-flagged, retry

    const actionKey = hashAction(vote.action);
    const existing = voteCounts.get(actionKey);

    if (existing) {
      existing.count++;
    } else {
      voteCounts.set(actionKey, {count: 1, action: vote.action, state: vote.nextState});
    }

    // Check for winner
    const sorted = [...voteCounts.values()].sort((a, b) => b.count - a.count);
    const maxVotes = sorted[0].count;
    const secondMax = sorted[1]?.count ?? 0;

    if (maxVotes >= config.k + secondMax) {
      return {action: sorted[0].action, nextState: sorted[0].state};
    }
  }
}
```

### 7.3 Red Flag Checking

```typescript
function checkRedFlags(response: string, config: MakerConfig): boolean {
  // Returns true if red flag detected (response should be discarded)

  // Length check
  const tokenCount = estimateTokens(response);
  if (tokenCount > config.maxResponseTokens) {
    return true;
  }

  // Format check
  if (config.redFlags.requireValidJson) {
    try {
      const parsed = JSON.parse(response);
      if (!isValidToolCall(parsed)) {
        return true;
      }
    } catch {
      return true;
    }
  }

  // Custom validators
  for (const validator of config.redFlags.customValidators ?? []) {
    if (!runValidator(validator, response)) {
      return true;
    }
  }

  return false;
}
```

### 7.4 Cost Structure

| Phase | Model | Calls | Cost |
|-------|-------|-------|------|
| Decompose | Opus 4.5 (or Gemini Flash) | 1 | ~$0.05-0.15 |
| Execute | Local (Ollama) | ~(2k-1) × steps | $0.00 |
| Review | Opus 4.5 | 1 | ~$0.02-0.05 |

**Example: 100 steps with k=3**
- Cloud calls: 2 (decompose + review)
- Local calls: ~500 (100 steps × 5 avg votes)
- Total cost: ~$0.10-0.20

---

## 8. Risks and Mitigations

| Risk | Mitigation |
|------|------------|
| Correlated errors (local model fails same way every time) | Use temperature 0.1-0.3; increase k for critical steps |
| Context bloat in micro-agents | Enforce 4-6k token budget; exclude history |
| Tool call hashing collisions | Use deep equality on normalized input objects |
| Runaway voting (no consensus) | Add max_votes_per_step cap (~50); escalate to Opus |
| Ollama connection failure | Graceful retry with exponential backoff; preserve partial progress |
| State drift between steps | File content snapshots are source of truth, not action history |

---

## 9. Hardware Requirements

### 9.1 Local Execution Environment

Target hardware: NVIDIA RTX 5060 Ti 16GB

| Model | VRAM Usage | Context | Speed |
|-------|------------|---------|-------|
| GPT-OSS 20B Q4_K_M | ~15GB | 60K | 42+ t/s |
| Devstral 2 Small 24B Q4 | ~14GB | 32K | 30+ t/s |
| Mistral Small Q4 | ~12GB | 32K | 30+ t/s |

### 9.2 Ollama Configuration

```bash
# Set context length for MAKER
export OLLAMA_CONTEXT_LENGTH=32768

# Start Ollama
ollama serve

# Pull model
ollama pull gpt-oss-20b  # or appropriate model name
```

---

## 10. Success Criteria

### 10.1 Functional Requirements

1. User can converse with OpenCode using Opus 4.5
2. User can trigger MAKER execution via command or natural language
3. Task decomposition generates valid MAKER configuration
4. Voting loop executes with local model
5. Red flags correctly filter invalid responses
6. Tool calls execute via OpenCode's existing tools
7. Review phase summarizes changes
8. User receives completion report

### 10.2 Performance Requirements

1. Voting should reach consensus within 2k-1 calls on average (for k=3, ~5 calls)
2. Local model inference should maintain >15 t/s
3. Total execution time for 100-step task should be <30 minutes
4. Memory usage should not exceed 15GB VRAM

### 10.3 Reliability Requirements

1. Error rate on 1000-step task should be <1% (per MAKER paper)
2. Red flag detection should catch >95% of malformed responses
3. System should gracefully handle Ollama connection failures
4. Partial progress should be preserved on interruption

---

## 11. Out of Scope

1. Training or fine-tuning local models
2. Distributed execution across multiple GPUs
3. Real-time collaboration features
4. GUI modifications to OpenCode
5. Support for non-Ollama local inference
6. Automatic model selection/downloading

---

## 12. Dependencies

### 12.1 External

- Ollama (local inference server)
- Local LLM model (GPT-OSS 20B, Devstral, or similar)
- Anthropic API access (for Opus 4.5)

### 12.2 Internal

- OpenCode 1.1.1+ source code
- MAKER framework algorithms (reference implementation in Python)
- Bun runtime 1.3.5+

---

## 13. Glossary

| Term | Definition |
|------|------------|
| MAKER | Maximal Agentic decomposition, first-to-ahead-by-K Error correction, and Red-flagging |
| k | Voting threshold - winner needs k more votes than runner-up |
| First-to-ahead-by-k | Voting terminates when one action has k+ more votes than any other |
| Red flag | Indicator that LLM response should be discarded (too long, wrong format) |
| Micro-agent | LLM instance with minimal, focused context for single step execution |
| MAD | Maximal Agentic Decomposition - breaking tasks into smallest possible steps |
| Tool call | Structured request to execute a tool (edit, bash, read, etc.) |
| Consensus | Agreement among multiple LLM samples on same action |
| Ephemeral session | Short-lived child session for single micro-agent vote |
| Orchestrator state | Full execution state maintained by MakerTool, not passed to micro-agents |
| Context budget | Maximum tokens allowed for micro-agent context (~4-6k) |
| Two-layer memory | Architecture where Opus has full context, micro-agents have minimal context |

---

## 14. References

1. MAKER Paper: "Solving a Million-Step LLM Task with Zero Errors" (arXiv:2511.09030)
2. OpenCode Repository: https://github.com/anomalyco/opencode
3. MAKER Framework Implementation: `maker/` directory in this repository
4. Ollama Documentation: https://ollama.ai/docs

---

## Document Metadata

- Version: 2.0
- Created: 2026-01-04
- Updated: 2026-01-05
- Purpose: AI-readable implementation specification
- Target: Integration of MAKER framework into OpenCode as a callable tool

### Changelog

**v2.0 (2026-01-05)**
- Added two-layer memory architecture (Opus full context vs micro-agent minimal context)
- Added micro-agent context budget (4-6k tokens, constant)
- Clarified that MAKER is integrated as a Tool (like TaskTool pattern)
- Updated file list: ADD 7 files, EDIT 3 files, REMOVE none
- Added faithful TypeScript port requirement (no algorithm changes)
- Added risks and mitigations section
- Added cost structure breakdown
- Added context exclusion rules to prevent bloat/hallucination

**v1.0 (2026-01-04)**
- Initial specification
