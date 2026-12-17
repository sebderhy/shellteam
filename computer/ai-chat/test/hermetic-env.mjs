// Loaded before every test file (see "test" in package.json).
//
// The suite must pass on a box configured the way the docs recommend. A
// company LLM gateway (ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN, or
// OPENAI_BASE_URL) in the developer's own environment flipped every
// "which sign-in is in use" test to "gateway" (SHE-228). Tests that are about
// the gateway set these themselves.
import { nodeIsRecentEnough, REQUIRED_NODE } from "../lib/node-version.mjs";

if (!nodeIsRecentEnough()) {
  // An older Node does not expand the test glob and "passes" having run nothing.
  console.error(`These tests need Node ${REQUIRED_NODE.join(".")} or newer; this is ${process.versions.node}.`);
  process.exit(1);
}
for (const name of ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "OPENAI_BASE_URL"]) delete process.env[name];
