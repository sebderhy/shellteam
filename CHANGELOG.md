# Changelog

All notable changes to ShellTeam are documented here. Format:
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.1.75] - 2026-12-29

### Fixed
- **Updating works on a machine without root and with its home on NFS.** The
  installer keeps the Node your services already use, even when an old one comes
  first in PATH. New dependencies are installed beside the current ones and
  swapped in, so a running cockpit no longer makes the update fail halfway
  (SHE-256).
- **`--lan-host` keeps the names of an earlier run** instead of replacing them
  (SHE-256).
- **The installer says what went wrong, and what works on your machine.** No
  `sudo` hint on an install without root, and a browser that cannot start is
  announced first, with the exact request for your IT team (SHE-256).
- Antigravity installs again: the pinned checksum of its installer matches the
  current one, reviewed (SHE-256).

## [0.1.74] - 2026-12-29

### Added
- **A backup for voice.** With a Google Gemini key (`GEMINI_API_KEY`, or
  Settings → Secrets), the mic and voice notes keep working when ElevenLabs is
  out of credits, down or not set up, and ShellTeam tells you when it used it.
  Use a paid Google plan: on the free one, Google uses what you say to improve
  its products (SHE-253).

### Changed
- **Voice notes sound like a person.** They are read by ElevenLabs' expressive
  v4 generation, and the agent now tells you about its work as it would on the
  phone instead of reciting its written reply. `SHELLTEAM_TTS_MODEL` and
  `SHELLTEAM_TTS_VOICE_FR` change the voice (SHE-250).
- **Playing a voice note again is free.** Its audio is kept on your machine
  (200 MB at most), except in a private chat (SHE-252).

### Fixed
- **Reports open beside the chat on a `--lan-host` box.** On a machine opened
  by name on a private network, a report link opened a new tab, without the
  Comment and Edit buttons. It now opens in the side panel like everywhere
  else (SHE-255).
- **The Agents page opens again when a chat holds huge tool output.** One chat
  whose tools had printed audio files as text could keep the whole page
  reconnecting forever. The page now gets only what it can show, which also
  makes it open faster (SHE-254).
- **Sounds in a report play.** A report with an audio file next to it showed
  players that did nothing (SHE-251).
- **Dictated messages read cleanly.** The mic no longer writes every "um",
  stutter and false start, and hears words better (ElevenLabs Scribe v3).
  Recordings an agent transcribes for you stay word for word. The mic also
  works in browsers that record mp4 instead of webm (SHE-249).

## [0.1.73] - 2026-12-22

### Changed
- **Opus 5.6 and Sonnet 5.6 replace Opus 5.5 and Sonnet 5.5.** A chat set to
  a 5.5 model moves to its 5.6 on its next message: Sonnet stays Sonnet.

### Fixed
- **Links agents write work on a machine opened by name on a private
  network** (`--lan-host`). They pointed at `https://<name>/…`, with no port,
  while the machine answers at `http://<name>:<port>/`. Re-run the installer
  with your `--lan-host` names to pick it up (SHE-248).

## [0.1.72] - 2026-12-21

### Added
- **Claude Opus 5.6 and Sonnet 5.6** are in the model list, next to Opus 5.5
  and Sonnet 5.5 (which stay available). Opus 5.6 is now the Claude default
  for new chats. Both work on the current Claude Code; boxes on an older
  Claude Code get an unrecognized-model warning until they run `claude update`.

## [0.1.71] - 2026-12-17

### Fixed
- **The test suite passes on a machine without ShellTeam installed.** One
  backup-browser test relied on a key only an installed box has. No change to
  ShellTeam itself.

## [0.1.70] - 2026-12-17

### Security
- **The cockpit's WebSocket library is updated** (ws 8.23). The previous version
  could be made to use unbounded memory by a connection that kept asking for
  replies.

### Fixed
- **The installer passes ShellCheck again.**

## [0.1.69] - 2026-12-17

### Added

- **A light theme.** Settings, Appearance: Match my device (the default), Light
  or Dark, for every ShellTeam screen. Terminals stay dark, because the agents
  in them choose their colours for it.
- **Private chats.** Start one with "Private" next to "New chat". Nothing from
  it goes into memory: the nightly job and memory search skip it, and its agent
  cannot leave memory notes (it still reads what memory already holds).
  Destroying it deletes the conversation and what every agent saved of it on
  this computer. It destroys itself after a day without use.
- **Short replies on your phone.** With the full install, a message sent from a
  phone asks the agent for a short reply, with a voice note when there is more
  to say. The audio is made only when you tap play, and what it says stays in
  the chat as text. Switch it off in Settings. A minimal install adds nothing
  to your messages.
- **A backup browser for sites that refuse yours.** Add a Browser Use key in
  Settings and an agent that a site refuses can retry it in a Browser Use cloud
  browser, for that chat only. On 45 everyday sites it opened 44, against 30
  for the box's own browser. You watch it and take over from the Browser tab,
  as usual. It is signed in to nothing (your sign-ins stay in your own
  browser), costs about $0.06 an hour, and stops after 30 minutes at most.
- **Install on a machine where you have no root** (a company VDI, a shared
  server): `./install.sh --no-root`. It calls no root command, uses the tools
  already on the machine and lists everything missing before changing anything
  (`--no-root --plan` only checks). It always sets a strong token. Reach it
  over an SSH tunnel, or directly on a private network with
  `--lan-host <name>`, by short name and full name alike. Rootless Docker works
  for the browser. Updates stay no-root. INSTALL.md §4.6.
- **Up to 30 chats open at once** (was 20).
- **Share to ShellTeam from your phone.** In WhatsApp (or any app), long-press
  a voice note, a photo, a file or a link, tap Share, then ShellTeam. It asks
  which chat it is for and attaches it there. Needs the installed app (Android);
  if ShellTeam does not appear in the share menu yet, open the app once, or
  install it again from the browser's menu.

### Changed
- **GPT-6.3 Astra** (released 11 Dec) replaces GPT-6.2 Astra in the Codex
  models, at the same price and effort. Open chats on GPT-6.2 Astra move to it
  on their own. It needs Codex 0.177.1 or newer: boxes with automatic updates
  get it overnight; otherwise run `npm install -g @openai/codex@latest`.
- **Compacting a Codex chat no longer loops.** Compact now asks Codex to
  compact the chat directly. Before, it ran a short model turn under a tiny
  limit, and a model that kept working in that turn compacted again after
  every step.
- **Switching a chat to Codex works again on Codex 0.177.** Codex 0.177
  refused to continue a chat switched from another agent ("This chat uses
  model provider "", which is no longer configured"). New switches are fixed,
  and chats switched earlier are repaired the next time they continue.
- **GPT-6.2 Astra and GPT-6.2 Sol** (released 17 Nov) replace GPT-6 Astra and
  GPT-6.1 Sol in the Codex models, at the same efforts. Astra is 20% cheaper;
  Sol keeps its price and is the Codex default. Open chats on the old models
  move to the new ones on their own. They need Codex 0.166 or newer: boxes
  with automatic updates get it overnight; otherwise run
  `npm install -g @openai/codex@latest`.
- **The file server no longer uses a port.** `FILE_PORT` is gone from `.env`,
  and the installer no longer needs root to let nginx bind port 80.

### Security

- **Safe on a machine other people can log in to** (a company VDI, a shared
  server). The cockpit, the file server and the control plane each trusted any
  request from the machine itself, so another account on it could open a shell
  as you or read your files. Each now checks a credential: the cockpit on its
  own socket, the file server by listening on a private unix socket instead of
  a port, and the control plane by asking the box for the same sign-in as
  anyone else. Nothing changes on a box that is yours alone: no new sign-in, no
  new setting. Not covered: the browser module, which stays unsafe to enable on
  a shared machine (see SECURITY.md).
- **"Restart ShellTeam" applies a changed deployment.** After a pull that
  changed a service file or the file server's config, the button re-runs the
  installer's apply step instead of restarting new code against old config.

### Fixed

- **A Codex chat that starts sub-agents answers for itself.** Codex sends
  its sub-agents' work over the same connection as the chat. The cockpit
  showed their messages as the chat's own. When a sub-agent finished, the
  cockpit ended the chat's turn, which cut the main agent off mid-answer and
  left the sub-agent's report standing as the reply. The cockpit now follows
  only the chat's own conversation, and shows each sub-agent as Claude's are
  shown: one "Agent" line that says it is working, then done. Antigravity's
  sub-agents get the same line. All three share one implementation.
- **The localhost tunnel hint forwards both ports.** The installer suggested
  an SSH tunnel for the dashboard port only, which left the Agents tab blank.
- **The cockpit says so when Node is too old** and does not start, instead of
  failing later in whichever feature first needed the newer one. The required
  version is declared for npm too.
- **The test suites pass on a box that uses a company gateway.** They read the
  developer's own gateway settings and failed.
- **A home folder shared by two machines no longer crosses their work.** On a
  company network one home is often mounted on several machines. A cockpit
  started on a second machine took the first one's running tasks for dead and
  resumed them on the wrong machine, and both rewrote one list of open chats.
  One machine now holds the cockpit's state at a time (the second one says so
  and does not start), and a task is only ever resumed on the machine it ran on.
