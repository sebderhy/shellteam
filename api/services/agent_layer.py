"""ShellTeam's additive **agent launch-layer** (OSS native edition).

Instead of mutating the owner's coding-agent dotfiles (``~/.claude``,
``~/.claude.json`` …) — the Cloud-style behaviour in ``agent_config.py`` that
overwrote user hooks/MCP/permissions — the OSS edition composes ShellTeam's
additions **at agent-launch time** and persists them only inside ShellTeam's own
namespace (``~/.shellteam/agent-layer/``).

For Claude Code the whole bundle (skills + hooks + MCP servers) is packaged as a
single **session-only plugin** loaded with ``--plugin-dir``, plus a persona file
loaded with ``--append-system-prompt-file``. The cockpit and the ShellTeam-managed
terminal pass those flags; a ``claude`` the user runs by hand in their own shell
gets *only* their own config. See ``docs/design/vps-footprint.md``.

Nothing here ever writes to the user's dotfiles.
"""

import json
import logging
import os
import re
import shutil
from pathlib import Path

import yaml

from api.config import APP_DOMAIN, BROWSER_GATE_PORT, MODULES, SIBLING_PORT_HOSTS
from api.services.agent_config import (
    AI_PROXY_BASE,
    CONFIG_TEMPLATE_DIR,
    SHARED_TEMPLATE_DIR,
)
from api.services.model_catalog import pi_provider_models

log = logging.getLogger(__name__)

# ShellTeam's own namespace under the owner's home — removable as a unit.
STATE_DIRNAME = ".shellteam"
LAYER_SUBPATH = (STATE_DIRNAME, "agent-layer")

# Where the owner's agents reach the browser: the cockpit's gate on loopback
# (BROWSER_GATE_PORT), which forwards to the Steel container. Never Steel's own
# port: the gate is what refuses an agent while the owner holds the browser
# (SHE-170). The template placeholder stays the literal `ws://127.0.0.1:3000`
# and is rewritten here.
BROWSER_CDP_ENDPOINT = os.environ.get(
    "BROWSER_CDP_ENDPOINT", f"ws://127.0.0.1:{BROWSER_GATE_PORT}"
)

# Where in-box tools (skills, persona snippets) reach the control plane. Native
# boxes talk to the loopback API port; the Cloud form `host.docker.internal:8000`
# never resolves outside a container, so any template still carrying it is
# rewritten at render time.
API_BASE = f"http://127.0.0.1:{os.environ.get('API_PORT', '8000')}"

PLUGIN_NAME = "shellteam"

# The vault CLI agents call by absolute path (SHE-135): no PATH change, so the
# purity gate holds and nothing is installed outside the repo.
SECRETS_CLI = Path(__file__).resolve().parents[2] / "bin" / "shellteam-secrets"
BROWSER_CLI = Path(__file__).resolve().parents[2] / "bin" / "shellteam-browser"


def _hydrate(text: str, username: str) -> str:
    """Substitutions applied to every rendered template (persona + skills)."""
    text = text.replace("{username}", username)
    text = text.replace("{api_base}", API_BASE)
    text = text.replace("{shellteam_secrets}", str(SECRETS_CLI))
    text = text.replace("{shellteam_browser}", str(BROWSER_CLI))
    # Legacy Cloud literal — rewrite so stale templates still work natively.
    return text.replace("http://host.docker.internal:8000", API_BASE)


def layer_dir(home_dir: Path) -> Path:
    """``~/.shellteam/agent-layer`` — ShellTeam's launch-layer root."""
    return home_dir.joinpath(*LAYER_SUBPATH)


def claude_plugin_dir(home_dir: Path) -> Path:
    return layer_dir(home_dir) / "claude"


def claude_system_prompt_file(home_dir: Path) -> Path:
    return layer_dir(home_dir) / "system-prompt.md"


def harness_skills_dir(home_dir: Path) -> Path:
    """Canonical, rendered ShellTeam skills shared by every cockpit agent."""
    return layer_dir(home_dir) / "harness" / "skills"


def antigravity_workspace_dir(home_dir: Path) -> Path:
    """A ShellTeam-owned workspace whose plugin is added to AGY per session.

    Antigravity discovers workspace plugins from ``.agents/plugins``. Passing
    this directory through its ``--add-dir`` flag loads the plugin for a cockpit
    session without installing anything into ``~/.gemini`` or the user's repo.
    """
    return layer_dir(home_dir) / "antigravity-workspace"


def antigravity_plugin_dir(home_dir: Path) -> Path:
    return antigravity_workspace_dir(home_dir) / ".agents" / "plugins" / PLUGIN_NAME


def codex_session_home_dir(home_dir: Path) -> Path:
    """ShellTeam-owned HOME overlay used only for cockpit Codex sessions.

    Codex discovers global skills under ``$HOME/.agents/skills``. The overlay
    exposes the owner's existing home entries through symlinks while placing the
    shared ShellTeam skills at that discovery path, so no user config is edited.
    """
    return layer_dir(home_dir) / "codex-home"


