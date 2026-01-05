# MAKER Framework Integration into OpenCode

## Overview

This document describes the integration of the MAKER framework (Maximal Agentic decomposition, first-to-ahead-by-K Error correction, and Red-flagging) into OpenCode as a callable tool. The implementation enables Opus 4.5 to delegate multi-step tasks to a local model for cost-effective, reliable execution.

## Implementation Status

### Completed

| Component | File | Status |
|-----------|------|--------|
| Core Types | `src/maker/types.ts` | Done |
| Voting Algorithm | `src/maker/algorithms.ts` | Done |
| Task Decomposer | `src/maker/decomposer.ts` | Done |
| Module Exports | `src/maker/index.ts` | Done |
| MAKER Tool | `src/tool/maker.ts` | Done |
| Tool Description | `src/tool/maker.txt` | Done |
| Micro-Agent | `src/agent/maker-micro.ts` | Done |
| Config Schema | `src/config/config.ts` | Done |
| Agent Registry | `src/agent/agent.ts` | Done |
| Tool Registry | `src/tool/registry.ts` | Done |
| TypeScript Build | - | Passing |

### Partially Complete

| Component | Status | Notes |
|-----------|--------|-------|
| Tool Execution Bridge | Stub | `executeToolCall()` logs but doesn't execute real tools |
| User Approval Flow | Stub | Proceeds automatically, no actual pause for approval |
| Session Cleanup | Skipped | Micro-sessions are created but not cleaned up |

### Not Yet Implemented

| Component | Notes |
|-----------|-------|
| Real tool execution | Need to wire up to OpenCode's actual tool system |
| Streaming progress | Could emit progress events during execution |
| Error recovery | Currently continues on error, could be smarter |
| Cost estimation | OpenRouter cost estimation not integrated |

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                        Opus 4.5 (Cloud)                         │
│              Full 200k context, planning & review               │
└─────────────────────────┬───────────────────────────────────────┘
                          │ Calls maker tool
                          ▼
┌─────────────────────────────────────────────────────────────────┐
│                      MakerTool (Orchestrator)                   │
│                     src/tool/maker.ts                           │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐              │
│  │ Decompose   │→ │  Approve    │→ │  Execute    │              │
│  │   Task      │  │   Plan      │  │   Steps     │              │
│  └─────────────┘  └─────────────┘  └─────────────┘              │
└─────────────────────────┬───────────────────────────────────────┘
                          │ For each step
                          ▼
┌─────────────────────────────────────────────────────────────────┐
│                    Voting Loop (doVoting)                       │
│                   src/maker/algorithms.ts                       │
│                                                                 │
│   ┌──────────┐    ┌──────────┐    ┌──────────┐                  │
│   │ Vote 1   │    │ Vote 2   │    │ Vote N   │   Until winner   │
│   │ (Local)  │    │ (Local)  │    │ (Local)  │   has k-ahead    │
│   └──────────┘    └──────────┘    └──────────┘                  │
└─────────────────────────┬───────────────────────────────────────┘
                          │ Winning action
                          ▼
┌─────────────────────────────────────────────────────────────────┐
│                   Tool Execution (stub)                         │
│                  executeToolCall()                              │
└─────────────────────────────────────────────────────────────────┘
```

---

## Files Created/Modified

### New Files

```
packages/opencode/src/
├── maker/
│   ├── types.ts          # TypeScript interfaces (MakerStep, MakerDecomposition, etc.)
│   ├── algorithms.ts     # Core algorithms (doVoting, getVote, createRedFlagChecker)
│   ├── decomposer.ts     # TaskDecomposer class for breaking down tasks
│   └── index.ts          # Namespace exports
├── tool/
│   ├── maker.ts          # MakerTool orchestrator
│   └── maker.txt         # Tool description for LLM
└── agent/
    └── maker-micro.ts    # Micro-agent system prompt
