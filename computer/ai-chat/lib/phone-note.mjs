/**
 * The note added to a message sent from a phone (SHE-238): same work, a reply
 * that fits a small screen, and a voice note when there is more to say.
 *
 * Added only to what the AGENT receives; the cockpit's own history keeps what
 * the owner typed. Claude Code writes the transcript itself, note included, so
 * the readers in history.mjs take it off again with withoutPhoneNote().
 *
 * Purity: the caller asks the control plane's `phone_replies` flag, true only
 * with the persona module (--full). A core install never adds a word.
 */
const OPENING = "[Sent from a phone.";

const SHORT_REPLY =
  "The owner will read your reply on a small screen. Work exactly as thoroughly as " +
  "you otherwise would; only the reply changes. Write the verdict, the key facts and what " +
  "needs the owner, in a few lines, with no tables and no headings. Never leave out a " +
  "failure or a doubt to be short.";

const VOICE_NOTE =
  " If there is detail worth giving beyond that, end the reply with one fenced code block " +
  "whose language is voice-note followed by the two-letter code of the language you speak in it, " +
  "for example voice-note fr, so a voice native to that language reads it. A speech voice says the block out loud and " +
  "the owner listens. So speak, in the owner's language, as you would on the phone to someone you know: " +
  "it is not your written reply read out. Start with what matters to them and say what you think of it. " +
  "React to what they said, admit it plainly when you were wrong or are not sure. Use the small words " +
  "people use when they talk, short sentences next to longer ones, and now and then a pause or a second " +
  "thought, where a person would really have one. Keep the two or three things worth hearing, told as a " +
  "story and not as a list of points; the rest stays in the written lines. Say numbers, dates, symbols and " +
  "names of things the way people say them. No markdown, lists, code, paths, links or identifiers. It must " +
  "make sense to the ear alone, and stay under 1200 characters. Leave it out when the written lines say it all.";

const PHONE_NOTE_RE = /(?:^|\n\n)\[Sent from a phone\.[^\]]*\]\s*$/;

/** The content to give the agent: `content` plus the note, as a text block or appended text. */
export function withPhoneNote(content, { voice }) {
  const note = `${OPENING} ${SHORT_REPLY}${voice ? VOICE_NOTE : ""}]`;
  if (Array.isArray(content)) {
    const last = content.findLastIndex((b) => b.type === "text");
    if (last === -1) return [...content, { type: "text", text: note }];
    return content.map((b, i) => (i === last ? { ...b, text: withPhoneNote(b.text, { voice }) } : b));
  }
  // A slash command would take the note as its arguments.
  if (content.startsWith("/")) return content;
  return `${content}\n\n${note}`;
}

/** A transcript's user text as the owner typed it. */
export function withoutPhoneNote(text) {
  return text.replace(PHONE_NOTE_RE, "");
}