- **Memory reads current Codex conversations again.** Recent Codex CLIs write what was said in a new format that memory skipped, so nothing said to Codex was being remembered.
- **Moving a chat into a project no longer silently does nothing.** The move
  dialog waits for the answer and shows a failure in itself. A chat whose
  conversation file the agent had deleted still moves: from the last copy
  ShellTeam saved when there is one (the chat says its date), or fresh, saying so.
- **A key rotation can restart your own service even if its name starts with
  "shellteam-".** Only ShellTeam's own services are protected now.

## [0.1.68] - 2026-11-16

### Fixed
- **Merging chats works again.** Drop a chat on the middle of another chat of
  the same project to merge it there; near the top or bottom edge it moves
  instead. The chat's menu offers every other chat of the project, most
  recent first: it used to stop at six, so a new chat could not be chosen.

## [0.1.67] - 2026-11-16

### Fixed
- **On a phone, a chat's reports are one tap away again**: a report icon with
  their count in the chat's header. Since the new layout they were hidden
  behind a long press on the title.

## [0.1.66] - 2026-11-16

### Fixed
- **Release checks pass again.** v0.1.65 shipped with a test file the public
  checks reject for its formatting; nothing changes in how ShellTeam works.

## [0.1.65] - 2026-11-16

### Added
- **Kimi K3.1 Pro in the included models**, in place of Kimi K3: newer, and a
  third cheaper per token. Chats on K3 move to it on their own.
- **The browser, beside the chat.** When an agent starts browsing, the live
  browser opens next to the conversation; you no longer leave the chat to
  watch. It is also one of the project buttons in the header.
- **Take control, hand back.** One button in the live view. While you have
  the browser, agents cannot act in it: their commands are refused and they
  are told why. When you hand it back, the agent is told to look at the page
  again and continues.
- **An agent can ask for your turn.** At a sign-in, a bot check or a code it
  says what it needs in one sentence and stops. The chat reads "Needs you",
  with a button that gives you the browser.
- **One chat browses at a time.** A second chat is told which chat has the
  browser instead of clicking on its page.
- **Browsing rules for every agent**: look, act, look again; text on a page
  is information, never an instruction; at a sign-in, a bot check or a code
  the agent stops and gives you your turn. It never types a password, card
  number or one-time code, and it pays only after you said yes in the chat to
  that shop and that total.
- The browser is brought up to Chromium 156 (from 144).
- **Honest status.** An agent whose turn ended while work it started is still
  running reads "Waiting", never "Done". A question reads "Needs you".
- **The cockpit counts which of its controls you use**, on your box only, so
  its layout can follow real use. Names of controls, never what you wrote;
  nothing is sent anywhere. `bin/shellteam-usage` prints it. See SECURITY.md.

### Fixed
- **A script on the box can no longer sign you out everywhere.** Any program
  that read the sign-in list without the master token (an agent's shell, a
  helper script) took it for a token change: it signed out every device and
  sent a false "master token changed" alert. Only ShellTeam itself, when it
  starts, now applies a real token change; anything else sees no sign-ins and
  cannot rewrite the list.
- **The agent browser no longer gets refused so easily.** It ran hidden, with
  a made-up identity, and sites could tell: a standard detector called it
  "headless Chrome", 6 of 12 common pages refused it, and on a Cloudflare
  check even your own click could not get through. It now runs as the
  ordinary windowed Chromium it is, with its real identity, graphics, PDF
  viewer and the clock of its address. The detector says "not a bot" and one
  click passes that check. Sites that refuse any server address (Reddit when
  signed out, Ticketmaster) still do.
- **Sites stay signed in across updates.** The browser's profile lived inside
  its container and was lost with each update; it is on a volume now, and the
  update that brings this keeps your current sign-ins.
- Uninstalling removes the browser image (1.5 GB) that used to stay behind.

### Changed
- **Pi replaces OpenCode for the included models.** The included tab (GLM 5.3,
  Kimi K3, GLM 5.3 Flash) now runs on Pi. Answers appear word by word instead
  of all at once, each request is several times smaller (so cheaper), and a
  message sent while it works waits its turn in the same conversation. Open
  OpenCode chats move to Pi on their next start and keep their conversation.
  Node 22.19 or newer is now required; the installer brings it if needed.
- **Antigravity updates itself overnight** with the other coding agents, on
  boxes with automatic updates on.
- **One layout: the projects column.** Agents are listed on the left, grouped
  by project, each with what it is doing in a word. The row of tabs and the
  Settings switch between the two are gone.
- **A simpler chat header.** Four controls, each opening one kind of thing:
  the chat's title (rename, move, compact, fork, rewind, info), this chat's
  reports, the agent and model in words, and a small usage ring. The gear and
  the Info button left the header; agent sign-in, console mode and shortcuts
  are in Settings and in the jump box (Ctrl K).
- **Usage is one ring.** A click shows how full the conversation is, with
  Compact and Rewind buttons, and your plan's limits.
- **"New agent" is a visible line under each project**, not a plus that
  appears on hover.
- **On a phone**, tap the chat's title to go back to your chats, hold it for
  the chat's menu. The agent and model are named in words, and "1 needs you"
  stays in sight inside any chat.

### Removed
- Changing a chat's folder from the header (it wiped the conversation). Use
  "Move to a project", which keeps it.

## [0.1.64] - 2026-11-15