def codex_overrides_file(home_dir: Path) -> Path:
    return layer_dir(home_dir) / "codex" / "overrides.json"


# The static Pi extension shipped in the repo; copied verbatim into the layer.
PI_EXTENSION_SOURCE = Path(__file__).parent.parent.parent / "computer" / "pi-layer" / "shellteam.ts"


def pi_layer_dir(home_dir: Path) -> Path:
    """``~/.shellteam/agent-layer/pi/`` — the extension the cockpit loads with
    ``pi -e`` and the ``layer.json`` it reads (see ``computer/pi-layer/shellteam.ts``)."""
    return layer_dir(home_dir) / "pi"


def pi_extension_file(home_dir: Path) -> Path:
    return pi_layer_dir(home_dir) / "shellteam.ts"


def pi_layer_file(home_dir: Path) -> Path:
    return pi_layer_dir(home_dir) / "layer.json"


def _legacy_opencode_config_file(home_dir: Path) -> Path:
    """Where the retired OpenCode layer lived; removed on every build."""
    return layer_dir(home_dir) / "opencode.json"


def _pi_mcp_server(config: dict) -> dict | None:
    """Translate a canonical MCP server into the shape Pi's registerMcpServer takes."""
    if "url" in config:
        return {k: config[k] for k in ("url", "headers") if config.get(k)}
    if "command" in config:
        return {k: config[k] for k in ("command", "args", "env") if config.get(k)}
    return None


def build_pi_layer(mcp_servers: dict) -> dict:
    """The JSON the Pi extension reads: the relayed Fireworks provider (always)
    and the MCP servers the enabled modules add (``{}`` in pure core).

    Credentials are never written here: the provider names the env vars that
    hold them (``apiKeyEnv`` / ``headersEnv``) and Pi resolves them at launch.
    """
    return {
        "provider": {
            "baseUrl": f"{AI_PROXY_BASE}/internal/ai/fireworks/v1",
            "api": "openai-completions",
            "apiKeyEnv": "SHELLTEAM_AI_TOKEN",
            "headersEnv": {"X-Shellteam-User-Id": "SHELLTEAM_USER_ID"},
            # Sourced from config/models.json: add a Fireworks model there, no code change.
            "models": pi_provider_models(),
        },
        "mcpServers": {
            name: translated
            for name, cfg in mcp_servers.items()
            if (translated := _pi_mcp_server(cfg)) is not None
        },
    }


def _build_pi_layer(home_dir: Path, mcp_servers: dict) -> Path:
    """Write ``pi/layer.json`` (0600: MCP headers can hold bearer tokens) and copy
    the static extension next to it. Drops the retired OpenCode config."""
    directory = pi_layer_dir(home_dir)
    directory.mkdir(parents=True, exist_ok=True)
    layer_file = pi_layer_file(home_dir)
    layer_file.touch(mode=0o600, exist_ok=True)
    layer_file.chmod(0o600)
    layer_file.write_text(json.dumps(build_pi_layer(mcp_servers), indent=2))
    extension = pi_extension_file(home_dir)
    shutil.copyfile(PI_EXTENSION_SOURCE, extension)
    extension.chmod(0o644)
    _remove_artifact(_legacy_opencode_config_file(home_dir))
    return directory


def layer_manifest_file(home_dir: Path) -> Path:
    """``~/.shellteam/agent-layer/layer.json`` — the purity-gate manifest.

    Written on every build. Records the enabled modules and which layer
    artifacts exist, so the Node spawners (``agent-layer.mjs``) know whether to
    pass any flags at all WITHOUT parsing .env. No manifest + no artifacts =
    pure core; the contract test pins the spawn argv in that state.
    """
    return layer_dir(home_dir) / "layer.json"


def claude_mcp_config_file(home_dir: Path) -> Path:
    """``~/.shellteam/agent-layer/claude-mcp.json`` — ShellTeam's MCP servers.

    Passed to Claude with ``--mcp-config`` (additive, NOT ``--strict``). MCP must
    ride here, *not* in the plugin's ``.mcp.json``: Claude Code health-checks a
    plugin's MCP servers but never exposes their tools to the agent, so cockpit
    agents saw zero MCP tools (browser/linear/deepwiki all dark). ``--mcp-config``
    is the path that actually surfaces the tools. Verified 2026-06-30.
    """
    return layer_dir(home_dir) / "claude-mcp.json"


def _browser_server(cdp_endpoint: str, tmp_dir: str) -> dict:
    """The Playwright/Steel browser MCP from the template, rewritten for a
    concrete deployment: the template ships Cloud placeholders (loopback CDP,
    ``/home/user/tmp``); every consumer (owner box, employee container) supplies
    its own endpoint + screenshot dir through here."""
    template = json.loads((CONFIG_TEMPLATE_DIR / "claude.json").read_text())
    browser = template["mcpServers"]["browser"]
    if "args" in browser:
        browser["args"] = [
            tmp_dir if a == "/home/user/tmp"
            else (cdp_endpoint if a == "ws://127.0.0.1:3000" else a)
            for a in browser["args"]
        ]
    return browser


