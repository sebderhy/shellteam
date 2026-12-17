// The Node this cockpit needs, checked before anything else loads (SHE-228).
// An older Node used to start, serve the page, and fail later in whichever
// feature first touched something it lacks. package.json "engines" says the
// same to npm; install.sh installs or asks for the same version.
export const REQUIRED_NODE = [22, 19];

export function nodeIsRecentEnough(version = process.versions.node) {
  const [major, minor] = version.split(".").map(Number);
  return major > REQUIRED_NODE[0] || (major === REQUIRED_NODE[0] && minor >= REQUIRED_NODE[1]);
}

/** Exit 78 (the unit does not restart on it) with the reason, on an old Node. */
export function requireNode() {
  if (nodeIsRecentEnough()) return;
  console.error(`[ai-chat] NOT STARTING: Node ${process.versions.node} is too old; ShellTeam needs ${REQUIRED_NODE.join(".")} or newer (${process.execPath}). Install a newer Node and re-run ./install.sh so the service uses it.`);
  process.exit(78);
}

requireNode();