### Security
- **No key sits in the files ShellTeam gives agents.** MCP servers that need a
  key (Composio, Linear, a project's own Linear key) are reached through a
  relay inside ShellTeam that adds the key itself, answers only on this
  machine, and reads the current key, so a replaced key works at once.

### Changed
- **Every key in one list, Settings → Secrets.** ShellTeam's own keys
  (OpenCode, voice, app connections, Linear) are pasted there like any other:
  checked with the provider, then used at once. The Feature keys card is gone.
  Keys already in ShellTeam's settings join the list on their own; if two
  copies of a key differ, the row says so.
- On a phone, a key's name gets its own line instead of being cut off.

## [0.1.63] - 2026-11-15

### Added
- **Memory is rebuilt as a tree of what each folder needs to know.** Every
  agent started in a folder gets a short card for that folder plus the
  essentials of the levels above it, instead of one long file. A box moves its
  existing memory in on its first night. The nightly job reads conversations
  from where it stopped and changes memory by small logged operations, each of
  which can be undone.
- **The Knowledge tab** shows the tree, how full each card is, exactly what a
  chat was told when it started, and what last night changed, with Undo per
  change or per night.
- **`shellteam-memory search` and `shellteam-memory note`** for every agent:
  look further than the launch card, and leave a note the next chats in that
  folder see today and the night files.
- **A full card hands a group of facts about one sub-folder to a card of its
  own**, and the project keeps the lines that hold for all of it.
- Claude Code's, Codex's and Antigravity's own notes are read into the same
  memory.

### Changed
- **Antigravity streams.** An Antigravity tab now shows the answer as it is
  written and each shell command, file and tool call as it happens, like the
  other agents, instead of the whole answer at the end. Needs agy 1.5 or later.
- **Antigravity offers today's Gemini models**: Gemini 4 Argon, Gemini 4
  Hydrogen (two effort levels) and Gemini 3.8 Flash. Chats on Gemini 3.1 Pro or
  3.6 Flash move to their successors.

### Fixed
- **A reply that finished while the page was offline no longer shows
  "Working" forever.**
- **No more false "background task lost" notices**: background commands are
  tracked from the agent's own task id, never from text in a command's output.
- **The Telegram bot token no longer reaches the system log.**
- **The project header keeps its Knowledge button after a reload.**
- **Antigravity tabs answer again.** The two Gemini names they used are no
  longer accepted by agy, so every message failed.
- **When Google refuses Gemini for the server's location**, the chat says so
  in plain words instead of a raw error code.
- **Memory search finds more of what is stored**: facts that are no longer
  current (as history), words with another ending, and, when this project has
  little, the best facts of other projects under their own heading.

## [0.1.62] - 2026-11-13

### Fixed
- **Switching a chat to another agent reads plainly.** The line in the chat now
  says, for example, "Switched to Codex, GPT-6.1 Sol (max). It has the whole
  conversation." instead of an internal model id, and the question before the
  switch no longer talks about session formats. Forks name the model the same way.
- **The empty chat shows the ShellTeam nautilus** instead of the old chevron.

## [0.1.61] - 2026-11-12

### Fixed
- **Commenting on a report by pointing works on a phone.** A report takes the
  whole screen on a phone, so after you tapped Comment and then an element,
  nothing seemed to happen: the quoted element had landed in a chat hidden
  behind the report. The report now steps aside and the chat shows the quoted
  element with the message box ready. The hint on a touch screen is short,
  says "Tap", and fits the screen.
- **A report reopened right after an agent changed it no longer shows the old
  copy.** The browser could reuse its saved copy of a file from your box. Your
  own files are now checked against the box every time they are opened.

## [0.1.60] - 2026-11-12

### Fixed
- **Reports from Codex, OpenCode and Antigravity chats land in their project.**
  A project's Reports list stayed empty for a report one of these agents wrote,
  because only a Claude file write counted. The cockpit now notes, when an
  agent finishes, the reports it named and changed in that turn, whatever tool
  wrote the file. A chat that only links an older report still does not claim it.
- **Several Codex chats started together on a new box all answer.** Codex
  creates its state files on its very first start; chats started in the same
  second raced on that and one showed "failed to initialize sqlite state
  runtime". That message is now retried once, silently.
- **A new box no longer shows a false "passwordless sudo" warning.** The
  installer gives the owner sudo for the install only, and the dashboard could
  keep the red warning for 10 minutes after it was removed. A warning is now
  rechecked after 30 seconds.
- **The billing badge no longer overlaps the model button.** With a report open
  beside the chat, the header ran out of room and "Included" sat on top of the
  model name. The badge keeps its width, and steps aside when the chat is at
  its narrowest. The "API · metered" warning always stays.

## [0.1.59] - 2026-11-12

### Added
- **Pictures, audio and video show in the chat.** When an agent links to a
  picture, a sound file or a clip on your box, the chat shows it under the
  link. Links to other sites stay plain links.
- **Compact & send.** On a long conversation (over 200K tokens) a small button
  appears beside Send (a chip above it on a phone). One click compacts the
  conversation, then sends your message. Alt+Enter does the same. Use it when
  the message starts something new.

### Changed
- **Replies read out loud arrive as a voice message.** With "read replies out
  loud" on (Alt+A), the reply is a player, like a voice note in a messaging
  app. "Show text" unfolds the written reply. Earlier voice replies stay playable.
- **Side panel buttons use line icons instead of emoji.**
- **New logo: a nautilus.** The gold scallop is replaced by a flat amber
  nautilus shell in the product, the browser-tab and phone icons, and the README.
- **Projects column header.** Knowledge, Files and Reports now sit right after
  the project's name, before the agent's, because they belong to the project.
  The chat's own report count says "in this chat". Home-folder chats are listed
  under "General ~". The feedback button is a bug, not a chat bubble.

### Fixed
- **A blocked auto-update says what blocks it.** It names the edited files in
  the ShellTeam folder instead of "local changes".
- **A tab you come back to after a month still has its conversation.** Claude
  Code deletes a chat it has not written to for 30 days, so an old tab opened
  empty and quietly started over. ShellTeam now keeps its own link to the
  conversation of every open tab and puts it back if Claude Code removes it.
  A tab that was already emptied before this fix now says so.
- **Project Reports panel: opening a report hides the list.** The list and its
  search box no longer squeeze the report; a Back button returns to the list.
- **A folder address without its final slash works.** It used to send the
  browser to an internal address that does not open.
- **Projects column: Files opens on the project's folder**, selected and at the
  top of the tree, instead of somewhere down the list of your home folder.

## [0.1.58] - 2026-11-11

### Added
- **Projects column (opt-in).** Settings -> Layout -> "Projects column" lists
  your agents on the left, grouped by the project they work in, instead of
  the row of tabs. Each agent shows what it is doing: working and for how
  long, waiting with a question, done, or how long it has been quiet. Chats
  untouched for a week fold away. Terminal, Apps and Settings open beside
  the column (SHE-168).
- **Projects have a name you choose.** Double-click it to rename; the folder
  path stays next to it. "Add a project" creates a folder, opens an existing
  one, or clones a GitHub repository.
- **Move a chat into a project and keep its history.** Right-click an agent
  (or drag it onto a project). The agent can then bring its files into the
  project and write the project's first notes, and, for a new project, put
  it in a private GitHub repository. The chat's reports follow it.
- **Knowledge, Files and Reports for one project**, opened beside the chat.
- **Ctrl+K** jumps to any agent, project or report. **Alt+W** goes to the
  next agent waiting for you.
- **A new box asks "What are you working on?"** so the first agent starts
  inside a project.

### Fixed
- The right-click menu on a tab no longer stretches across the window.
- The side panel's Comment and Edit text buttons no longer show on documents
  that cannot be commented.

## [0.1.57] - 2026-11-11

### Fixed
- **"Restart to apply update" no longer stays in the header for good.** A
  style rule kept the chip visible whether or not a restart was needed, so
  restarting never made it go away. Updates that only change pages no longer
  ask for a restart either: a page reload already shows them (SHE-167).

## [0.1.56] - 2026-11-10

Second part of the security audit fixes.

### Security
- **The one-line installer installs only a signed release.** It carries the
  public half of the release key and moves the checkout to the newest tag
  signed with it, so code changed on GitHub alone is never run. To update by
  hand, run the installer again instead of `git pull`.
- **The file editor loads its code from your box**, not from a public CDN.
  That page runs with your sign-in, so its scripts must come from the
  signed release.
- **Composio and Linear keys no longer appear in the process list** while
  Codex runs. Codex now reads them from its environment.
- **Install-time root access is always taken back.** An install interrupted
  halfway used to leave the owner account with passwordless sudo.

## [0.1.55] - 2026-11-10

Security release: fixes from a full audit of the code (five reviewers, every
finding checked by hand before fixing). Update, then restart ShellTeam.

### Security
- **A stranger could talk to private apps on the box.** A request dressed as
  a browser "preflight" skipped the sign-in check on app ports, body and
  response included. A preflight now gets the app's CORS answer and nothing
  else (SHE-159).
- **The read-only files cookie could download the whole home folder** as a
  zip, hidden files included. The editor's file API now needs the owner's
  sign-in. A published folder whose `index.html` is a link to a hidden file is
  refused too (SHE-160).
- **Auto-update could be sent backwards.** An old signed release pushed again
  under a higher version number passed the signature check, and the box went
  back to it and stayed there. The updater now checks that the signed name is
  the tag's name, never goes backwards, and skips a forged tag instead of
  stopping on it (SHE-161).
- **The Agents page** could be loaded inside another page, and one crafted
  address stopped the service and every running agent. Only the dashboard may
  frame it now, a bad request fails alone, agent links are limited to web,
  mail and box paths, and the report panel accepts comments and edits only
  while you have that mode on (SHE-162).
- **On a box without an owner token** (localhost, Tailscale), a page on
  another local port could open the terminal. The origin check now compares
  the port as well as the name. Share-link signatures no longer reach the
  logs (SHE-163).
- **Security alerts on Telegram** were rejected whenever the text held an
  underscore, which every sign-in alert did. They are sent as plain text now.
  One unauthenticated request could crash the daily security check or plant
  fake entries in it. The nightly knowledge run no longer has tools. The
  web terminal no longer inherits the owner token (SHE-164).

## [0.1.54] - 2026-11-10

### Added
- **Restart ShellTeam from Settings.** One button restarts the agents and the
  control plane (to load a new model after an update, or a setting that asks
  for a restart) and reloads the page when they are back. The feature-key and
  Composio "needs a restart" notes show the same button instead of a command
  to paste in the terminal (SHE-156).
- **"Restart to apply update" in the header**, only when it is needed: after
  an update or a pull changed code that the running agents or control plane
  have not loaded yet (docs and tests don't count). One tap restarts (SHE-157).

### Changed
- **The Terminal tab no longer asks for your owner token** 15 minutes after
  you signed in. The Agents tab already runs any command on the same sign-in,
  so the extra prompt cost you the token every time and stopped nobody. Every
  terminal session is still logged and sent to your notification channel, and
  sign-ins still expire and can be logged out everywhere. `TERMINAL_FRESH_MINUTES`
  is gone (SHE-155).

## [0.1.53] - 2026-11-09

### Added
- **Fable 5.2 replaces Fable 5.1** as the Claude flagship (ID
  `claude-fable-5-2`, verified against the live Models API; 1M context, 128K
  output, $8/$40 per 1M tokens). Tabs on Fable 5.1 move to 5.2 on their own.
  Claude Code 2.1.319 flags the name as unknown but answers; 2.1.321 knows it
  (`claude update`).

### Fixed
- Rotating the owner token now tells you that every guest link stopped
  working, with the call to mint new ones. Guest link signatures (`gsig=`) are
  no longer written in full to the access log.
- The daily security check spends its first week learning your scheduled jobs
  instead of flagging your own nightly cron as new.
- sudo is reported under the SSH login it came from, one line per person and
  address, instead of dozens of "sudo session of root" lines.

## [0.1.52] - 2026-11-06

### Added
- **Know when someone gets in.** Every sign-in, new device, token change and
  web terminal messages you (Telegram or ntfy), flagged when it comes from a
  network you haven't used before.
- **A daily security check** (every box): it messages you only when something
  is unusual, such as a sign-in or SSH login from a new place, a token change,
  a burst of wrong tokens, or a new scheduled job.
- **Command log** (`./install.sh --command-log`, part of `--full`): records
  sudo, and every command from SSH, cron or any login other than ShellTeam's
  own, in a log that is owned by root, so an intruder in your account can't
  erase it.

## [0.1.51] - 2026-11-06

### Fixed
- The cockpit proxy refuses a non-JSON body before it looks for the cockpit,
  so the answer is the same whether the cockpit is up or not (v0.1.50's CI
  ran without a cockpit and got "not running" instead).

## [0.1.50] - 2026-11-06

A security release from a full audit after the 2026-11-03 incident. Update now.

### Security
- **Files in your home can't act as the dashboard.** An HTML or SVG file
  opened through `/_files/`, `/_ls/`, the file subdomain, or as SVG/XML ran
  with your dashboard's rights. Every file page is now sandboxed; dotfiles and
  symlinks pointing out of your home are refused, also inside published folders.
- **Other websites can't drive your box.** A page you visit could send a
  "simple" request through the cockpit proxy and point your agents at its own
  model server. One guard now refuses every cross-site write, the cockpit
  checks Host and Origin itself (localhost and Tailscale installs), and
  token-less boxes refuse unknown host names (DNS rebinding).
- **Agent output can't run script.** Raw HTML in an agent's reply is shown as
  text; folder and file names are text in the Knowledge tab.
- **The master token stays out of logs and agents.** The access log redacts
  `?token=`; no agent, shell or tool inherits `OWNER_TOKEN`; the cockpit masks
  the box's own keys and tokens, also in terminals.
- **Adding a device can't refresh a stolen session.** A device added from a
  session keeps that session's age and end date and is signed out with it.
- **Auto-update installs only signed releases.** Release tags are signed; a
  box refuses a tag not signed by a key in `deploy/release-signers`.
- **The agent browser can't reach services on the host** (only its web
  ports) or the cloud metadata address (`shellteam-browser-firewall.service`).
- Smaller fixes: keys with line breaks refused and never echoed, backticks
  escaped in env files, symlinked env files refused, certificates only for
  ports in use, bare OPTIONS no longer reach apps, a warning below Docker 28.

## [0.1.49] - 2026-11-06

### Added
- **Secrets vault (Settings -> Secrets).** Enter each API key once. Agents
  put keys where your apps need them by name (`bin/shellteam-secrets write`),
  so the values never show in a chat. Replacing a key rewrites every file that
  holds it, restarts the apps registered with it, and re-runs remembered
  commands (e.g. pushing the key to a hosting CLI). The cockpit also hides any
  vault value that slips into a chat as `[secret NAME]`.
- **Common keys, with where to get them.** Settings -> Secrets lists about 30
  common services (OpenAI, Anthropic, Stripe, Supabase, Resend, GitHub,
  Vercel…) with the usual key name, a hint on what the key looks like and a
  direct link to the page where you create it. When an agent asks for a
  missing key, it gets the same link to pass on.
- **Key names autocomplete.** Typing in the name box ("supa", "claude",
  "stripe") offers the usual names; arrow keys and Enter pick one.
- **Wrong-name check.** A well-known name holding a different kind of key
  (e.g. a Supabase account token `sbp_` saved as the service-role key) shows a
  warning with a one-click Rename. Files that use the key keep working.
- **Paste first, we guess the name.** Paste a key and Secrets suggests its
  name from the key's shape (`sbp_` -> `SUPABASE_ACCESS_TOKEN`, `AIza` ->
  Gemini or Google Maps). One match fills the name; several show as choices.
  The guess happens in your browser; the key is sent only when you click Add.