def canonical_mcp_servers(
    home_dir: Path, user_id: str = "", modules: frozenset | set | None = None
) -> dict:
    """The MCP servers ShellTeam adds to cockpit agents — single source of truth.

    Rendered for the *native* box (real ``$HOME``, loopback Steel endpoint).
    Every server is module-gated (the core-purity guarantee): with no modules
    enabled this returns ``{}`` and cockpit agents see zero ShellTeam MCP.

      persona  → context7 + deepwiki (the docs lookups the persona/skills teach)
      browser  → the Steel browser MCP
      composio → Composio Tool Router (needs COMPOSIO_API_KEY too)
      linear   → Linear's hosted MCP (needs LINEAR_API_KEY too)

    This dict is fed to Claude's ``--mcp-config`` and (in the OSS path) to the
    secondary-agent config builders, so all agents see the same servers.
    """
    if modules is None:
        modules = MODULES
    template = json.loads((CONFIG_TEMPLATE_DIR / "claude.json").read_text())
    template_servers = template.get("mcpServers", {})

    servers: dict = {}
    if "persona" in modules:
        servers.update(
            {n: cfg for n, cfg in template_servers.items() if n != "browser"}
        )

    if "browser" in modules and "browser" in template_servers:
        servers["browser"] = _browser_server(BROWSER_CDP_ENDPOINT, str(home_dir / "tmp"))

    # Servers that need a key are reached through ShellTeam's relay, which adds
    # the key itself: no file agents are given holds one (SHE-203).
    from api.services import mcp_relay

    if "composio" in modules:
        if user_id and mcp_relay.current_key("COMPOSIO_API_KEY"):
            try:
                from api.services.composio import generate_mcp_config
                session = generate_mcp_config(user_id)
                if set(session.get("headers") or {}) != {"x-api-key"}:
                    raise ValueError(f"unexpected Composio session headers {sorted(session.get('headers') or {})}")
                mcp_relay.remember_composio_session(session["url"])
                servers["composio"] = mcp_relay.relay_server("composio")
            except Exception:
                log.warning("Composio MCP generation failed for %s", user_id, exc_info=True)
        else:
            log.warning(
                "Module 'composio' is enabled but COMPOSIO_API_KEY is not set — "
                "Composio MCP NOT added. Add the key in Settings -> Secrets or drop the module."
            )

    # Linear's hosted server accepts a personal API key in the Authorization
    # header, so agents can file/read issues with no interactive OAuth — the
    # right fit for a single-owner box. https://linear.app/docs/mcp
    # A project's own key is chosen per chat by the cockpit (agent-layer.mjs).
    if "linear" in modules:
        if mcp_relay.current_key("LINEAR_API_KEY"):
            servers["linear"] = mcp_relay.relay_server("linear")
            log.info("Linear MCP enabled through the relay (LINEAR_API_KEY set)")
        else:
            log.warning(
                "Module 'linear' is enabled but LINEAR_API_KEY is not set — "
                "Linear MCP NOT added. Add the key in Settings -> Secrets or drop the module."
            )

    return servers


def _toml_value(v) -> str:
    """Encode a Python value as a TOML literal for a Codex ``-c key=<value>`` flag.

    JSON happens to be valid TOML for strings and string-arrays; dicts need an
    inline table (`{ k = "v" }`), which JSON doesn't produce.
    """
    if isinstance(v, dict):
        inner = ", ".join(f"{json.dumps(k)} = {json.dumps(val)}" for k, val in v.items())
        return f"{{ {inner} }}"
    return json.dumps(v)


def _codex_header_env_name(server: str, header: str) -> str:
    """Env var carrying one MCP header value into Codex. Keep in sync with
    ``headerEnvName`` in computer/ai-chat/lib/agent-layer.mjs."""
    return re.sub(r"[^A-Z0-9]", "_", f"SHELLTEAM_MCP_{server}_{header}_SECRET".upper())


def codex_header_env(mcp_servers: dict) -> dict[str, str]:
    """The MCP header values Codex needs in its environment at spawn."""
    return {
        _codex_header_env_name(name, header): value
        for name, cfg in mcp_servers.items()
        if "url" in cfg
        for header, value in (cfg.get("headers") or {}).items()
    }


def codex_env_file(home_dir: Path) -> Path:
    return layer_dir(home_dir) / "codex" / "env.json"


