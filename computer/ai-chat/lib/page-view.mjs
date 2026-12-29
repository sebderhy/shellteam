/**
 * What of a message the page gets (SHE-254).
 *
 * A chat's history goes to the page as one WebSocket frame, on every connect.
 * One chat whose tools had printed audio as text made a 21.6 MB frame; the proxy
 * refused it, the page reconnected, got it again, and never opened. The page
 * shows the first 2,000 characters of a tool result (chat.js), so the rest stays
 * here: the history itself, and what a handoff carries, are complete.
 */

const TEXT_CAP = 20_000;
/** Screenshots the page shows in a history, newest first; older ones become a
 *  line of text, as they already do when a chat is read back from its file. */
export const HISTORY_IMAGE_CHARS = 4_000_000;

const cap = (text) => (typeof text === "string" && text.length > TEXT_CAP
  ? `${text.slice(0, TEXT_CAP)}\n[… ${(text.length - TEXT_CAP).toLocaleString("en-US")} more characters]`
  : text);

const imageSize = (block) => (block?.type === "image" ? block.source?.data?.length || 0 : 0);

function trimMessage(msg, images) {
  if (msg.type === "tool_input" && msg.input && typeof msg.input === "object") {
    if (!Object.values(msg.input).some((v) => cap(v) !== v)) return msg;
    return { ...msg, input: Object.fromEntries(Object.entries(msg.input).map(([k, v]) => [k, cap(v)])) };
  }
  if (msg.type !== "tool_result") return msg;
  if (!Array.isArray(msg.content)) return cap(msg.content) === msg.content ? msg : { ...msg, content: cap(msg.content) };
  return {
    ...msg,
    content: msg.content.map((block) => {
      const size = imageSize(block);
      if (!size) return block?.type === "text" ? { ...block, text: cap(block.text) } : block;
      images.left -= size;
      return images.left >= 0 ? block : { type: "text", text: `[image: ${block.source.media_type || "image/png"}]` };
    }),
  };
}

/** `msg` as the page gets it. Never changes `msg` itself. */
export function forPage(msg) {
  if (msg.type !== "history") return trimMessage(msg, { left: Infinity });
  const images = { left: HISTORY_IMAGE_CHARS };
  return { ...msg, messages: msg.messages.map((_, i, all) => trimMessage(all[all.length - 1 - i], images)).reverse() };
}