- **`PASSWORDLESS_SUDO_OK=1` hides the passwordless-sudo warning** on a box
  that keeps it on purpose, so the dashboard isn't red forever.

### Fixed
- **Apps connected in the Apps tab now work for agents.** Agents' Composio
  session uses the connections you made in the Apps tab. Before, it used its
  own setup, missed them, and asked you to sign in again (e.g. Gmail showed
  Connected but the agent couldn't read mail).
- **Composio key field names the right key.** Pasting a Composio Connect
  (`ck_`) or user (`uak_`) key now says ShellTeam needs a project key
  (`ak_`) and where to find it, instead of "rejected (HTTP 401)".

## [0.1.48] - 2026-11-05

### Added
- **Install app opens the dashboard full screen.** The dashboard now has a web
  app manifest, so installing it on a phone or desktop opens it without a
  browser bar.

### Security
- **A container on the same host can no longer take over the box through the
  agent browser (SHE-136).** The Steel browser now runs on its own Docker
  network (`shellteam-browser-net`) with traffic between containers turned off,
  so other containers cannot reach its debugging port. Re-run `./install.sh`
  to move an existing browser onto it.
- **Browsers hold a sign-in, never your `OWNER_TOKEN`.** Each sign-in is its
  own session that expires after 14 days (`SESSION_TTL_DAYS`) and can be
  revoked: Settings, Devices, **Log out everywhere**, or rotate `OWNER_TOKEN`.
  The token still signs you in and still works as a Bearer header for scripts.
- **Opening the terminal asks for your token** when you signed in more than 15
  minutes ago (`TERMINAL_FRESH_MINUTES`). Each terminal session is logged with
  its IP and sent to your notification channel, if you set one up.
- **Passwordless sudo is flagged.** The installer and the dashboard warn when
  your account has it: with it, any shell on the box is root.
- **If you ran the browser module before this release, rotate `OWNER_TOKEN`.**
  An older agent browser may have stored it in its cookies.

## [0.1.47] - 2026-10-31

### Added
- **Each of your messages shows when you sent it.** A small time under the
  bubble: the time alone for today, the date too for older messages. Hover
  for the exact second. Older conversations show their real send times.
- **`INCLUDED_MODELS_SKIP_SIGNIN=1` opens the chat straight away.** On a box
  that offers its own key "on us" (`INCLUDED_MODELS`), a newcomer lands in
  the chat on the included models instead of a sign-in form. Signing in to
  their own subscription stays one click away in Settings.

### Security
- msgpack 1.2.4 (CVE-2026-114613). It is only pulled in by the
  dependency-audit dev tool, never by a running box.

## [0.1.46] - 2026-10-25

### Fixed
- **Codex follow-up messages work on Codex CLI 0.150 to 0.158.** On those
  versions, v0.1.45 could not resume a Codex conversation, so every message
  after a tab's first one failed. Codex 0.159 and newer were not affected.

## [0.1.45] - 2026-10-25

### Added
- **Merge one tab into another.** Two tabs that ended up working on the same
  project, without knowing about each other, can become one. Drag a tab onto
  the middle of another tab (the edges still reorder), or right-click it and
  pick Merge into, then confirm. The receiving agent gets the other tab's
  whole conversation, every message and tool call, reads what it needs,
  checks the files and tells you what it took over and anything that
  conflicts with its own work. The merged tab closes; it stays reopenable
  from Resume. Works across agents, so a Codex tab can merge into a Claude
  tab.

### Changed
- **Codex takes a message while it works, like in the terminal.** A message
  sent mid-turn used to wait until the whole turn ended. It now joins the
  running turn, and Codex reads it at its next step. The cockpit drives Codex
  through `codex app-server`, its own client protocol, instead of
  `codex exec`; conversations started before the update carry on as they
  were.

## [0.1.44] - 2026-10-24

### Security
- filelock 4.2.4 (CVE-2026-112907, CVE-2026-112913, CVE-2026-112940). It is
  only pulled in by the dependency-audit dev tool, never by a running box.

## [0.1.43] - 2026-10-24

### Added
- **Claude Haiku 5.5** replaces Haiku 4.5 in the model picker: 1M-token
  context and a tenth of Haiku 4.5's price. A tab still set to Haiku 4.5 moves
  to Haiku 5.5 on its own. Claude Code 2.1.310 or newer knows the model
  (`claude update`); older versions answer but warn and compact at 200K.

### Fixed
- **The reports list keeps every report on a long conversation.** A long tab
  only replays its first and last messages, and reports linked in the hidden
  middle dropped out of the list, so on a phone the Reports row could vanish
  entirely. They now stay listed. Compacting a conversation also no longer
  cuts what the tab shows down to its last 3 messages.
- **The Comment button works on phones and after a triple-click.** On a
  phone it floated right where Android's Copy / Share bar appears, so it
  couldn't be tapped; it now sits under the header (or below the selection
  when you select near the top) and follows the selection handles. On
  desktop, triple-clicking the last paragraph of a reply selected into the
  next message and the button never appeared; it now quotes that paragraph.

## [0.1.42] - 2026-10-23

### Added
- **Unread tabs, like Slack.** A tab whose agent finished a turn you haven't
  looked at yet gets a bold title and a green dot, and the browser tab reads
  "(2) ShellTeam". Opening the tab reads it, on every device. Right-click a
  tab (long-press on a phone) to mark it unread again, rename or close it;
  Alt+U marks the current tab unread. On phones, the conversation switcher
  shows how many other tabs have an answer waiting.
- **Managed boxes keep their coding agents current.** On a ShellTeam Cloud
  box, the nightly update now also upgrades Claude Code, Codex and OpenCode to
  their latest versions, so a new model works the day it ships, and reports
  the outcome to us: a failed or rolled-back update, or a box that stops
  reporting, alerts the operator. Self-hosted boxes are unchanged: their
  agent CLIs stay the owner's own, and nothing is sent.