def build_codex_overrides(
    home_dir: Path,
    mcp_servers: dict,
    include_doc_fallback: bool = True,
    developer_instructions: str | None = None,
) -> list[str]:
    """Codex `-c key=value` overrides — ShellTeam's additions, composed at launch.

    Codex has no `--plugin-dir`; instead it layers `-c` overrides on top of the
    user's base `~/.codex/config.toml` (verified additive). Model, sandbox, and
    approval are already passed as spawn flags by the cockpit, so this adds the
    MCP servers and (persona module only) the AGENTS.md/CLAUDE.md doc fallback.
    The Node launch adapter supplies the shared rendered harness as an additive
    `developer_instructions` override at spawn, so project knowledge is composed
    identically for all agents. Never use `model_instructions_file`, which
    REPLACES Codex's base instructions. Without the additive prompt Codex
    invented file URLs — port subdomains, raw /home paths, `:N` suffixes
    (SHE-64).
    The optional OpenAI-API provider block is added by the cockpit at spawn (it
    depends on runtime key state, not on this build). Writes nothing.
    """
    overrides: list[str] = []
    if include_doc_fallback:
        overrides.append(
            f"project_doc_fallback_filenames={_toml_value(['AGENTS.md', 'CLAUDE.md'])}"
        )
    if developer_instructions:
        overrides.append(f"developer_instructions={_toml_value(developer_instructions)}")
    for name, cfg in mcp_servers.items():
        if "url" in cfg:
            overrides.append(f"mcp_servers.{name}.url={_toml_value(cfg['url'])}")
            if cfg.get("headers"):
                # Header values are keys. Codex reads them from its environment
                # (codex_header_env), never from argv, where `ps` shows them to
                # every local user for the life of the process (SHE-165).
                names = {h: _codex_header_env_name(name, h) for h in cfg["headers"]}
                overrides.append(f"mcp_servers.{name}.env_http_headers={_toml_value(names)}")
        elif "command" in cfg:
            overrides.append(f"mcp_servers.{name}.command={_toml_value(cfg['command'])}")
            if cfg.get("args"):
                overrides.append(f"mcp_servers.{name}.args={_toml_value(cfg['args'])}")
    return overrides


def _render_box_template(template: str, username: str, home_dir: Path) -> str:
    """Rewrite a Cloud-placeholder template for the *real* box.

    The templates use Cloud placeholders: `/home/user`, `{username}.localhost`
    (file host), and `{username}-PORT.localhost` (port host). Rewrite them to this
    box's real home and domain. On a public deploy APP_DOMAIN is the owner's file
    host (e.g. `box.example.com`); port hosts hang off its registrable base.

    On a LOCALHOST box the subdomain forms must not survive hydration: the old
    passthrough taught agents `https://<owner>.localhost/…` — no TLS, no port,
    dead links (SHE-77). Render the canonical main-domain path form instead
    (`http://localhost:<API_PORT>/…`), and point port previews at the sibling
    local port (`http://localhost:3000`), which is how a localhost box actually
    exposes them.
    """
    # A --lan-host box (APP_DOMAIN is one of SIBLING_PORT_HOSTS) has no TLS
    # proxy and no wildcard DNS: it renders like localhost, under its own name
    # (SHE-248).
    direct = not APP_DOMAIN or APP_DOMAIN == "localhost" or APP_DOMAIN.lower() in SIBLING_PORT_HOSTS
    if not direct:
        rendered = template.replace("{username}.localhost", APP_DOMAIN)
        # Port-preview hosts hang off the FULL dashboard domain — the proxy's
        # SUBDOMAIN_RE matches `<owner>-<port>.<APP_DOMAIN>` and the Caddy
        # wildcard covers `*.APP_DOMAIN`. The old registrable-base rewrite
        # (`owner-3000.example.com` for APP_DOMAIN=box.example.com) taught URLs
        # that resolve nowhere (SHE-77 sibling defect).
        rendered = rendered.replace(".localhost", f".{APP_DOMAIN}")  # port hosts
    else:
        api_port = os.environ.get("API_PORT", "8000")
        host = APP_DOMAIN or "localhost"
        rendered = re.sub(
            r"https://\{username\}-(PORT|[0-9]+)\.localhost", rf"http://{host}:\1", template
        )
        rendered = rendered.replace("https://{username}.localhost", f"http://{host}:{api_port}")
    rendered = _hydrate(rendered, username)
    return rendered.replace("/home/user", str(home_dir))


def _persona_template_with_environment() -> str:
    """The raw CLAUDE.md harness with the shared environment snippet injected —
    the single source of truth both the owner persona and the employee harness
    render from (so the cloud-computer guidance is never duplicated)."""
    template = (CONFIG_TEMPLATE_DIR / "CLAUDE.md").read_text()
    env_snippet = (SHARED_TEMPLATE_DIR / "environment.md").read_text().strip()
    return re.sub(
        r"<!-- BEGIN:environment -->.*?<!-- END:environment -->",
        f"<!-- BEGIN:environment -->\n{env_snippet}\n<!-- END:environment -->",
        template,
        flags=re.DOTALL,
    )


