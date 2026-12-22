---
name: jianzi-project-onboarding
description: Install and initialize a local Jianzi Workbench project from Codex, then configure its account profile and collection sources. Use when setting up a fresh checkout or preparing a new local workspace.
---

# Jianzi project onboarding

Use this workflow when the user asks Codex to install or initialize the workbench, set up its account profile, or configure collection sources.

## Install the project

1. Ask for or infer a target directory. Never clone over a non-empty directory. The default source is `https://github.com/shiker1996/jianzi-editroom.git`; use the requested branch/ref when provided.
2. Check that Git and the platform shell are available. Clone the repository into the target directory, then run `setup-workbench.cmd` on Windows or `./setup-workbench.sh` on macOS/Linux without `--yes`; these entry points select or bootstrap Node before running setup. Ask whether the user wants RSSHub. If yes, let the first setup pass skip RSSHub, read `RSSHUB_INSTALL_MANIFEST.revision` from `server/platform/integrations/rsshub-installer.mjs`, fetch that exact commit into the configured RSSHub directory (`git init`, add the official remote, fetch the SHA at depth 1, then checkout `FETCH_HEAD`), and rerun setup to install its dependencies. Do not change the generic setup code or replace an existing RSSHub installation.
3. Start the workbench with `start-workbench.cmd` on Windows or `./start-workbench.sh` on macOS/Linux. If the default port is occupied, inspect `config.local.json`, choose an available local port, and keep the service bound to loopback. Do not stop another process to free a port.
4. Run `npm run jianzi -- doctor --json --server http://127.0.0.1:<port>`. Confirm that the service is reachable and report unavailable optional collectors. Check `modelReadiness.hotspotRadar.ready`; if it is false, plan to configure the workbench model in step 6.
5. Run `npm run jianzi -- install --agent codex` in the new project. Continue the initial setup through the project's `jianzi` CLI while Codex has terminal access; the MCP connection becomes available after the new project is trusted and reloaded.
6. After MCP is connected, check the workbench model needed for hotspot radar. Call `jianzi_settings_summary` (or read `jianzi_doctor.modelReadiness.hotspotRadar`) and check `modelReadiness.hotspotRadar.ready`. If it is false, stop and ask the user whether to configure it now: explain that hotspot radar background tagging, event cards, event relationships and value analysis — plus radar topic breakdown and daily brief generation — use the workbench model, while external-agent research, writing, typesetting, covers and social cards use the current session model. If yes, guide the user to open the workbench at `http://127.0.0.1:<port>` → 「首次使用 → 连接模型」 or 「设置与扩展 → 运行与配置」, add a provider and model, enter their API key themselves, test the connection and set the default; never ask them to paste an API key into the chat and never edit `.env` or `config.local.json` secrets. Re-check after they confirm. If the user explicitly declines for now, record that hotspot radar will show no event cards or recommendations and the analysis queue reports 「模型服务尚未就绪」; continue only with external-agent flows that do not require radar.

Keep a fresh or test installation self-contained in its selected directory: use its own `config.local.json`, database, data folders, and optional RSSHub checkout. Do not point it at another project's RSSHub process or copy another project's local configuration unless the user explicitly asks to migrate that setup.

## Configure the account

Interview the user for the public account name, short description, core readers, ongoing content pillars, editorial categories, and any writing boundaries. Reuse their existing `account-context.json` or ask before replacing an existing profile. Do not invent account facts. Prepare a draft and show it for confirmation, then save it with `jianzi_account_profile_update` or `npm run jianzi -- account update --file <json-file> --server http://127.0.0.1:<port>`.

Read the saved profile back and confirm that it is configured. The profile is local project data; do not put API keys or other credentials in it.

## Configure the workbench model

Hotspot radar background tagging, fact cards, event relationships and value analysis — as well as radar topic breakdown and daily brief generation — use the workbench model. This is a required setup prompt for installations that will use hotspot radar, not an optional footnote. Check `jianzi_settings_summary` or `jianzi_doctor` after connecting MCP and inspect `modelReadiness.hotspotRadar.ready`. If it is false, explicitly ask the user whether to configure it now and follow step 6 above. `ready=true` means a default provider is configured and enabled; still ask the user to test the connection in workbench settings. External agents can use their current session model for research, writing, typesetting, covers and social cards without putting session credentials into the workbench.

## Configure collection sources

1. Read `jianzi_collectors_list`, `jianzi_collection_capabilities`, `jianzi_collection_sources_list`, and `jianzi_collector_configuration_catalog` before recommending sources. During bootstrap, the equivalent commands are `npm run jianzi -- collectors list`, `sources capabilities`, `sources list`, and `collectors config-list`.
2. Ask which source families the user wants (for example direct RSS/Atom, RSSHub routes, Reddit, GitHub, X, or a web page). Explain prerequisite services and credentials before enabling a source.
3. For collector-wide settings, read the collector configuration schema first. Present the fields that need user input, save only after confirmation, and never echo secret values. Use `jianzi_collector_configuration_save` and then `jianzi_collector_configuration_test` where applicable; during bootstrap, use `collectors config-get/config-set/config-test`.
4. For source instances, show the proposed label, collector, route/URL, and enabled state. Create only after user confirmation with `jianzi_collection_source_create`; test it with `jianzi_collection_source_test`. During bootstrap, use `sources add --plugin <id> --file <json-file> --server http://127.0.0.1:<port>` and `sources test --id <id>`. Do not start a batch collection unless the user asks.
5. Read the source list and capabilities again. Report which sources are enabled, which tested successfully, and what remains optional or unavailable.

## Boundaries

- Use the workbench's setup wizard and APIs so the project retains its validation, secret storage, and source normalization.
- Do not write to the workbench database directly, expose credentials in logs or chat, or guess configuration fields that are absent from the schema.
- Keep generated project data, model configuration, and API keys in the selected local project/workbench only.
- The Codex MCP server is project-scoped and connects to loopback; remote Codex sessions cannot operate the user's local workbench.