### Fixed
- **A message stopped before the agent read it is no longer lost silently.**
  Resuming a long Claude conversation takes a few seconds, and a Stop (or Esc)
  in that window ended the agent before it had read the message: the tab kept
  looking busy, nothing said the message was gone, and the agent never saw it.
  Every agent now reports whether it had received the message. If it hadn't,
  the chat says so in red, says the message isn't part of the conversation,
  and offers Send again. The notice no longer claims "your message was sent"
  when it wasn't.

## [0.1.41] - 2026-10-21

### Added
- **Every report from a conversation, one click away.** The side panel opens
  on its own only when a reply links a report, so an earlier one meant
  scrolling back to find its link. A tab that has linked reports or apps now
  shows a count button in its header (Alt+R): it lists them newest first, and
  picking one opens it in the panel. On phones the list lives in the AI menu.
  Works with every agent.
- **One-line install.** `curl -fsSL https://shellteam.sh/install | bash`
  clones the repo into `~/shellteam` and runs `./install.sh` (flags go after
  `bash -s --`), keeping the first-run questions interactive. The script's
  download is how installs are counted; nothing else is sent. `git clone` +
  `./install.sh` still works exactly as before.

## [0.1.40] - 2026-10-20

### Security
- **certifi 2026.10.19.** Picks up the advisory published against 2026.6.17
  (GHSA-6q48-6c7w-9gw2).

### Fixed
- **You can tell which tab you're on while several are working.** A working
  tab's amber highlight hid the active-tab style, so two working tabs looked
  identical. The one you're viewing now has a solid amber ring and a stronger
  fill.
- **A running OpenCode command stays visible when its database is busy.** The
  live view of running commands reads OpenCode's database, and a read that
  landed during one of OpenCode's own writes stopped it for the rest of the
  turn, so a long command went invisible again. It now just tries again on
  the next check.

## [0.1.39] - 2026-10-19

### Changed
- **OpenCode models run at their maximum settings.** Every reply can now use
  up to 131K tokens instead of OpenCode's hidden 32K cap, which a model
  thinking hard could use up before doing anything. Every model is also asked
  for max reasoning: Kimi K3's default thought only briefly and got a test
  problem wrong half the time.
- **DeepSeek V4 Pro is gone from the OpenCode menu.** Fireworks no longer
  serves it, so picking it failed. Tabs that used it switch to GLM 5.3.

### Fixed
- **A message sent while OpenCode or Antigravity is working waits its turn.**
  It used to start a second agent process on the same conversation: both
  answered into it, and Stop only reached the newer one. It now runs once the
  current turn ends, as Codex already did.
- **OpenCode no longer goes silent when a model thinks to its limit.** GLM 5.3
  could spend its whole 32K-token output budget planning, then stop without
  writing anything, and the chat showed nothing. You now see what happened, and
  the agent is asked once to act on its plan step by step.
- **Switching a conversation to OpenCode keeps tool calls as tool calls.** The
  handoff wrote earlier tool calls into the history as text like
  `[called Write({...})]`, and the model copied that format: it "called" tools
  by typing them out, and nothing actually ran.
- **A long command run by OpenCode shows while it runs.** OpenCode reports a
  tool call only once it finishes, so a 20-minute benchmark left the chat blank,
  and after 15 minutes the cockpit took the silence for a frozen agent, killed
  the turn and resent your message. Running commands now appear right away and
  count as activity.
- **Stop ends every command the agent started.** OpenCode runs commands in their
  own process session, so Stop (and the frozen-agent restart) left them running
  in the background.

## [0.1.38] - 2026-10-08

### Changed
- **Claude sign-in is done by the Claude Code binary.** The cockpit used to run
  Claude's OAuth exchange itself and read `~/.claude/.credentials.json`;
  Anthropic's terms say sign-in must complete through its own flow. Now
  Settings drives `claude auth login --claudeai` (you still open the link and
  paste the code), the state comes from `claude auth status --json`, and
  sign-out is `claude auth logout`. ShellTeam never reads or writes the
  credential file's contents. Your own API key stays available as before.

### Fixed
- **"Context compacted" sits where the compaction happened.** After a compaction
  in the middle of a turn, the agent's next actions were drawn above the marker,
  so the marker looked like it came last. It now closes the open bubble.
- **The `@` file picker reaches deep files.** The list stopped after 500
  entries, filled level by level, so files below the second level of a busy
  folder never appeared. It now holds 10,000 entries up to 8 levels deep.

## [0.1.37] - 2026-09-30

### Security
- **urllib3 2.8.0.** Three urllib3 advisories were published on release day
  (CVE-2026-97687, CVE-2026-97688, CVE-2026-97689); the pinned 2.7.0 is
  affected. v0.1.36's dependency audit caught it after publishing, so this
  release is v0.1.36 plus the patched dependency.

## [0.1.36] - 2026-09-30

### Added
- **Claude Sonnet 5.5** (`claude-sonnet-5-5`) replaces Sonnet 5: 1M context,
  $2/$10 per million tokens, Anthropic's "best combination of speed and
  intelligence". Update Claude Code to 2.1.285 or later (`claude update`);
  2.1.280 answers but warns that it does not know the model.
- **GPT-6.1 Sol** (`gpt-6.1-sol`, max and ultra) replaces GPT-6 Sol and is the
  new Codex default: same price and 1.05M context, "near-Astra performance".
  It needs Codex 0.159 or later (`npm install -g @openai/codex@latest`): older
  versions are refused on a ChatGPT login.

### Changed
- **A retired model moves to its successor, not to the family flagship.** A tab
  left on Sonnet 5 opens on Sonnet 5.5 (it used to jump to Opus 5.5), and GPT-6
  Sol tabs move to GPT-6.1 Sol at the same effort. `INCLUDED_MODELS` entries
  naming a retired model keep offering its successor, with a warning in the log.

## [0.1.35] - 2026-09-27

### Fixed
- **Pasted images reach every agent, not only Claude.** Codex, OpenCode and
  Antigravity silently dropped a pasted screenshot and got only the text, so
  they answered that they could not see it. The image is now saved to
  `~/.shellteam/attachments/` (owner-only, kept 7 days): Codex receives it as
  an attached image, OpenCode and Antigravity get its path and open it
  themselves.
- **ShellTeam reopens on the tab you were using.** On a box whose first tab
  had been closed, every reload landed on the first tab. The cockpit now opens
  the conversation you last looked at, on any device, and the dashboard
  reopens on its last tab (Agents, Files, Terminal, ...) when the address has
  no `#tab`.
- **The usage bar under "Subscription" no longer looks stuck loading.** Its
  moving animation now shows only while a check is running. A provider that
  reports credits or reset counts instead of a percentage shows a still bar,
  and a usage check held open by a network proxy gives up after 90 seconds.

## [0.1.34] - 2026-09-25

Version 0.1.33 was never published: its tag was created on the wrong commit and deleted within a minute.

### Added
- **Company AI gateways.** If your company routes coding agents through its own
  gateway (LiteLLM, Portkey, an internal proxy), ShellTeam now uses it. Set
  `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN` (or `OPENAI_BASE_URL` +
  `OPENAI_API_KEY`) in `.env`, or enter it in Settings → AI providers → "Use a
  company gateway". The gateway runs ahead of any subscription, for the
  cockpit's agents, the connection test and nightly dreaming. A gateway address
  with no token is ignored, so a personal login never travels there. The model
  badge reads "Company gateway". Proxy and CA settings for corporate networks
  are documented in `.env.example`.

### Fixed
- **An API key is saved under the tab you pasted it on.** A key that did not
  start with `sk-ant-` pasted on the Claude tab was filed as the OpenAI key,
  and saving any key deleted that provider's subscription login, silently
  moving it to per-token billing. The tab now decides the provider, a key that
  belongs to the other provider is refused with a clear message, and a saved
  key is only a fallback: your subscription login is never touched.
- **Composio no longer reports usage to its own servers.** Its SDK sent a
  metric to telemetry.composio.dev for each call on boxes with a Composio key;
  that is now off.
- "Test active connection" no longer shows for a provider that is not
  connected.

## [0.1.32] - 2026-09-25

### Fixed
- **The side panel's buttons work on apps, not only on files.** An app on a
  port (an agent-built site, a dev server) opened in the panel showed no
  Comment or Edit, and Private and Share were greyed out. Comment and Edit now
  work on the owner's own view of an app page (edits go to the agent, which
  knows the source), Private toggles the port, and Share mints a signed 24h
  link. Visitors never receive the picker.

## [0.1.31] - 2026-09-24

### Fixed
- **Long background jobs no longer get their agent killed after an hour of
  silence (SHE-93).** The idle reaper treated a quiet background Bash task
  (a watcher on a multi-hour benchmark) as leaked, reaped the CLI, and the
  watcher died with it; the agent never reported and had to be prodded. A task
  now counts as running while its shell is alive (it holds the output file
  open for writing), however quiet it stays. Async subagents are released when
  their completion notification arrives instead of being counted forever, and
  the kill log states the real reason. When a CLI does die with tasks running
  (a crash, or the cockpit restarting for a release), the agent is resumed
  with a notice naming the lost tasks so it can check and restart them.