def _render_persona(username: str, home_dir: Path) -> str:
    """Render the CLAUDE.md template into an appended-system-prompt string.

    Same hydration the Cloud path applied (environment snippet + ``{username}``)
    but targeted at the *real* box. Never written to ``~/.claude/CLAUDE.md``.
    """
    return _render_box_template(_persona_template_with_environment(), username, home_dir)


def drop_section(text: str, name: str) -> str:
    """``text`` without its ``<!-- BEGIN:name -->…<!-- END:name -->`` block
    (and the blank line after it)."""
    return re.sub(rf"[ \t]*<!-- BEGIN:{name} -->.*?<!-- END:{name} -->[ \t]*\n?\n?",
                  "", text, flags=re.DOTALL)


def _owner_persona(username: str, home_dir: Path, modules: frozenset | set) -> str:
    """The persona as the owner's agents receive it. Without the ``browser``
    module its browser section goes. With memory on
    (``dreaming``), its section asking each agent to keep a memory of its own
    goes: there is one memory, and the launch text says how to search it and
    leave it a note (K15)."""
    text = _render_persona(username, home_dir)
    # No browser module, no browser: an agent told it has one goes looking for
    # tools that are not there (and the rules for it would be noise).
    if "browser" not in modules:
        text = drop_section(text, "browser")
    return drop_section(text, "memory") if "dreaming" in modules else text


def _scaffold_plugin(home_dir: Path, description: str) -> Path:
    """A fresh, empty plugin dir with its plugin.json — shared scaffolding for
    the persona and employee plugins (rebuilt from scratch so updates propagate)."""
    plugin = claude_plugin_dir(home_dir)
    if plugin.exists():
        shutil.rmtree(plugin)
    (plugin / ".claude-plugin").mkdir(parents=True, exist_ok=True)
    (plugin / ".claude-plugin" / "plugin.json").write_text(json.dumps({
        "name": PLUGIN_NAME,
        "version": "0.1.0",
        "description": description,
    }, indent=2))
    return plugin


def _skill_required_bins(skill_md_text: str) -> list[str]:
    """Binaries a skill declares as hard requirements in its SKILL.md
    frontmatter (any ``requires: {bins: [...]}`` nested under ``metadata``, the
    convention the ``gws-*`` skills ship as ``metadata.openclaw.requires.bins``).

    No CLI enforces this at runtime. Verified empirically against Claude Code
    v2.1.215: the string ``openclaw`` does not appear in the bundle and no
    ``bins`` occurrence relates to skill gating, so the frontmatter is inert
    metadata to every agent. The gate therefore lives at layer-build time
    (``_copy_rendered_skills``)."""
    match = re.match(r"^---\n(.*?)\n---", skill_md_text, flags=re.DOTALL)
    if not match:
        return []
    frontmatter = yaml.safe_load(match.group(1)) or {}
    bins: list[str] = []

    def collect(node: object) -> None:
        if not isinstance(node, dict):
            return
        requires = node.get("requires")
        if isinstance(requires, dict) and isinstance(requires.get("bins"), list):
            bins.extend(str(b) for b in requires["bins"])
        for value in node.values():
            collect(value)

    collect(frontmatter.get("metadata") or {})
    return bins


def _copy_rendered_skills(
    skills_src: Path, destination: Path, username: str,
    only: set[str] | None = None, render=None,
) -> None:
    """Copy + render each skill dir from ``skills_src`` into ``destination``,
    ADDITIVELY (never clears ``destination``, so several sources can be layered).
    ``only`` limits to the named skills; ``render`` transforms each SKILL.md
    (defaults to the plain ``{username}`` hydration used for the owner harness).

    Skills whose frontmatter declares required binaries that are not on PATH
    are skipped: shipping them would teach the agent commands that cannot run
    (the ``gws-*`` family needs the ``gws`` CLI, which native installs do not
    provision). The layer is rebuilt on every API boot, so installing the
    binary makes the skills appear on the next restart."""
    if not skills_src.is_dir():
        return
    if render is None:
        render = lambda text: _hydrate(text, username)
    destination.mkdir(parents=True, exist_ok=True)
    for skill_dir in sorted(skills_src.iterdir()):
        if only is not None and skill_dir.name not in only:
            continue
        skill_md = skill_dir / "SKILL.md"
        if not skill_md.is_file():
            continue
        skill_text = skill_md.read_text()
        missing = [b for b in _skill_required_bins(skill_text) if shutil.which(b) is None]
        if missing:
            log.info(
                "Skipping skill '%s': required binaries not on PATH: %s "
                "(declared in SKILL.md frontmatter requires.bins; install them "
                "and restart to enable the skill)",
                skill_dir.name, ", ".join(missing),
            )
            continue
        dst = destination / skill_dir.name
        shutil.copytree(skill_dir, dst)
        (dst / "SKILL.md").write_text(render(skill_text))


