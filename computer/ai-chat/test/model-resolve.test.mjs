import { test } from "node:test";
import assert from "node:assert/strict";

import { isKnownModel, resolveModelId, piDefaultModel } from "../lib/model-catalog.mjs";
import {
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_CODEX_MODEL,
  DEFAULT_ANTIGRAVITY_MODEL,
} from "../lib/constants.mjs";

// A model dropped from the catalog (renamed/removed) must not strand a saved
// tab on a dead pin the picker can't select — it resolves to the family default.
// Regression for the Opus 4.8 -> Opus 5 catalog swap.

test("orphaned Claude model resolves to the Claude default", () => {
  assert.equal(isKnownModel("claude-opus-4-8"), false);
  assert.equal(resolveModelId("claude-opus-4-8"), DEFAULT_CLAUDE_MODEL);
});

test("known models pass through untouched (by id and by cli form)", () => {
  // catalog id
  assert.equal(resolveModelId("claude-fable-5-2"), "claude-fable-5-2");
  assert.equal(resolveModelId("claude-sonnet-5-5"), "claude-sonnet-5-5");
  // the current default is itself a known model
  assert.equal(resolveModelId(DEFAULT_CLAUDE_MODEL), DEFAULT_CLAUDE_MODEL);
  // cli-form id (catalog id is gpt-6.2-sol-max) is still a known model
  assert.equal(isKnownModel("gpt-6.2-sol"), true);
  assert.equal(resolveModelId("gpt-6.2-sol"), "gpt-6.2-sol");
});

test("Opus 5.6 and Sonnet 5.6 are offered, the default is Opus 5.6, and 5.5 stays available", () => {
  // Anthropic released both on 2026-12-21 and kept 5.5 live: neither replaces the other.
  assert.equal(DEFAULT_CLAUDE_MODEL, "claude-opus-5-6");
  assert.equal(isKnownModel("claude-opus-5-6"), true);
  assert.equal(isKnownModel("claude-sonnet-5-6"), true);
  assert.equal(resolveModelId("claude-sonnet-5-6"), "claude-sonnet-5-6");
  assert.equal(isKnownModel("claude-opus-5-5"), true);
  assert.equal(resolveModelId("claude-opus-5-5"), "claude-opus-5-5");
  assert.equal(resolveModelId("claude-sonnet-5-5"), "claude-sonnet-5-5");
});

test("a retired model moves to the model that replaced it, not the family flagship", () => {
  // Sonnet 5 -> Sonnet 5.5 (not Opus 5.5, the Claude default): a fast-tier tab
  // stays fast-tier. GPT-6 Sol -> GPT-6.1 Sol at the SAME effort.
  assert.equal(isKnownModel("claude-sonnet-5"), false);
  assert.equal(resolveModelId("claude-sonnet-5"), "claude-sonnet-5-5");
  assert.equal(resolveModelId("gpt-6-sol-ultra"), "gpt-6.2-sol-ultra");
  assert.equal(resolveModelId("gpt-6-sol-max"), "gpt-6.2-sol-max");
  assert.equal(resolveModelId("gpt-6-sol"), "gpt-6.2-sol-max", "cli-form id of a retired model");
  // GPT-6.1 Sol -> GPT-6.2 Sol and GPT-6 Astra -> GPT-6.2 Astra (SHE-220), same effort.
  assert.equal(isKnownModel("gpt-6.1-sol-max"), false);
  assert.equal(resolveModelId("gpt-6.1-sol-ultra"), "gpt-6.2-sol-ultra");
  assert.equal(resolveModelId("gpt-6.1-sol-max"), "gpt-6.2-sol-max");
  assert.equal(resolveModelId("gpt-6.1-sol"), "gpt-6.2-sol-max", "cli-form id of a retired model");
  assert.equal(resolveModelId("gpt-6-astra-max"), "gpt-6.3-astra-max");
  assert.equal(resolveModelId("gpt-6-astra"), "gpt-6.3-astra-max");
  // GPT-6.2 Astra -> GPT-6.3 Astra (SHE-241), same effort; a chain of successors
  // lands on the newest.
  assert.equal(isKnownModel("gpt-6.2-astra-max"), false);
  assert.equal(isKnownModel("gpt-6.3-astra-max"), true);
  assert.equal(resolveModelId("gpt-6.2-astra-max"), "gpt-6.3-astra-max");
  assert.equal(resolveModelId("gpt-6.2-astra"), "gpt-6.3-astra-max", "cli-form id of a retired model");
  // Haiku 4.5 -> Haiku 5.5 (SHE-127): a cheap-tier tab stays cheap-tier.
  assert.equal(isKnownModel("claude-haiku-4-5-20251001"), false);
  assert.equal(resolveModelId("claude-haiku-4-5-20251001"), "claude-haiku-5-5");
  assert.equal(resolveModelId("claude-haiku-4-5"), "claude-haiku-5-5");
  // Fable 5.1 -> Fable 5.2 (SHE-154): the flagship tab stays on the flagship.
  assert.equal(isKnownModel("claude-fable-5-1"), false);
  assert.equal(resolveModelId("claude-fable-5-1"), "claude-fable-5-2");
});

test("orphans resolve within their own family, not always Claude", () => {
  // A removed Codex model routes by the gpt- prefix -> Codex default.
  assert.equal(isKnownModel("gpt-5.5"), false);
  assert.equal(resolveModelId("gpt-5.5"), DEFAULT_CODEX_MODEL);
  // A removed Antigravity model routes by the gemini- prefix -> Antigravity default.
  assert.equal(isKnownModel("gemini-2.5-pro"), false);
  assert.equal(resolveModelId("gemini-2.5-pro"), DEFAULT_ANTIGRAVITY_MODEL);
  // Pi has no DEFAULT_ constant — its default comes from the catalog, so
  // this is the family most likely to regress when a model is retired. Kimi K2.6,
  // GLM 5.1 and GLM 5.2 left when their successors (K3, 5.2, 5.3) shipped.
  for (const gone of ["kimi-k2p6", "glm-5p1", "glm-5p2"]) {
    assert.equal(isKnownModel(gone), false);
    assert.equal(resolveModelId(gone), piDefaultModel());
  }
});

test("empty / falsy input is returned as-is", () => {
  assert.equal(resolveModelId(""), "");
  assert.equal(resolveModelId(null), null);
  assert.equal(resolveModelId(undefined), undefined);
});

test("a chat on Kimi K3 moves to Kimi K3.1 Pro, its successor (2026-11-16)", () => {
  assert.equal(resolveModelId("kimi-k3"), "kimi-k3p1-pro");
  assert.equal(isKnownModel("kimi-k3"), false, "K3 is off the menu");
});