## [0.1.30] - 2026-09-22

### Added
- **Claude Opus 5.5** (`claude-opus-5-5`, released today) is the Claude Code
  default. Fable-level on most work at 40% less than Opus 5, 1M context. It
  needs **Claude Code 2.1.280 or newer**; an older CLI answers with a 400 that
  says so (`claude update` fixes it), and Fable 5.1 / Sonnet 5 / Haiku 4.5 keep
  working meanwhile.
- **GPT-6 Sol** (`gpt-6-sol`, max and ultra efforts) is the Codex default and
  **GPT-6 Luna** (`gpt-6-luna`) the cheap tier, both released today with 1.05M
  context at half the price of their GPT-5.6 namesakes. GPT-6 Astra stays the
  flagship. Sol and Luna need **Codex CLI 0.156.0 or newer** on a ChatGPT
  login (0.153.x is refused by the server and has no metadata for them).

### Changed
- Family defaults: Claude Code Opus 5 → Opus 5.5; Codex GPT-5.6 Sol (max) →
  GPT-6 Sol (max). Tabs pinned to a retired model move to the family default.
- In-place text edits in the side panel save with **Ctrl/Cmd+S** (Ctrl+Enter still works).

### Removed
- Opus 5 and the GPT-5.6 family (Sol, Terra, Luna) from the model picker: each
  is now beaten on every axis by its successor.

### Fixed
- **Side panel on a phone: the close button was off the screen.** Six header
  buttons in one row pushed ✕ (and Share, ↗) past the right edge once the
  Comment / Edit text buttons appeared. The row now scrolls, the buttons drop
  to icons when the panel is narrow, and ✕ sits outside the row so it can
  never move. The phone-geometry gate now opens the side panel and checks
  every header button.

## [0.1.29] - 2026-09-20

### Added
- **`VISITOR_REDIRECT_URL`**: send a browser that opens the dashboard without a
  session to your own page (a landing site, docs) instead of the `OWNER_TOKEN`
  prompt. The one-time `/?token=` link still signs the owner in first; the
  prompt stays the default when the variable is empty.
- **Review by pointing in the side panel.** Two new buttons on a report or
  deck: **Comment** puts the element you click into the chat's quote tray as
  `> file › selector` plus the quoted text, so the agent knows exactly which
  part you mean; **Edit text** lets you fix words in place, saved by an
  exact-match replace in the source file (an ambiguous or unmatched snippet is
  handed to the agent instead, never guessed). Owner's view only; the served
  document stays origin-sandboxed.

## [0.1.28] - 2026-09-15

### Fixed
- **Voice input now shows on boxes that transcribe through the managed relay.**
  A box holding only `SHELLTEAM_RELAY_URL` + `SHELLTEAM_RELAY_TOKEN` (no
  ElevenLabs key on disk) could transcribe, but the capability status keyed
  the mic on `ELEVENLABS_API_KEY` alone, so the cockpit never offered it.

### Changed
- The control plane logs one line when a terminal session opens and one when
  it closes (with its duration), so a box's request log tells "opened the
  Terminal tab" from "typed nothing" without reading shell history.

## [0.1.27] - 2026-09-11

### Fixed
- **Apps the agent deploys now open in the side panel.** The panel only
  recognised links ending in `.html`, so "here is your app:
  `https://kahava.<APP_DOMAIN>`" (a named route, or an `owner-<port>` host)
  left it shut while a report file opened it. Any page on an app host of this
  box now opens next to the chat; assets, the cockpit and the dashboard do not.
- Setup screen: the "get an API key" links under each provider's key field
  rendered in the browser's default blue; they now follow the cockpit palette.

## [0.1.26] - 2026-09-10

### Added
- **`INCLUDED_MODELS`: offer a box key "on us", limited to chosen models.**
  A key in `.env` used to read as the user's own: the cockpit skipped the
  setup screen and landed on the family's default (GPT-5.6 Sol for Codex)
  with every model one click away. Listing catalog ids in `INCLUDED_MODELS`
  flips that family to the "included" billing mode: the setup screen asks for
  the user's own subscription first and shows the included models as an
  "on us" button underneath; the picker lists only those models until a plan
  is connected; the server refuses any other model of that family; persisted
  defaults and tabs naming an excluded model are coerced, with a log line.
  Built for the live demo (a capped OpenAI key limited to GPT-5.6 Terra).
- **`PUBLIC_SHARING=off`: a box that can never make anything world-readable.**
  Public port toggles, signed share links (files and apps) and report
  publishing refuse with a clear 403, and the read side serves nothing as
  public even when a published set survives on disk. Unpublishing still works.
  For boxes strangers drive (the live demo), so a visitor cannot host a page
  on the operator's domain. Default on; sharing is unchanged for everyone else.

## [0.1.25] - 2026-09-10

### Fixed
- **Codex on an API key set in `.env` never authenticated.** The cockpit
  reported "codex=apikey" and passed `OPENAI_API_KEY` to the process, but only
  told Codex to use the OpenAI API provider when the key came from the Settings
  key file. A `.env`-keyed box (every provisioned box, the live demo) got 401
  "Missing bearer" on every Codex turn. The provider is now switched on
  whenever the spawn environment carries a key, which is exactly when the
  cockpit is in API-key mode.

### Added
- `scripts/qa/codex-steer.mjs`: drives a live cockpit with a real Codex process
  through the mid-turn cases (steer, Stop then send, burst, immediate
  follow-up, model switch, restart) and fails on any surfaced
  "already has an active writer" (docs/release-qa.md).

## [0.1.24] - 2026-09-10

### Fixed
- **Provisioned boxes had no in-box API secret.** `install.sh` only replaced an
  existing `SHELLTEAM_AI_TOKEN=` line; a `.env` written by hand or by a
  provisioner (owner keys only) never got one, so agents on the box could not
  share ports, publish reports or name apps. The installer now appends it.
- **The daily self-updater died on `sudo apt-get`.** Since v0.1.20 the owner
  loses sudo after the first install, and every re-run of `install.sh` still
  called apt unconditionally. It now skips apt when every package is present,
  and when something is missing without a usable sudo it stops with the exact
  root command instead of hanging.
- **Terminal reconnect flicker.** A dropped socket was retried every 2 s with
  the status line repainted each time. Retries now back off (2 s doubling to
  30 s), the line is written once per outage, and the frame no longer grows
  scrollbars from a 1 px viewport overflow.

## [0.1.23] - 2026-09-09

### Added
- **Named app routes.** Give an app running on a port a stable address:
  `https://<name>.<APP_DOMAIN>` -> port, registered from the box
  (`POST /internal/apps {"name","port"}`) or the Settings card ("App names").
  The name is served through the same gate as `<owner>-<port>`: private by
  default, a share link or the public toggle on the port applies to the name,
  and repointing the name to another port keeps the URL, installed PWAs and
  their localStorage. `POST /internal/ports/share` accepts `{"name": ...}` to
  mint the link on the named host. Reserved labels and `<label>-<digits>`
  names are refused; on-demand TLS issues certificates only for registered
  names. (docs/decisions/20260909-named-app-routes.md)

## [0.1.22] - 2026-09-09

### Added
- **Trial banner.** When `~/.shellteam/trial.json` exists (`ends_at`, `label`,
  `cta_url`, `cta_label`), the dashboard shows a countdown to `ends_at` and one
  link above the tabs. Written by whoever runs a time-boxed box (the
  shellteam.sh live demo); a box without the file renders nothing.

## [0.1.21] - 2026-09-09

### Changed
- **The public repository history starts fresh at this release.** Everything
  before v0.1.21 is now one commit; the code is unchanged. Boxes that sit
  exactly at a release tag (every managed box, every default install) follow
  the new lineage on their next update. A checkout carrying local commits is
  still refused, as before; move it by hand:
  `git fetch --tags && git checkout --detach v0.1.21 && ./install.sh <your flags>`.
- **The self-updater follows a restarted release lineage** when the checkout
  is clean and at a `v*` tag, instead of failing with "not an ancestor".

## [0.1.20] - 2026-09-07

### Changed
- **`--create-owner` no longer leaves agents with root.** The owner user it
  creates gets passwordless sudo for the install run only; the grant is
  removed when the run finishes, so agents on a shared box are confined to
  their own user. `--keep-sudo` keeps the old behaviour for a dedicated box.
  Re-run the installer later from a root shell:
  `sudo ./install.sh --create-owner <name> <flags>`. Existing boxes are
  untouched; to revoke by hand: `sudo rm /etc/sudoers.d/<name>`.
- **The docker group is only added by the browser module**, at the point of
  enabling it, with a note that Docker-socket access is root-equivalent.
  The install run uses `sudo docker` until the group lands.
- **SECURITY.md and the README now compare ShellTeam against running the
  CLI yourself** (approval prompts off, a token-gated web door, opt-in
  modules) instead of against container isolation, and give the recipe for
  sharing a box. The Apps tab states what connecting an app means for agents.