def _render_skills(skills_src: Path, destination: Path, username: str) -> None:
    """Render the owner harness skills into the canonical, agent-neutral dir."""
    _remove_artifact(destination)
    _copy_rendered_skills(skills_src, destination, username)


def _copy_canonical_skills(skills_dir: Path, destination: Path) -> None:
    """Copy the already-rendered source of truth into a CLI-specific package."""
    if skills_dir.is_dir():
        shutil.copytree(skills_dir, destination / "skills")


def _build_claude_plugin(home_dir: Path, skills_dir: Path) -> Path:
    """(Re)build the session-only Claude plugin: skills + hooks.

    Loaded with ``--plugin-dir``. Rebuilt from scratch each call so template
    updates propagate; lives entirely under ``~/.shellteam`` — never user dotfiles.
    MCP servers are NOT bundled here — Claude Code doesn't surface a plugin's MCP
    tools to the agent; they go in ``claude-mcp.json`` (loaded via ``--mcp-config``).
    """
    plugin = _scaffold_plugin(home_dir, "ShellTeam agent layer — skills and hooks.")
    _copy_canonical_skills(skills_dir, plugin)

    # Hooks — point at the repo's hook scripts (absolute), wrapped in the plugin
    # hooks.json shape ({ "hooks": { <Event>: [...] } }).
    settings = json.loads((CONFIG_TEMPLATE_DIR / "settings.json").read_text())
    hooks = settings.get("hooks", {})
    hooks_str = json.dumps({"hooks": hooks}).replace(
        "/opt/claude-config", str(CONFIG_TEMPLATE_DIR)
    )
    (plugin / "hooks").mkdir(exist_ok=True)
    (plugin / "hooks" / "hooks.json").write_text(hooks_str)

    return plugin




def _remove_artifact(path: Path) -> None:
    """Delete a layer artifact (file or dir) if present — purity means ABSENT,
    not just unreferenced, so a box downgraded to core actually sheds the layer."""
    if path.is_dir():
        shutil.rmtree(path)
    elif path.exists():
        path.unlink()


def _antigravity_mcp_server(config: dict) -> dict | None:
    """Translate the canonical MCP schema into Antigravity's native shape."""
    if "url" in config:
        result = {"serverUrl": config["url"]}
        if config.get("headers"):
            result["headers"] = config["headers"]
        return result
    if "command" in config:
        result = {"command": config["command"]}
        for key in ("args", "env", "cwd"):
            if config.get(key):
                result[key] = config[key]
        return result
    return None


def _build_antigravity_plugin(
    home_dir: Path,
    skills_dir: Path,
    prompt_file: Path,
    mcp_servers: dict,
) -> Path:
    """Build AGY's session-only workspace plugin under ShellTeam's namespace."""
    workspace = antigravity_workspace_dir(home_dir)
    _remove_artifact(workspace)
    plugin = antigravity_plugin_dir(home_dir)
    plugin.mkdir(parents=True, exist_ok=True)
    (plugin / "plugin.json").write_text(json.dumps({
        "$schema": "https://antigravity.google/schemas/v1/plugin.json",
        "name": PLUGIN_NAME,
        "description": "ShellTeam shared coding-agent harness.",
    }, indent=2))
    _copy_canonical_skills(skills_dir, plugin)

    if prompt_file.is_file():
        rules = plugin / "rules"
        rules.mkdir(exist_ok=True)
        (rules / "shellteam.md").write_text(prompt_file.read_text())

    servers = {
        name: translated
        for name, cfg in mcp_servers.items()
        if (translated := _antigravity_mcp_server(cfg)) is not None
    }
    if servers:
        (plugin / "mcp_config.json").write_text(json.dumps({"mcpServers": servers}, indent=2))
    return workspace


def _remove_runtime_mcp_files(home_dir: Path) -> None:
    """The cockpit writes per-project MCP configs at each spawn. Older ones
    held keys (before SHE-203): a build removes them all; the next spawn
    writes them again from this build."""
    runtime = layer_dir(home_dir) / "runtime"
    if not runtime.is_dir():
        return
    # opencode-*.json: the retired OpenCode agent's copies, left on upgraded boxes.
    for pattern in ("claude-mcp-*.json", "pi-*.json", "antigravity-*", "opencode-*.json"):
        for path in runtime.glob(pattern):
            _remove_artifact(path)


def _symlink_session_home_entry(link: Path, target: Path) -> None:
    """Expose an existing owner-home entry from Codex's ShellTeam-owned overlay.

    RELATIVE symlink, never absolute: the employee home is bind-mounted at a
    different path inside the container (``/home/employee``), so an absolute
    host path would dangle there — silently breaking ``.gitconfig`` (git push
    auth) and ``MEMORY.md`` for Codex sessions. A relative link resolves under
    both roots (target and link always share the home tree)."""
    if link.exists() or link.is_symlink():
        return
    rel = os.path.relpath(target, link.parent)
    link.symlink_to(rel, target_is_directory=target.is_dir())


