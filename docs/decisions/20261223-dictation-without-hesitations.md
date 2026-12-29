# Dictation leaves out hesitations; files stay word for word (SHE-249)

**Context.** Dictated messages arrived full of "euh", stutters and misheard
words. The mic used ElevenLabs `scribe_v2` with no options. A sister product
felt better, and it asks the same provider for `scribe_v1`.

**What we measured (2026-12-23).** The same 13 French voice notes, about 9
minutes, through each setting. Filler words written: v1 93, v2 67, v3 92; with
`no_verbatim`, v2 and v3 both 0. Reading the texts side by side, v3 misheard
fewer words than v2, and v2 with `no_verbatim` dropped more content than v3 did.
No reference transcript was made, so there is no error rate.

**Decision.** `scribe_v3` everywhere. `no_verbatim` only for dictation (cockpit
mic, feedback voice note), sent as `dictation=true` on `/internal/ai/stt`. We
did not copy `scribe_v1`: it writes the most fillers and the provider lists it
as deprecated. We did not add a second provider as a fallback: a failure shows.

**Consequences.** `no_verbatim` rewords lightly ("j'ai pas" becomes "je n'ai
pas") and can drop a short aside. That is fine for an instruction to an agent,
wrong for a meeting someone will quote, hence the split. Managed boxes go
through the relay, which picks its own model and ignores the flag until it is
updated.

**Revisit when** owners report lost meaning in dictated messages, names are
often misheard (`keyterms` exists, at a surcharge), or a newer model ships.