### Fixed
- **`--create-owner` forwarded environment variables were silently dropped.**
  The owner re-exec used `exec VAR=… ./install.sh`, which bash rejects, so
  `SHELLTEAM_ALLOW_UNPINNED_INSTALLERS=1` never reached the real install on
  the one path that provisions a fresh box. Now `exec env …`. Found by
  fresh-box QA of this release.

## [0.1.19] - 2026-09-07

### Fixed
- **Codex: a message sent while it is working no longer errors.** It is held
  until the running turn's process exits, then runs as its own turn, in order,
  like a mid-turn message with Claude Code. The second process used to die on
  the thread's writer lock and paint "already has an active writer" into the
  chat while the first kept running orphaned (SHE-107).
- **Spoken replies survive a phone going to sleep.** A reply that finished
  while the device was disconnected is read out once after the reconnect's
  history replay, for the tab that asked for it (SHE-104).
- **The cockpit can never signal its own session.** The process-tree kill
  helper refuses pids 0 and 1; a test's fake pid had reached `kill(-1)` and
  taken the whole user session down.

### Added
- **Apps tab** in the dashboard: connect GitHub and 500+ apps (Slack,
  Notion, Google Workspace, Jira, …) for every agent on the box. A curated
  shelf plus a search over Composio's whole catalog, one-click OAuth in a
  popup, connected apps listed with a Disconnect button, and a guided setup
  card when no Composio key is set yet. The GitHub card moved here from
  Settings.
- **Copy button on fenced code blocks** in agent replies, with a selection
  fallback on boxes reached over plain http (SHE-108).

## [0.1.18] - 2026-09-04

### Added
- **GPT-6 Astra in the Codex family.** `GPT-6 Astra (max)` (`gpt-6-astra`,
  1.05M context) heads the Codex model list. It needs Codex CLI 0.153.0 or
  newer, and OpenAI enables it per ChatGPT account over the days after launch:
  until yours is enabled the server answers a clear 400, so the Codex default
  stays GPT-5.6 Sol for now.

## [0.1.17] - 2026-09-03

### Added
- **Dreaming can run on Codex instead of Claude Code.** New `DREAM_ENGINE`
  (`claude` | `codex`), switchable from Settings → Dreaming and applied to the
  next sweep without a restart. The nightly knowledge extraction then runs
  `codex exec` on your ChatGPT plan (personal or enterprise), for boxes that
  have Codex but no Claude login. Optional `DREAM_CODEX_MODEL` pins a model;
  by default the Codex CLI's own default is used. Both `ANTHROPIC_API_KEY`
  and `OPENAI_API_KEY` are stripped from the extraction process whichever
  engine runs (docs/decisions/20260903-dreaming-engine-choice.md).

## [0.1.16] - 2026-09-02

### Changed
- **Fable 5.1 replaces Fable 5 as the Claude flagship model** (ID
  `claude-fable-5-1`, verified against the live Models API; 1M context, 128K
  output). Requires Claude Code 2.1.251 or newer — run `claude update` if the
  model is rejected with a version error.

### Added
- **Claude agents can now ask real multiple-choice questions in the chat.**
  AskUserQuestion works headless via the permission control protocol: the
  agent pauses mid-turn, the cockpit shows clickable options (plus a free-text
  answer), and the choice flows straight back into the same turn. Typing a
  normal message instead of clicking releases the agent with your text, and a
  pending question survives page reloads. Codex/OpenCode/Antigravity keep
  asking in plain text (no headless ask protocol exists for them yet — see
  docs/decisions/20260901-structured-questions-control-protocol.md).

### Fixed
- **Quota probes for "no data" providers are now skipped server-side too.**
  The 0.1.15 backoff only stopped an open page from re-polling; a fresh page
  load still respawned the provider CLIs and animated "Checking…" for up to
  ~24s. The control plane now reuses the cached "not reported" result for an
  hour, so the meter lands on the gray bar instantly; opening the quota panel
  still forces a real re-check.

## [0.1.15] - 2026-08-31

### Fixed
- **Quota meter stops re-probing a provider that doesn't report quota.** On
  plans that hide rate limits (seen with a business Codex subscription), the
  meter re-ran the provider probes every five minutes and animated "Checking…"
  forever. It now settles on the gray "not reported" bar after the first
  check, backs off to an hourly re-check so transient failures still
  self-heal, and a click on the meter always re-checks immediately.

## [0.1.14] - 2026-08-31

### Added
- **GLM 5.3 is OpenCode's default model**, replacing GLM 5.2 (near-frontier
  coding at a fraction of the premium-tier price), with **GLM 5.3 Flash** as
  the budget alternative at a tenth of its input price. Kimi K3 stays one
  click away as the premium pick. Both new models verified live through the
  Fireworks relay before shipping.

### Fixed
- **Browser tab: sign-in popups come to the front.** An OAuth popup (Google
  sign-in and friends) opens as a separate page; the tab bar previously only
  refreshed on a five-second poll and never switched to it, so the sign-in
  window sat unnoticed in a background tab. Tab discovery is now a persistent
  push socket and newly opened tabs are raised like a real browser would.
- **Browser tab: reconnects never dead-end.** A page that stops answering CDP
  wedges Steel's cast handler for minutes (it self-heals); the viewer's hard
  five-attempt retry cap turned that into a permanently dead tab with a
  "click to retry" message nothing was wired to. Reconnects now back off to
  30s and keep trying, with watchdogs that drop wedged sockets, verified to
  self-recover across a full control-plane restart with no page reload.
- **Browser tab: closing a background tab closed the active one instead**
  (Steel closes the page the socket is cast to, ignoring the requested id).
  Each close now targets the right tab.
- **CI: dependency audit unblocked.** `pip-audit` fails the public repo's CI
  on pip 26.1.2 (PYSEC-2026-3721); pip is bumped to 26.2.1.

## [0.1.13] - 2026-08-29

### Added
- **Reports tab.** Everything your agents wrote up, in one place: every report
  under `~/reports`, grouped by the workspace the agent was working in when it
  wrote it (recovered from write evidence in session transcripts), with
  search, keyboard-first navigation, a sandboxed preview, and one-click
  publish / expiring share links. Reveals itself once the first report exists;
  nightly dream reports get their own group.

### Security
- `/reports` joins the first-party shell CSP paths, with a regression test
  pinning the bug class that once shipped an unusable Knowledge tab.

## [0.1.12] - 2026-08-22

### Added
- **Audio replies.** A speaker toggle in the composer (Alt+A) delivers the
  agent's final reply as spoken audio alongside the text, powered by your
  ElevenLabs key — markdown, paths and code stripped to listenable prose.
- **Phone composer.** While typing on a phone, the attach/mic/audio buttons
  fold into one chevron so the text field gets its width back.

### Fixed
- Comment tray: comments no longer collapse to a clipped line after a tab
  switch, and hovering a comment no longer scrolls the transcript away.
- The GitHub card in Settings sizes its frame to fit — no more clipped repo
  list behind double scrollbars.
- Codex resume races ("thread already has an active writer") recover silently
  instead of painting a protocol error into the chat.
- One workspace picker: the header workspace button opens the same picker as
  the model menu.

## [0.1.11] - 2026-08-04

### Security
- **The publish toggle is origin-gated.** `POST /api/computers/reports`
  authenticates on the ambient master cookie, and `SameSite=lax` does not stop
  a *same-site* subdomain — the very origins that serve untrusted
  agent-generated HTML. It now refuses any origin but the dashboard, like the
  other capability routes. Previously the reports/+public/ confinement was the
  only thing bounding that gap.

### Fixed
- **The first-run wizard survives a page reload.** Connecting a provider in
  step 2 made the box look "already configured", so a reload before finishing
  (common right after the OAuth tab dance) silently marked onboarding done and
  skipped the GitHub and laptop-import steps. The wizard now remembers its
  step and resumes there.
- **A phantom `.git`** (a directory that is not a valid repository) no longer
  kills the whole laptop inventory.
- An import upload over the box's size cap now explains what to do instead of
  a bare "HTTP 413".

### Added
- **Pick your repos after connecting GitHub.** The GitHub card (onboarding and
  Settings) lists your repositories once signed in; tick the ones to bring
  over and they're cloned into your home folder with live progress. A repo
  whose name collides with an existing folder is flagged, never clobbered.
- **Publish any file from the editor.** The Files tab has a Private/Public
  toggle for the open file: one click (with a confirmation) makes it readable
  by anyone with the link and copies that link, another takes it back. The
  owner may publish anywhere in their home; in-box agents stay confined to
  `~/reports` and `~/public`, which is what those folders are for.
- **The laptop import asks which folder to scan** — your home by default; on
  WSL it also offers your Windows profile (`C:\Users\<you>`), where the real
  setup usually lives. `MIRROR_SCAN_HOME=<dir>` answers non-interactively, and
  repo discovery now covers `Documents\GitHub` and `source\repos`.
- **Folder upload** (SHE-99): the Files tab uploads a whole folder (button or
  drag-and-drop) with its structure intact, and a folder dropped into the chat
  is zipped in the browser and attached as one file.

### Changed
- The connect screen's agent tabs show provider logos with real names instead
  of "CC" / "CDX" (SHE-98).

