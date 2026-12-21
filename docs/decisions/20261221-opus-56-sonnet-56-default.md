# Opus 5.6 and Sonnet 5.6 join the catalog; Opus 5.6 is the default

Date: 2026-12-21

## Context

Anthropic released Claude Opus 5.6 and Sonnet 5.6 on 2026-12-21
(API ids `claude-opus-5-6`, `claude-sonnet-5-6`; source: platform.claude.com
model overview and the Opus 5.6 model page). Pricing is unchanged from 5.5:
Opus $4/$20, Sonnet $2/$10 per million tokens, 1M context, 128K output.
Anthropic says Sonnet 5.6 is the new Free-plan default and that Opus 5.6's
general release was partly held back for stronger safeguards; flagged
requests are rerouted to earlier models.

## Decision

- Add both models to `config/models.json`. Neither replaces the other:
  Anthropic kept 5.5 live, so 5.5 stays in the dropdown and existing tabs
  pinned to it keep working.
- Make Opus 5.6 the Claude default (`DEFAULT_CLAUDE_MODEL`, and the cockpit's
  initial and fallback model). Same price as 5.5, and Anthropic positions it
  above 5.5 on coding.
- Leave the Python-side model pins (`tiers.py` COO model, the memory-exam
  model, the portable export fallback) on 5.5. They are not the user's choice
  of model and changing them is a separate decision.

## Measured

- Claude Code 2.1.353 (the owner's box before this change): both ids answer,
  with an `unrecognized_model` warning.
- Claude Code 2.1.354 (npm latest, 2026-12-21): both ids answer with no
  warning, one-word turn each, over a subscription login.
- Cockpit suite (`npm test`): 717 pass, 0 fail, 1 skipped. Python suite
  (`pytest`): 2189 passed, 1 skipped.

## Consequences

- Opus 5.6 needs 30-day data retention unless the organization has zero data
  retention; an API-key account in such an organization gets a 400 for it.
  Users on 5.5 are unaffected, and a new chat that hits this can pick 5.5.
- Fresh installs get the newest Claude Code from the installer; boxes with
  `AUTO_UPDATE` off must run `claude update` to get the warning-free 2.1.354.

## Revisit when

- Anthropic changes the default guidance, or Opus 5.6's safeguards reroute
  common coding work to 5.5 (watch the cockpit's turn errors).
- An API-key account reports the retention 400 on the default.