def _build_codex_session_home(home_dir: Path, skills_dir: Path) -> Path:
    """Build a HOME overlay so Codex discovers the shared skills natively.

    ``CODEX_HOME`` still points at the user's real ``~/.codex`` at launch, so
    auth and their normal Codex configuration remain intact. The overlay changes
    only the discovery location for cockpit-provided skills and lives wholly in
    ``~/.shellteam``.
    """
    session_home = codex_session_home_dir(home_dir)
    _remove_artifact(session_home)
    session_home.mkdir(parents=True, exist_ok=True)

    for entry in home_dir.iterdir():
        if entry.name in {".agents", ".shellteam"}:
            continue
        _symlink_session_home_entry(session_home / entry.name, entry)
    # The shared knowledge and other ShellTeam-owned state keep their usual
    # ``~/.shellteam`` path even while Codex is using the overlay as HOME.
    if (home_dir / ".shellteam").exists():
        _symlink_session_home_entry(session_home / ".shellteam", home_dir / ".shellteam")

    owner_agents = home_dir / ".agents"
    overlay_agents = session_home / ".agents"
    overlay_agents.mkdir(exist_ok=True)
    if owner_agents.is_dir():
        for entry in owner_agents.iterdir():
            if entry.name != "skills":
                _symlink_session_home_entry(overlay_agents / entry.name, entry)

    overlay_skills = overlay_agents / "skills"
    overlay_skills.mkdir(exist_ok=True)
    owner_skills = owner_agents / "skills"
    if owner_skills.is_dir():
        for skill in owner_skills.iterdir():
            _symlink_session_home_entry(overlay_skills / skill.name, skill)
    if skills_dir.is_dir():
        for skill in skills_dir.iterdir():
            destination = overlay_skills / skill.name
            _remove_artifact(destination)
            shutil.copytree(skill, destination)
    return session_home