## [0.1.10] - 2026-08-04

### Fixed
- **The import wizard no longer dies on a machine whose tools print control
  characters.** `manifest.json` was assembled by hand from raw command output,
  so an ANSI escape or CR in a `--version` line (seen on WSL) made it invalid
  JSON; the redaction pass then deleted it as unscrubbable and the wizard
  crashed on a missing file. Every value is now escaped and stripped of control
  characters, and a missing manifest fails loudly at the point it breaks.
- **The mirror stages your Claude account even when the login lives in a
  keystore.** `secure/logins/` only existed as a side effect of copying a
  credentials file, so on a machine where Claude Code keeps its login in
  Windows Credential Manager, or is simply signed out, the oauth-account
  extraction redirected into a directory that was not there: a raw "No such
  file or directory" on the terminal and the account identity silently
  dropped. The directory is now created up front, so the account is staged in
  both cases (including when `HOME` points at another profile, the documented
  way to mirror a Windows environment).

## [0.1.9] - 2026-08-04

### Fixed
- **Full-stack apps work on the box now** (frontend + backend as two ports —
  docs/decisions/20260804-fullstack-apps-on-the-box.md):
  - ShellTeam's own CORS middleware no longer answers (and 400s) the
    cross-subdomain preflights of proxied apps — a frontend on one port URL
    can finally POST to its backend on another; apps own their CORS policy.
  - The Steel browser container moved off `:3000` (Next.js/CRA's default —
    `npm run dev` died with EADDRINUSE on every `--full` box) to `STEEL_PORT`
    (default 3877, autopicked, in `.env`). Existing boxes migrate on their
    next install run.
  - ShellTeam's own service ports are reserved: they can't be flipped public
    (a public API_PORT would have served the control plane with the auth gate
    skipped) and `owner-<API_PORT>` no longer proxies the control plane into
    itself.
  - App-port responses stream through raw: SSE and chunked/long responses
    work, duplicate `Set-Cookie` headers are no longer merged (session +
    CSRF cookie pairs survive), and the 30s full-buffer cap is gone.
  - The WebSocket proxy negotiates subprotocols (Vite HMR's `vite-hmr`).
  - The cockpit's idle reaper no longer kills a CLI whose background Bash
    task (build, server) is still running — tracked from the stream, bounded
    by the same stale cap as subagents.
  - `sqlite3` is actually installed (the agent persona already claimed it).

### Added
- **Share a running app with an expiring link** — parity with file share
  links: `GET /api/auth/share?port=` (owner) / `POST /internal/ports/share`
  (agents). The link redeems into a cookie scoped to that one port subdomain
  and lapses on its own; rotating `OWNER_TOKEN` revokes all links. The
  fully-public port toggle remains for webhooks.
- The agent persona teaches the full-stack workflow: two port URLs, expiring
  share links first, and `systemd-run --user` so apps survive session cleanup
  and service restarts.

## [0.1.8] - 2026-08-03

### Fixed
- **Fresh installs no longer break when uv releases.** The uv installer was
  checksum-pinned against `https://astral.sh/uv/install.sh`, which always
  serves the *latest* release — so when Astral shipped uv 0.12.1 the pinned
  hash stopped matching and the guard (correctly) aborted every fresh install.
  The pin now targets the immutable versioned release artifact
  (`github.com/astral-sh/uv/releases/download/<version>/uv-installer.sh`), so
  it stays true until deliberately bumped
  (docs/decisions/20260803-pin-immutable-installer-artifacts.md). All three
  installer URLs are now constants quoted verbatim by `--plan`.
- **`SHELLTEAM_ALLOW_UNPINNED_INSTALLERS=1` now works with `--create-owner`.**
  The owner re-exec (`su -`, a login shell) wiped the environment, silently
  dropping the escape hatch our own mismatch error tells operators to use.
  Operator-facing variables are now forwarded across the re-exec explicitly.

### Changed
- **One brand type system across the cockpit** (Zilla Slab / Libre Franklin /
  Spline Sans Mono), self-hosted with vendored fonts and licenses — no
  third-party font CDN at runtime.

## [0.1.7] - 2026-07-28

### Security
- **`~/public` is no longer an ambient public mount.** Writing a file there no
  longer puts it on the internet — serving requires an explicit publish (the
  owner-authed toggle, which in-box agents can't call), closing a
  write-to-exfiltration path. `~/public` stays a staging convention; URLs are
  unchanged. Directories are now publishable in one action (segment-prefix
  match). Upgraded boxes migrate existing `~/public` content once so links
  survive, logging the full world-readable inventory
  (docs/decisions/20260728-no-ambient-public-grant.md).
- **Exposure inventory**: `GET /api/computers/exposure` and a boot log line list
  every world-readable path with per-directory file counts — exposure is no
  longer invisible.
- **noindex**: served home content carries `X-Robots-Tag: noindex, nofollow`;
  `/robots.txt` is served unauthenticated with `Disallow: /`.
- **Enumeration throttle**: a dedicated 20/min/IP limiter on unpublished-path
  reads; a private path stays byte-identical to a nonexistent one.
- **Third-party installer scripts are checksum-pinned.** NodeSource (runs as
  root), uv, and Antigravity are downloaded, verified against a pinned sha256,
  and only then executed — a changed upstream aborts the install
  (`SHELLTEAM_ALLOW_UNPINNED_INSTALLERS=1` is the explicit, warned override).
- **Dreaming hardened against memory poisoning**: the extraction prompts treat
  transcripts as untrusted data (dropping any planted "remember this" text),
  `DREAM_REVIEW=all` queues every proposal for owner review, and SECURITY.md
  documents the persistence threat model.

### Added
- **`install.sh --plan`**: prints every change the given flags would make to
  this box (packages, pinned fetches, systemd units, sudoers, Caddy, files,
  ports) and exits without touching anything — the executable FOOTPRINT.md.

### Changed
- The WebSocket terminal now runs on a native async PTY session
  (event-driven reads, no threads) instead of the leftover docker-py exec
  shim — OSS boxes carry no Docker code path for the terminal.

## [0.1.6] - 2026-07-28

### Fixed
- Editor deep links (`/_editor/<path>`) no longer hang on "Select a file to
  edit" — the dashboard CSP was blocking Monaco on proxied pages.
- Fresh native installs no longer 500 on report publishing / profile saves
  (`DATA_DIR` defaulted to the Cloud-era `/data/users`).
- Per-tab composer drafts; stable tab titles that survive compaction; tabs no
  longer pop up from other views' status broadcasts.
- The installer verifies the stack after start (health probes, port preflight,
  DNS hard-fail, honest public-URL banner) instead of printing success over a
  dead service.
- In-box AI skills (tts/stt/image/docs) now reach the control plane on native
  boxes (they used Cloud's `host.docker.internal`).

### Security
- The laptop-side mirror scripts are now served **by your own box**
  (`/api/mirror/mirror-import.sh`, `/api/mirror/mirror-inventory.sh`) at
  exactly its installed version, instead of being fetched from the GitHub
  `main` branch — no mutable git ref or third party sits in the path of code
  that reads your laptop, and the script pair can never version-skew against
  the box (docs/decisions/20260728-wizard-scripts-served-from-box.md).

### Added
- The mirror detects secrets-manager CLIs (Infisical, Doppler, 1Password `op`,
  Vault, teller, chamber): users whose keys live in a service need the CLI
  installed plus one login on the box, and the `migrate` skill now knows that
  instead of walking them through `.env` recreation.
- **Environment Mirror**: `scripts/mirror-inventory.sh` inventories your laptop
  (macOS/Linux/WSL, read-only, secrets excluded + redacted) and the new
  `migrate` skill reproduces the setup on the box — packages, dotfiles, agent
  config, repos — with an honest report of what didn't map (INSTALL.md §5.1).
- **Import wizard** on top of the mirror: Settings (and the first-run wizard)
  mint a one-command import that opens a local checkbox UI on the laptop
  (`scripts/mirror-import.sh`) and uploads the selection over TLS to the box,
  which auto-starts the migration in a cockpit tab. Opt-in "direct only"
  sections carry Claude/Codex logins, authenticated MCPs, and chat history —
  never written into a shareable tarball (contract-tested); the command embeds
  a 24-hour purpose-bound upload pass, not the master token.
- Context-budget meter in the cockpit status bar (tokens used vs the model's
  window, per tab).
- `npm test` for the cockpit; tests for the agent launch-layer flag seam and
  the installer; hermetic Python test env (no more phantom reds).
- `docs/ARCHITECTURE.md`, `CONTRIBUTING.md`, issue/PR templates.

### Removed
- Dead Cloud-era surfaces: `/internal/push`, `/internal/resolve`,
  `POST /api/computers/profile` (wrote user dotfiles), `qa/` (Supabase/docker
  QA), `registry/` (hosted-DNS provisioning), push + share-folder skills.

### Security
- `/internal/check-domain` restricted to loopback; terminal WS authenticates
  before accept; enrollment links pinned to `APP_DOMAIN`; nginx no longer
  follows non-owner symlinks (`~/public/x -> /etc/…` no longer serves).
