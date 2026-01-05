# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

MAKER (Maximal Agentic decomposition, first-to-ahead-by-K Error correction, and Red-flagging) is a Python framework implementing the algorithms from the paper "Solving a Million-Step LLM Task with Zero Errors" (arXiv:2511.09030). It enables solving complex multi-step tasks with high reliability using LLM micro-agents.

## Commands

```bash
# Install dependencies
pip install -r requirements.txt

# Run the interactive CLI
python maker_cli.py

# Run the Towers of Hanoi example (requires OPENAI_API_KEY)
python examples/towers_of_hanoi/main.py
```

## Environment Variables

- `OPENROUTER_API_KEY` - Required for CLI and decomposer (OpenRouter access)
- `OPENAI_API_KEY` - Required for Towers of Hanoi example (uses OpenAI directly)

## Architecture

### Core Algorithms (`maker/algorithms.py`)

Three main functions implementing the MAKER paper's algorithms:

1. **`generate_solution()`** - Orchestrates multi-step task execution by iterating through steps and applying voting
2. **`do_voting()`** - Implements first-to-ahead-by-k voting: continues sampling until one candidate has k more votes than any other
3. **`get_vote()`** - Samples from LLM with red-flag checking; resamples until valid response obtained

Supporting functions:
- `create_red_flag_checker()` - Factory for creating red-flag validators (checks response length and format)
- `estimate_kmin()` - Estimates minimum k value for target success rate using paper's Equation 14

### OpenRouter Integration (`maker/openrouter.py`)

- `OpenRouterClient` - API client for OpenRouter LLM access
- `estimate_cost()` - Calculates expected cost based on steps, k value, and model pricing
- `OPENROUTER_MODELS` - Dict of available models with pricing info

### Task Decomposition (`maker/decomposer.py`)

- `TaskDecomposer` - Uses LLM to automatically break tasks into micro-steps following MAD (Maximal Agentic Decomposition) principle
- `create_micro_agent_from_decomposition()` - Factory to create callable micro-agents from decomposition output

### Data Flow

1. User describes task via CLI or programmatic API
2. `TaskDecomposer` breaks task into atomic steps with micro-agent prompts
3. `estimate_cost()` calculates expected LLM calls and cost
4. `generate_solution()` executes task using voting mechanism
5. Each step uses `do_voting()` which calls `get_vote()` multiple times until consensus

### Key Concepts

- **Micro-agents**: LLM instances with focused, single-step prompts
- **First-to-ahead-by-k voting**: A result wins when it has k more votes than runner-up
- **Red-flagging**: Discard responses that are too long or incorrectly formatted
- **State representation**: Passed between steps; task-specific (see Towers of Hanoi example for pegs/disks state)

## Example Implementation Pattern

See `examples/towers_of_hanoi/` for reference implementation:

- `prompts.py` - Defines micro-agent prompts with strict JSON output format
- `main.py` - Shows how to:
  - Create red-flag checker with format validator
  - Implement `_call_model()`, `_parse_action()`, `_parse_next_state()`
  - Apply state transitions between steps