def build_agent_layer(
    home_dir: Path, username: str, user_id: str = "", email: str = "",
    mcp_servers: dict | None = None,
    modules: frozenset | set | None = None,
) -> dict:
    """(Re)build ShellTeam's launch-layer according to the enabled MODULES.

    Pure core (no modules): every behavior-injecting artifact is REMOVED —
    cockpit agents spawn bit-identical to a hand-run CLI. Each module re-adds
    exactly its own pieces:

      persona  → one shared prompt, skill set, and docs MCP exposed through
                 Claude, Codex, Antigravity, and Pi adapters
      browser/composio/linear → their MCP server (all agents)

    Pi's layer (``pi/layer.json`` + the static ``pi/shellteam.ts`` extension)
    is ALWAYS built: it carries the proxied Fireworks provider — credential
    plumbing without which the Pi agent cannot run at all. In core mode it
    contains ONLY the provider (``mcpServers`` is ``{}``; prompt and skills are
    cockpit flags gated on the manifest); this is the one documented core-mode
    artifact (see docs/decisions/20260704-purity-gate-modules.md).

    Idempotent and additive to the USER's config: writes only under
    ``~/.shellteam/agent-layer/`` and finishes by writing the ``layer.json``
    manifest the Node spawners gate on. Never touches user dotfiles.
    """
    if modules is None:
        modules = MODULES
    if mcp_servers is None:
        mcp_servers = canonical_mcp_servers(home_dir, user_id, modules=modules)

    layer_dir(home_dir).mkdir(parents=True, exist_ok=True)
    persona_on = "persona" in modules
    employee_on = False
    plugin_on = persona_on or employee_on

    # Render skills ONCE into the portable harness. Each CLI-specific adapter
    # copies this canonical tree rather than independently rendering templates,
    # which makes the content byte-identical across every cockpit agent.
    skills_dir = harness_skills_dir(home_dir)
    if persona_on:
        _render_skills(CONFIG_TEMPLATE_DIR / "skills", skills_dir, username)
    else:
        _remove_artifact(skills_dir.parent)

    # One rendered prompt is likewise the source of truth. Claude appends the
    # file; Codex receives its contents as an additive developer message;
    # Antigravity loads it as a plugin rule; Pi gets the same file through
    # --append-system-prompt. 'persona' (owner cockpit) and 'employee' remain exclusive.
    plugin = claude_plugin_dir(home_dir)
    prompt_file = claude_system_prompt_file(home_dir)
    if persona_on:
        prompt_file.write_text(_owner_persona(username, home_dir, modules))
    else:
        _remove_artifact(prompt_file)

    # Claude retains its native session-only plugin for hooks; its skills are a
    # verbatim copy of the canonical harness tree above.
    if persona_on:
        plugin = _build_claude_plugin(home_dir, skills_dir)
    else:
        _remove_artifact(plugin)

    # MCP servers — passed to Claude via --mcp-config (the plugin can't surface
    # them; see claude_mcp_config_file). Additive on the user's own MCP config.
    mcp_file = claude_mcp_config_file(home_dir)
    if mcp_servers:
        mcp_file.write_text(json.dumps({"mcpServers": mcp_servers}, indent=2))
    else:
        _remove_artifact(mcp_file)

    # Codex layer — `-c` overrides the cockpit splices in at spawn (no ~/.codex
    # write). The current shared prompt is injected by agent-layer.mjs at launch,
    # so workspace knowledge can be composed consistently across all four CLIs.
    codex_file = codex_overrides_file(home_dir)
    codex_overrides = build_codex_overrides(
        home_dir,
        mcp_servers,
        include_doc_fallback=plugin_on,
    )
    if codex_overrides:
        codex_file.parent.mkdir(parents=True, exist_ok=True)
        codex_file.write_text(json.dumps(codex_overrides, indent=2))
    else:
        _remove_artifact(codex_file)
    header_env = codex_header_env(mcp_servers) if codex_overrides else {}
    env_file = codex_env_file(home_dir)
    if header_env:
        env_file.touch(mode=0o600, exist_ok=True)
        env_file.chmod(0o600)
        env_file.write_text(json.dumps(header_env, indent=2))
    else:
        _remove_artifact(env_file)
    if not codex_overrides:
        _remove_artifact(codex_file.parent)

    # Pi layer — an extension the cockpit loads with `pi -e` (no ~/.pi write).
    # Provider always; MCP per module. Its prompt and skills are the same
    # canonical files, passed by the cockpit as --append-system-prompt / --skill.
    pi_dir = _build_pi_layer(home_dir, mcp_servers)

    # Antigravity accepts native plugins, but only from a global user config or
    # a workspace. We build the latter inside ShellTeam's namespace; the launch
    # adapter passes it through --add-dir, keeping the user's ~/.gemini pristine.
    # Dreaming and Linear can add a prompt/MCP only at runtime for the active
    # workspace, so they also need this otherwise-empty transport plugin.
    runtime_antigravity_transport = bool({"dreaming", "linear"} & set(modules))
    antigravity_on = bool(plugin_on or mcp_servers or runtime_antigravity_transport)
    antigravity_workspace = antigravity_workspace_dir(home_dir)
    if antigravity_on:
        antigravity_workspace = _build_antigravity_plugin(
            home_dir, skills_dir, prompt_file, mcp_servers
        )
    else:
        _remove_artifact(antigravity_workspace)

    # Codex natively discovers skills from $HOME/.agents/skills. Its cockpit-only
    # HOME overlay exposes the canonical skills and symlinks every other owner
    # home entry, while CODEX_HOME continues to point at the real user config.
    codex_session_home = codex_session_home_dir(home_dir)
    if plugin_on:
        codex_session_home = _build_codex_session_home(home_dir, skills_dir)
    else:
        _remove_artifact(codex_session_home)

    manifest = {
        "modules": sorted(modules),
        "artifacts": {
            "claude_plugin": plugin_on,
            "claude_mcp": bool(mcp_servers),
            "claude_system_prompt": plugin_on,
            "codex_overrides": bool(codex_overrides),
            "codex_session_home": plugin_on,
            "harness_skills": plugin_on,
            "antigravity_plugin": antigravity_on,
            "pi_layer": True,
        },
    }
    # The cockpit adds a project's own Linear server per chat: it needs the
    # relay's address and token, never a key (SHE-203). An employee box has
    # no relay: its project key is already its own.
    if {"linear", "composio"} & set(modules) and not employee_on:
        from api.services import mcp_relay
        relay = mcp_relay.relay_server("linear")
        manifest["mcp_relay"] = {"base": relay["url"].rsplit("/", 1)[0],
                                 "authorization": relay["headers"]["Authorization"]}
    _remove_runtime_mcp_files(home_dir)
    layer_manifest_file(home_dir).write_text(json.dumps(manifest, indent=2))

    if modules:
        log.info(
            "Built agent-layer at %s (modules=%s; %d MCP servers) — user dotfiles untouched",
            layer_dir(home_dir), sorted(modules), len(mcp_servers),
        )
    else:
        log.info(
            "Agent-layer built in PURE CORE mode at %s — no plugin, no MCP, no "
            "persona; cockpit agents spawn identical to hand-run CLIs (Pi "
            "keeps its provider-only layer). Enable modules via MODULES= in .env.",
            layer_dir(home_dir),
        )
    return {
        "plugin_dir": str(plugin) if plugin_on else None,
        "system_prompt_file": str(prompt_file) if plugin_on else None,
        "codex_overrides_file": str(codex_file) if codex_overrides else None,
        "codex_session_home": str(codex_session_home) if plugin_on else None,
        "antigravity_workspace": str(antigravity_workspace) if antigravity_on else None,
        "pi_layer_dir": str(pi_dir),
        "manifest_file": str(layer_manifest_file(home_dir)),
    }
