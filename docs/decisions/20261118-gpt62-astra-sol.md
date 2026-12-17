# GPT-6.2 Astra and GPT-6.2 Sol replace GPT-6 Astra and GPT-6.1 Sol (SHE-220)

## Context

OpenAI released GPT-6.2 Astra (`gpt-6.2-astra`, $8/$40 per 1M tokens) and
GPT-6.2 Sol (`gpt-6.2-sol`, $2/$10) on 2026-11-17, for ChatGPT plans, Codex and
the API. Both have a 1.05M context and 128K output
(developers.openai.com/api/docs/models/gpt-6.2-astra, /gpt-6.2-sol). OpenAI's
model list no longer shows GPT-6 Astra or GPT-6.1 Sol. No GPT-6.2 Luna exists;
GPT-6 Luna stays.

## Decision

Each new model replaces its predecessor at the same efforts, through the
`replaces` link (docs/decisions/20260930-sonnet55-gpt61-sol-and-model-successors.md):
Astra max; Sol max and ultra. GPT-6.2 Sol (max) is the Codex default. Open
chats and `INCLUDED_MODELS` entries naming the old ids (the demo box's
`gpt-6.1-sol-max`) move to the successor.

## Evidence (2026-11-18)

- ChatGPT login, codex-cli 0.170.0: 6.2 Sol max, 6.2 Sol ultra and 6.2 Astra max answer.
- 6.2 Sol max answers on 0.166.0 to 0.169.1; 0.159.2 to 0.165.0 refuse it
  ("not supported when using Codex with a ChatGPT account"). So Codex >= 0.166.
- OpenAI API key (the demo box's): both answer at max effort.
- Same Sol price, so the demo's cost per visit does not change.

## Revisit when

- OpenAI ships a GPT-6.2 Luna, or retires GPT-6 Luna.
- A 6.2 model turns out worse than its predecessor at real work: re-add the
  predecessor beside it.

## Consequences

A box whose Codex is older than 0.166 and has automatic updates off gets a
refusal on the new models until Codex is updated (the installer leaves an
existing Codex alone and logs how to update it).