```

### Modified Files

```
packages/opencode/src/
├── config/config.ts      # Added maker config schema
├── agent/agent.ts        # Added maker-micro agent definition
└── tool/registry.ts      # Registered MakerTool
```

---

## Configuration

Add to your OpenCode config (`~/.config/opencode/config.json` or `.opencode/config.json`):

```json
{
  "maker": {
    "enabled": true,
    "k": 3,
    "maxResponseTokens": 500,
    "planningModel": "anthropic/claude-sonnet-4-20250514",
    "executionModel": "ollama/devstral-small",
    "requireApproval": true,
    "maxVotesPerStep": 50,
    "redFlags": {
      "maxTokens": 500,
      "requireJson": true
    }
  }
}
```

### Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | boolean | `true` | Enable/disable MAKER tool |
| `k` | number | `3` | Voting margin required (first-to-ahead-by-k) |
| `maxResponseTokens` | number | `500` | Max tokens for micro-agent responses |
| `planningModel` | string | default model | Model for task decomposition |
| `executionModel` | string | `ollama/devstral-small` | Model for step execution |
| `requireApproval` | boolean | `true` | Require user approval before execution |
| `maxVotesPerStep` | number | `50` | Safety limit on votes per step |
| `redFlags.maxTokens` | number | `500` | Max response length before red-flag |
| `redFlags.requireJson` | boolean | `true` | Require valid JSON tool call |

---

## How It Works

### 1. Task Decomposition (MAD)

When Opus calls the `maker` tool, the orchestrator first decomposes the task into atomic steps using Maximal Agentic Decomposition:

```typescript
const decomposition = await decomposer.decomposeTask(
  "Add error handling to the API endpoint",
  "All errors are caught and logged properly"
)
// Returns: { steps: [...], k_recommended: 3 }
```

### 2. First-to-Ahead-by-K Voting

For each step, multiple micro-agents vote on the action to take:

```typescript
const { action } = await doVoting(
  state,           // Current orchestrator state
  modelCallable,   // Function to call the local model
  k,               // Voting margin (e.g., 3)
  parseToolCall,   // Parser for tool call JSON
  updateState,     // State transition function
  checkRedFlags,   // Red-flag validator
  maxVotes         // Safety limit
)
```

A response wins when it has `k` more votes than any other candidate.

### 3. Red-Flag Checking

Responses are validated before counting:
- Must be under `maxResponseTokens` length
- Must be valid JSON with `tool` and `input` fields
- Invalid responses are discarded and resampled

### 4. Tool Execution

The winning action is executed (currently stubbed):

```typescript
const result = await executeToolCall(action, sessionID, messageID)
// Returns: { success: boolean, output: string }
```

---

## Usage

### From Opus (Natural Language)

```
Use the maker tool to refactor the authentication module into smaller functions
```

### Programmatic

```typescript
import { MakerTool } from "./tool/maker"

const tool = await MakerTool.init({})
const result = await tool.execute({
  task_summary: "Add input validation to all API endpoints",
  success_criteria: "All endpoints validate their inputs",
  context_files: ["src/api/routes.ts"]
}, context)
```

---

## Testing

### 1. Build

```bash
cd opencode-1.1.1
bun install
bun run typecheck
bun run --cwd packages/opencode build
```

### 2. Run OpenCode

```bash
cd packages/opencode
bun run dev
```

### 3. Test MAKER Tool

In the OpenCode CLI:
```
Use the maker tool to add a TODO comment to src/index.ts
```

### 4. Verify Ollama (for local execution)

```bash
# Install and run Ollama
ollama serve

# Pull a model
ollama pull devstral-small

# Test it
ollama run devstral-small "Hello"
```

---

## Next Steps

### Priority 1: Wire Up Tool Execution

The `executeToolCall` function in `maker.ts` currently just logs. To make it functional:

```typescript
async function executeToolCall(
  action: MakerAction,
  sessionID: string,
  messageID: string,
): Promise<{ success: boolean; output: string }> {
  // TODO: Call actual OpenCode tool system
  // Something like:
  // const tool = await ToolRegistry.get(action.tool)
  // const result = await tool.execute(action.input, ctx)
  // return { success: true, output: result.output }
}
```

### Priority 2: User Approval UI

Currently `requireApproval` doesn't actually pause. Need to:
1. Emit the decomposition plan
2. Wait for user confirmation
3. Then proceed with execution

### Priority 3: Progress Streaming

Add real-time progress updates during execution:
- Current step
- Vote counts
- Completed actions

---

## Algorithm Reference

From the MAKER paper (arXiv:2511.09030):

### First-to-Ahead-by-K Voting

```
while max_votes < k + second_max_votes:
    response = get_vote(state)
    action = parse(response)
    votes[action] += 1
return action with max votes
```

### Red-Flag Checking

```
if len(response) > max_tokens:
    return INVALID
if not valid_json(response):
    return INVALID
return VALID
```

### K Recommendation

```
k_min = ceil(ln(steps / (1 - success_rate)) / (2 * ln(1/p_e)))
```

Where `p_e` is the per-step error probability.

---

## Troubleshooting

### "MAKER framework is disabled"
Set `maker.enabled: true` in config.

### Voting never converges
- Increase `maxVotesPerStep`
- Lower `k` value
- Check if model is returning valid JSON

### Red-flag rejections
- Increase `maxResponseTokens`
- Check model is following JSON format
- Review micro-agent prompt

### Model not found
- Ensure Ollama is running: `ollama serve`
- Pull the model: `ollama pull devstral-small`
- Check model name matches config exactly

---

## License

MIT - Same as OpenCode
