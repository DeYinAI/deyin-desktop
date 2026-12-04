# Changelog

All notable **public** releases of Deyin are documented here.

> **Note on Versioning History:**
> Prior to the official public open-source release on August 23, 2026, the codebase used internal pre-release milestone tags (`v0.x` and `v2.0.0`–`v2.1.10` private beta builds). For the public launch, versioning was formally reset to **v1.0.0** to establish a clean, standard Semantic Versioning baseline. All public production releases follow the continuous `v1.0.x` release line (`v1.0.0` → `v1.0.39`). Pre-v1 beta notes are archived at the bottom of this document and under [`docs/archive/`](./archive/).

## 1.0.39 — 2026-12-04

### Highlights

- **New Models Show Up Sooner:** The model list was cached for a week. It is now rechecked in the
  background every 15 minutes, and the recheck covers the Openference catalog and each enabled custom
  provider you have a key for. The next time the list is read, such as opening the model picker, shows
  what the recheck found, and a new refresh button next to the picker's search checks now. A failed or
  offline request used to replace the list with a small default set; it now keeps the last good one.
  Catalogs in more shapes are read (a bare list, or `models` or `data` arrays, including Anthropic-style),
  embeddings, speech and reranker models are left out of the chat list, and a custom provider's model no
  longer borrows the context window of an Openference model that happens to share its id.
- **Commands Come Back Cleanly On Windows And WSL2:** The agent runs commands in a shell it keeps open
  and marks where each one starts and ends. Those markers used a PowerShell 7 escape that Windows
  PowerShell 5.1 does not recognise, so on 5.1 a command's end could go undetected until the timeout.
  The markers now work on both. Escape sequences split across output chunks are held back until whole,
  so stray `ESC[` fragments no longer reach the model. Commands run with pagers turned off, in WSL as
  well, so `git log` returns instead of waiting on `less`. PowerShell 7 installed from the Store or
  elsewhere on `PATH` is found, so a PC that has it no longer falls back to PowerShell 5.1, which has no
  `&&`. A WSL project's Python virtual environment is activated inside the distro.
- **Large Output Stops Eating Memory:** A command that prints a lot no longer grows the app's memory with
  it. The first 32K and the last 64K characters stay in memory and the rest goes to a private temporary
  file, whose path is quoted in the output. A background process that keeps a command's output open can
  no longer hang the Bash tool; it returns two seconds after the command itself exits.
- **Opening Folders And Connecting Over SSH:**
  - The project picker lists **On This PC**, each WSL distro, **Connect via SSH…**, **Clone repository…**
    and Cloud as ordinary rows. They used to hide inside a "Use Existing…" menu that opened on hover.
  - The folder browser has a `.*` switch for hidden folders (typing `.` in the filter shows them too),
    and opens the parent folder if the one you last used no longer exists.
  - SSH browsing starts in the remote home directory instead of a hard-coded `/home`, and `~` works in a
    remote path. Switching to another folder on the same host reuses the connection. A connection that
    fails leaves your current workspace open and shows the reason in a banner you can dismiss, and an
    SSH command that stops responding times out after 30 seconds instead of waiting forever. With no SSH
    host set up, the dialog says so and offers to open the SSH settings.
  - A folder that was deleted, is not a folder or cannot be read gives a clear error instead of an empty
    file tree, and a project is selected only after its folder has actually opened.
- **The Right Panel On One Scale:** Files, Git, Browser, Terminal, Plan, Security, Agent, Pipeline and the
  Start page share one text size, line height and side inset, so switching tabs no longer makes the text
  jump. With many tabs open, the tab row collapses to icons instead of drawing tabs on top of each
  other, and it widens again when the panel is made larger.

### Fixed

- A run that reached its step limit could spend its last step starting another tool call. The last step
  now offers no tools, so the model writes its summary.
- The file viewer drew a scrollbar down its right edge on every file and gave 10 pixels of width to it.
  The code block no longer overflows its viewer.
- The Security tab was missing the lines under its toolbar and last-scan row, and its count was as bright
  as the title: both rules named colours that do not exist. Preview's empty message sat in the corner
  instead of the centre.
- Tab badges and counts were drawn at 9.5 to 10px and several labels at half-pixel sizes such as 12.5px.
  The panel now uses 13px for text, 11px for labels and 12px for logs.
- Relative paths with `..` are collapsed on Windows and WSL network paths, and a bare drive letter such as
  `C:` is treated as a Windows path.
- A model whose catalog lists `reasoning` among its supported parameters now counts as a reasoning model.
- On the web app, a local provider with no key showed as not connected, and every browser session left
  its sandbox folder behind in the temp directory. Both are fixed.
- **Test** on the SSH hosts settings page showed nothing when the test threw an error.
- The sidebar filter no longer overflows its column, the sidebar and Settings no longer scroll sideways,
  and the app and Settings follow the window's current height.
- The desktop app logged every renderer console message. It now logs warnings and errors only (all of
  them in development builds).

### Changed

- `playwright-core`, which only an end-to-end script references, is a development dependency of the
  desktop app again.
- Message rows and markdown in a conversation are skipped when their input has not changed. The
  performance report was regenerated: loading a 1000-turn conversation measures 0.2ms (was 2.0ms).

### Honest about limits

- The Windows and WSL2 fixes were checked by unit tests on the generated commands and in the app on
  Linux, not on a Windows PC. The SSH fixes were checked against a stand-in SSH server, not a real host.
- The model list is rechecked every 15 minutes while the app is open, and a new model appears the next
  time the list is read after that, not the instant it is published.
- The panel's code and terminal font size (12px by default) and its default width are unchanged; both
  are settings.
- Still open: the review banner, the goal card, two composer warnings and a chip's remove button in the
  conversation name colours that do not exist, so they draw without their intended frame, background or
  muted colour.

## 1.0.38 — 2026-12-02

### Highlights

- **Fix:** `Inkling-2-Mini-Uncensored` (and its Free tier) from Openference showed as a video model, and a
  message sent to it tried to generate a video instead of chatting. The video check matched "kling" (the
  Kling text-to-video family) inside "Inkling". A family word now has to start a model id, so these chat
  models send to chat completions; Kling, Sora, Veo, Luma, Runway and Mochi ids are still recognised.

## 1.0.36 — 2026-11-29

### Highlights

- **Pictures In Plain Chat:** Hosted chat now has a `+` that opens an image picker, and pasting or dropping a picture
  works too. Attached pictures show as tiles above the text box with a remove button, appear in your sent message, and
  go to the model you picked in the same turn (earlier turns stay text only). If a text-to-image model is selected, the
  thread now says it cannot take a picture instead of dropping it silently, and the composer keeps your message and
  picture so switching to a chat model sends it as typed.
- **Tokens Per Second In The Status Line:** The caption under the composer now shows how fast the model is writing
  (for example `42 tok/s`) next to the token count. It is the output tokens a request produced over the time from
  sending it to the end of its reply, so the time a tool spends running between requests does not drag it down. It
  appears once there is at least a second of generation to measure.
- **Safer Web Sign-In From openference.com:** The web app now trades the single-use code the site sends it for a session
  only when this browser started that sign-in, so a forwarded link can no longer sign you in to someone else's account.
  The retired `?session=` hand-off is gone.

### Fixed

- The session token count could be wildly inflated: after a few long runs it showed tens of billions of tokens. Each
  model step reports the run's running total, and the count was adding those running totals together instead of the
  new tokens. A run's tokens are now counted once.
- A file dropped anywhere outside the composer could replace the whole desktop app with that file (an image, a PDF),
  and because the window draws its own title bar there was no way to close it except ending the process. The main
  window now refuses to navigate away from the app, sending web links to your browser instead, and everywhere outside
  the composer rejects a dropped file with a "not allowed" cursor. The web app no longer opens a dropped file in place
  of the page either.
- The conversation could pan sideways, left and right, when a row held one long unbroken string such as a URL in a
  goal, an error message or a verification command. Those rows now wrap inside the column, and the conversation only
  scrolls up and down; wide code, tables and diffs still scroll inside their own box.
- The web app offered a Plugins page that cannot work in a browser and could only end in "Install failed". It is hidden
  on web builds, like the other desktop-only entries.

### Changed

- The Image and Video settings popovers match the rest of the app: even padding, the app's own fields and buttons,
  sliders in the accent colour with their value beside the label, and **Apply** as the primary button.
- Honest about limits: the token total and tok/s are counted across the whole app session, not per conversation, so
  every conversation's status line shows the same figures. Tok/s includes the wait for the first token. The desktop
  agent path still does not show sent pictures in the message bubble.

## 1.0.35 — 2026-11-20

### Highlights

- **A Primary Bot That Sets Things Up From Chat:** Your first Bot is your primary Bot: the one you talk to first. Say
  what you work on and it suggests Bots with one job each, creates them when you agree, and hands work on when you
  write a Bot's `@handle`. It can also save a skill, set up a routine and run a stand-up by asking each Bot in turn what
  it did and what it needs. Anything you tell a Bot to do from now on is saved as a rule in that Bot's own memory, where
  Details shows it and **Forget** removes it. A weekday-morning check-in is offered once and only set up after you agree
  to the time. A new **Team Builder** starter in Discover Bots interviews you and sets Bots up. A routine's result is
  posted into the Bot's conversation, and the primary Bot's header lists your other Bots as `@` chips.
- **Notes Without A Click, New Bots And Routines With One:** While you are watching a chat, a Bot saves what it should
  remember without an approval card. Making a Bot, scheduling a routine and running one still ask first, and each card
  says what will be made. A run nobody is watching never gets the free pass, and neither does a Bot where you wrote a
  block rule; a tool you blocked or set to ask first still does.
- **A Bot's Chat Says What Is True:** The box used to show a coding session's orange **Full access** and **No workspace**
  while the Bot was really on its own approval mode. It now shows that mode (click it to open the Bot's details), asks
  you to message the Bot by name, and no longer offers a workspace, since a Bot works in its own folder.

### Fixed

- A routine on a local model that takes no key (Ollama, LM Studio) failed with "Not signed in" even though the same
  Bot chatted fine. The run now reaches the local endpoint the way a chat does.
- The chat stopped following new messages once a permission card or a hand-off card appeared, leaving the newest
  reply below the fold. It now stays at the bottom until you scroll up, and scrolling up still holds your place.
- A gateway that refuses the `prompt_cache_options` hint (some ChatGPT-backed gateways answer every request with a 400)
  failed every turn. The hint is now dropped and the request retried once, and the run stops sending it.
- The first Bot's dialog said "New Bot" although it becomes your primary Bot. It now says **New primary Bot**.

### Changed

- The home's "Choose an existing Bot" list is gone: it could never show, because the oldest Bot is always the primary
  one. To change your primary Bot, open another Bot's details and choose **Make primary**.
- Honest about limits: this was tested end to end in the real app against a scripted local model. How well a particular
  real model coordinates a team of Bots is not measured yet.

## 1.0.34 — 2026-11-20

### Highlights

- **Every Model in the Catalog Has Its Logo:** The model list looks up each model's lab in a fixed table, so models
  from a lab that was not in it showed an empty slot — which read as a missing logo rather than an unknown vendor.
  ERNIE, Hunyuan, MiMo, StepFun and Agnes AI are now drawn, along with Baidu and Tencent for provider entries, and
  Openference's own **Auto** router carries the Openference mark. The two marks whose artwork is a dark navy block
  (ERNIE, Hunyuan) use the single-color form, so they stay visible on the dark theme. A test now pins the whole live
  catalog: adding a lab without a mark fails the build instead of rendering blank.
- **A Restyled Installer:** The one-click installer shown on install and auto-update has no title bar, flat brand
  colours, a branded title and subtitle, and a thicker accent bar that tracks real progress. Silent installs are
  unchanged.

### Fixed

- A reasoning model on a long conversation could think past 45 seconds before its first visible token, and the chat
  window aborted the run as "Request timed out — no data from the model for 45s" even though the transport allows up
  to five minutes. Plain chat now waits as long as the transport does, and the message reports the real limit. Stop
  still cancels immediately.

## 1.0.33 — 2026-11-20

Includes everything in 1.0.32 below.

### Highlights

- **Three Products, One App:** A switcher on the logo and title (like ChatGPT's model picker) changes the whole
  interface between **Deyin Code**, **Deyin Bot** and **Deyin Conductor**. Each has its own sidebar and home, and
  choosing a mode that belongs to another product (`/conductor`, Ctrl+Shift+B) moves you there.
- **Deyin Bot — A Durable Assistant With Its Own Memory:** A Bot is a named persona that keeps its own memory apart
  from every other Bot, with its own files, skills (with history and **Put back**), routines (schedule, once, manual)
  and permissions. Auto Review decides what a Bot may do without asking, and anything else shows an **Allow once /
  Always allow / Deny** card. A Bot runs on this computer by default; it can instead live on an SSH server you
  already own, where Deyin installs its own engine (`deyin bot-engine serve`). Nothing needs a Deyin-hosted cloud.
  - **Vault, Secure Form and Take over:** Logins, cards and contacts are filled into pages without the Bot seeing the
    secret, 1Password can be switched on as a second place a login is looked for (through its own `op` command, asked
    every time), and you can take over the browser at any moment.
  - **Teach, Rooms, Avatars:** Show a Bot a task once in the in-app browser and it becomes a skill. A **room** puts two
    to eight Bots in one conversation: the host asks a Bot when you write its @handle, and each Bot answers as itself.
    Avatars are Deyin's own forms and colors, an uploaded picture, or one made from a description with your own image
    model (shown first, applied only when you save).
  - **Share and Connections:** Templates, share links and six starter Bots. A routine can start from a webhook, an
    email post, Slack, Teams or @mentions of the Bot's X account; every public reply waits for you to approve that
    exact text, and a message from outside is treated as untrusted text.
  - **Honest about limits:** Email, Slack, Teams, X, 1Password and a Bot on a remote server are tested against
    stand-ins, not a real workspace, account or host. Installing the engine on a server downloads the Deyin CLI
    installer from `cdn.deyin.ai`, which must be live first. Not built: a mailbox for the Bot, texting and phone
    calls, payments, teams, and mobile.

### Changed

- Conductor's internal ids moved from `bot` to `conductor` so that "Bot" means only Deyin Bot. Saved threads, projects
  and web-client state are upgraded on load (mode `bot` becomes `conductor`, and the tools `bot_workflow_validate`,
  `bot_workflow_run`, `inspect_bot_run` and `merge_bot_diff` become `conductor_workflow_validate`,
  `conductor_workflow_run`, `inspect_conductor_run` and `merge_conductor_diff`).

## 1.0.32 — 2026-11-20

### Highlights

- **Conductor Orchestration and Pipeline Validation:** Full multi-agent pipeline validation
  (`validateConductorWorkflow`) detecting missing or uninstalled agents, cyclical execution dependencies, and
  unreachable stages before any workflow runs. New agent-facing tools (`conductor-workflow-tools.ts`) let the
  assistant and the `build-conductor-workflow` skill inspect, validate, generate and run pipelines directly from chat.
  The new live execution strip (`ConductorRunStrip` + `useConductorRun`) displays active stage progress directly above
  the composer, while template workflows and role preferences can be configured under Settings → Conductor.
- **Streamlined Composer & Unified Run Display:**
  - Single merged execution header: Run activity blocks now fold into a single line (`Completed in Ns · Ran commands, wrote files...`),
    with no nested disclosures.
  - Composer mode selection via typed slash commands (`/plan`, `/ask`, `/conductor`, `/agent`; `/bot` still works as an alias for `/conductor`) with contextual inline hints
    and an exit chip, replacing the cluttered dropdown button.
  - Aligned message action row and conversation stats line.
  - Replaced native OS select elements across settings and Superagent with themed `MenuSelect` dropdowns for visual consistency.
- **Automations That Report, Recover and Heal Themselves:** A run now ends with an explicit outcome (succeeded, nothing
  to do, blocked, failed, or none reported) and a step-by-step timeline on the Records tab; a long run no longer loses
  its beginning from the history. Every automation is bounded by a run-time, quiet and step limit, and a stuck run is
  stopped and recorded as failed. Before a run calls the model it checks what it can without one, so a missing sign-in
  or an unapproved site is a **blocked** run that names the fix; three failures in a row pause the automation, which
  then checks again by itself and resumes when the cause was temporary. After a failed run, **self-healing** can add
  one short learned rule to the automation's own playbook; the rule is validated mechanically, tried on the next run and
  rolled back if that run fails, and every change is listed in the automation's Healing section with an **Undo**.
- **Per-Automation Access to Your Chrome:** An automation is granted specific sites (`browserSites`) before it gets the
  `chrome_*` tools, the grant is shown when you approve the automation, and every call is held to those sites; other
  sites are refused and reported as `approval-required`. An unattended run can no longer improvise by typing or
  clicking through the operating system from `bash`.
- **Set Up Superagent by Answering a Few Questions:** Type `/superagent`, or press **Start in chat** on the Superagent
  page, and the assistant asks one question at a time (the repository, who may ask, the agent's own GitHub account, what
  to watch, and Observe first or Act on requests), applies the answers, checks that the agent account can push, and
  switches Superagent on only after you say yes. A GitHub token is never typed into chat: none of its six `superagent_*`
  tools has a parameter that could carry one, and each refuses an argument it does not declare. The agent account signs
  in through GitHub's device flow (a one-time code you enter at github.com while signed in as the agent account) when
  the build has a GitHub OAuth app, and otherwise by pasting a token into the masked field on the page, as before.
- **A Much Shorter Superagent Settings Page:** The Set up tab now shows the agent account, the repository and what to
  watch, who may ask, and the mode. Polling, branch prefix, trusted bots, what counts as a request, rules, models,
  workers and instructions moved under a collapsed **Advanced** section, which opens by itself when the policy in it is
  not at its defaults, so a policy that lets more through is never hidden.
- **Use Your Real Chrome Without Disturbing It (Windows, Opt-in):** A new **Chrome** page in Settings pairs Deyin with
  the Chrome you already use through a small extension, and the agent then works in its own background tabs (a
  **Deyin** tab group in your window, or a separate unfocused window) while the tab you are looking at stays yours.
  Nineteen `chrome_*` tools cover tabs, snapshots, screenshots, trusted clicks and typing, dialogs, console and
  network logs, and batching. The connection is loopback-only and paired with a six-digit code you confirm in the
  extension; each site is approved before it is used. The in-app browser now runs on the same page driver, so both get
  trusted input and the same accessibility snapshot. The extension is loaded as an unpacked extension for now.
- **Computer Use That Stays Out of Your Way (Windows):** Actions now try the quietest route first — window messages,
  then UI Automation — and only fall back to your real mouse and keyboard, restoring the pointer and the foreground
  window afterwards. Windows are captured while covered or in the background. New `computer_hover`,
  `computer_press_key`, `computer_scroll`, `computer_drag`, `computer_wait` (including wait-for-text) and
  `computer_list_displays`; clicks accept a button, a count and modifiers. Observations are filterable and a ref from
  an out-of-date observation is refused instead of hitting whatever moved there. The host is per-monitor DPI aware.
  Every action has its own time limit, and Stop now cancels the action inside the host.
- **See When Deyin Is Controlling Your Computer, and Take Over at Any Time:** While computer use runs, a pill on your
  screen says what it is doing and has a **Stop** button; while it uses your real mouse and keyboard a glowing border
  surrounds that display. Touching the mouse or keyboard at that moment stops the agent where it is, leaves the pointer
  and focus as you put them, and asks whether to resume. **Ctrl+Alt+Shift+Esc** stops it from anywhere. The indicator
  can be turned off in Settings → Computer Use.

### Changed

- Computer use no longer registers Esc as a global shortcut; stopping is the **Ctrl+Alt+Shift+Esc** chord, which is
  registered only while computer use is running.
- `computer_*` actions are now confirmed by their risk: launching an app, destructive chords (Alt+F4, Ctrl+W, anything
  with the Windows key), right and middle clicks, and text that mentions paying, deleting, sending, signing in or a
  password. Unattended automation runs still refuse every `computer_*` action.
- Computer use is verified on a 100% display only. On a scaled display coordinates are expected to be right (the host
  is per-monitor DPI aware) but have not been checked.

- Unattended automation runs now stop at 15 minutes, after 5 quiet minutes, or after 120 tool rounds unless the
  automation sets its own `limits`; this replaces the app-wide step setting for them.
- `remember` and `forget` are not available in unattended automation runs; they can read memory, and use
  `automation_state` to keep progress between runs.
- `chrome_*` tools are no longer blanket-denied for automations: they are available only to an automation that was
  granted sites, and only on those sites.

## 1.0.31 — 2026-10-31

### Highlights

- **Superagent — A Proactive Coding Agent for One GitHub Repository (Desktop, Off by Default):** A new **Superagent**
  page in the sidebar watches a GitHub repository as a dedicated agent account, decides which requests it may act on,
  and works each accepted request in its own git worktree, ending in a pull request that you review and merge — it never
  merges. It follows the design of an open-source prototype (MIT): the agents' instructions are that project's Markdown prompts, unchanged, with a short "This installation"
  section added after them; the engine, GitHub client, store and desktop integration are Deyin's own. Nothing runs until
  you connect the agent account's token, set the repository, list the GitHub accounts allowed to ask, and switch it on;
  with an empty allow-list it never acts on anything. Setup, the three modes (Mentions only, Observe, Auto), what it can
  and cannot do, and where its files live are in [`docs/SUPERAGENT.md`](./SUPERAGENT.md).
- **Safe by Default, Honest About Limits:** The agent's token is stored encrypted with the operating system's secret
  store, never logged, never shown again and never put in a prompt; it reaches only the worker's shell, and if a command
  prints it, it is replaced with `[REDACTED]` (also when the output was cut in the middle of it) before the model or the
  stored conversation sees it. A worker's shell starts without the credential-looking variables of Deyin's own
  environment. Workers still run as you: file tools are confined to the ticket's worktree, but a shell command is not, so
  the _blocked commands_ list is a best-effort screen, not a sandbox — run Deyin in a VM or as a dedicated user if you do
  not trust the people on the allow-list or the repository's contents. Observe mode records what the agent _would_ have
  taken on without acting, so you can check its judgment before switching to Auto.
- **Activity at a Glance:** The Activity tab lists tickets with the ones that need a person first (a question, a
  blocked worker, an undelivered reply, a failure), and shows messages waiting for assessment, recent decisions with
  their reasons, and the replies posted on GitHub. You can stop, retry or resume a ticket, send a message to assessment
  again, pause everything, or reset. State survives restarts (atomic writes with a backup copy; a damaged or wrongly
  shaped state file falls back to the previous copy instead of losing the queue), and stopping the app waits for a
  reply that is being posted.
- **Agent Tools Can Be Given Per-Run Environment Variables:** `bash` tool calls now accept a per-run environment on the
  tool context (set or remove variables) on top of the app's own shell environment, which Superagent uses to hand a
  worker its GitHub credentials without putting them in the app's global environment.

## 1.0.30 — 2026-09-29

### Highlights

- **Visible Progress While an Update Installs:** Clicking "Restart to update" used to run the installer silently and
  close the app at once, leaving nothing on screen while it worked (about 20 seconds on the machine we measured), so an
  install looked the same as a crash. It now shows a small "Installing update…" card with an animated progress bar
  straight away, and the sidebar update pill and Settings → General show the same state. On Windows it then hands off to
  the installer in visible mode, so the installer's own progress window is on screen while the files are replaced and
  Deyin reopens by itself. The card respects reduced-motion settings and is translated (English, 中文, Deutsch). It
  applies to updates started from a version that includes it, so you will see it from the update after this one.
- **A Stalled Install Can't Fail Silently:** If the installer doesn't start within 30 seconds, the card clears and an
  error explains what to do instead of spinning forever. A failed hand-off or an updater error in the middle of an
  install is now reported, and a stray background update event can no longer overwrite the "installing" state or let a
  second click start another install.

## 1.0.29 — 2026-09-29

### Highlights

- **Agent Runs Keep Going Until the Task Is Done:** Closed the ways a run could end early without the work being
  finished. The agent no longer stops on a statement of intent ("Let me run the tests…") or an empty reply: the loop
  nudges the model to carry on (at most twice in a row, so a model with nothing left to do can still finish), and the
  system prompt now tells it to keep going until the request is fully resolved and to fix a failing build or test
  rather than only report it.
- **Long Replies Resume Instead of Being Cut Off:** When a reply hits the model's output limit, including in the middle
  of a tool call, the agent now resumes automatically (up to 3 times) and tells the model when a tool call was
  truncated, instead of treating the cut-off text as the final answer.
- **Automatic Recovery from Provider Hiccups:** Rate limits and overload responses (429, 5xx), connection resets,
  error frames delivered inside an otherwise healthy stream (Chat Completions, Anthropic and Responses wire formats),
  streams that stall (5-minute idle limit, configurable via `DEYIN_STREAM_IDLE_TIMEOUT_MS`), and streams that close
  without a completion marker are now retried with jittered backoff that honors `Retry-After` — up to 5 attempts per
  step and 40 per run. Output from a failed attempt is discarded so it never doubles up, and the timeline shows
  "retrying in Ns (a/b)". Permanent failures (bad key, malformed request, refused connection) still surface immediately.
- **Stale 40-Step Cap Lifted:** Settings files created before the unlimited default still carried the old 40-step
  cap, so long tasks kept stopping at "step limit reached". A one-time migration (schema v22) lifts it on desktop and
  in the web client (choosing 40 again afterwards is respected), and an explicit `maxSteps: null` (unlimited) is now
  honored consistently by the web host and the CLI (headless, remote, `serve` and TUI). A subagent that reaches its
  own step limit now says so instead of silently reporting success.
- **Web Search That Survives Bot Checks:** DuckDuckGo's HTTP 202 "anomaly" challenge was being parsed as "no results",
  which led models to conclude that nothing existed. The built-in search now treats a challenge as a failure, falls
  back to Bing, leaves a blocked engine alone for a while (5 minutes after a challenge, 1 minute after an error), and
  reports "search unavailable" honestly when every engine fails.
- **Clearer Run Notices:** The loop's keep-going nudges now appear as neutral activity lines instead of red "Delivery
  gate — step not verifiable yet" errors, the web host forwards loop-guard events the same way the desktop does, and
  the CLI prints `[retry]` / `[loop]` lines on stderr (and the matching events with `--json`). `docs/CLI.md` documents
  the long-running-task behavior.

## 1.0.28 — 2026-09-22

### Highlights

- **Bot Mode Multi-Agent Orchestrator & External Tool Delegation:** Introduced a dedicated top-level **Bot Mode**
  transforming Deyin Desktop into an autonomous Engineering Manager and Mission Control. Users can delegate multi-stage
  coding pipelines to installed external AI tools (Claude Code CLI, OpenAI Codex CLI, ZCode / Zed ACP, OpenCode, and Cursor CLI)
  leveraging their existing local subscriptions without hardcoded defaults.
- **Full-Window Split Interface & Live Telemetry HUD:** Designed a dedicated Bot Mode window featuring conversational
  Mission Control on the left (with interactive progress cards, diff review/merge actions, and quick delegation chips)
  and a collapsible live Telemetry HUD (`BotFlowPanel`) on the right showing stage metrics, worktree paths, heartbeat
  frequencies, and real-time streaming terminal logs.
- **Native Rust High-Performance Stream Hot Path:** Implemented zero-copy framing and circular buffer primitives in
  `deyin-native` via N-API, providing sub-millisecond ACP (JSON-RPC 2.0) and NDJSON chunk parsing, plus thread-safe
  ring buffers with FIFO eviction, atomic read locks, and instant buffer cleanup on run completion.
- **Sequential Pipeline Engine & Artifact Bus:** Added `BotWorkflowEngine` supporting multi-stage bot workflows with
  template interpolation (`{{inputs.goal}}`, `{{stage.<id>.output}}`, `{{stage.<id>.diff}}`, `{{artifacts}}`), ephemeral
  Git worktree isolation, automated branch creation, and safe merge back to the base branch.
- **High-Resolution Watchdog Supervisor & Stall Debouncing:** Added automated stall detection with configurable timeouts,
  heartbeat monitoring, live terminal line tracking, and automatic stage recovery upon receiving active stdout events.
- **Dedicated Bot Workflows Designer (`BotWorkflowsView`):** Built a full-window master-detail interface for authoring,
  editing, and scheduling multi-stage workflows with cron/interval timers, model overrides, watchdog action policies,
  and visual flow node summaries.
- **Autonomous Workflow Skill (`build-bot-workflow`):** Shipped a built-in skill enabling AI agents to construct,
  edit, and validate complex multi-agent pipelines directly via configuration code (`.deyin/workflows/*.json`) without
  fragile UI computer use or browser automation.
- **Contextual Navigation & Target Repository Preservation:** Relocated Bot Mode and Workspace switching to the left
  NavRail and sidebar, cleanly scoping workflow views to Bot Mode and preventing target repository changes from flipping
  the view back to Workspace mode.

## 1.0.27 — 2026-09-20

### Highlights

- **Files Tab Tree Navigation & Selection Fix:** Resolved a React effect loop in `FilesTab` where opening a file
  link from chat left a stale open request in props that re-triggered on subsequent component re-renders. Tree clicks
  and file selection are now sequence-deduplicated via `lastHandledSeqRef` and no longer clobbered.
- **Automated WSL2 NVM & Toolchain Bootstrap:** Embedded an automatic NVM Node version detection and PATH prepend
  in PTY bash sessions (`AgentShell`) and background commands (`shellFor`). Eliminates the failure mode where Ubuntu's
  outdated system Node (v12.22.9) executes Windows npm/pnpm shims (`/mnt/c/.../npm/pnpm`) and crashes with
  `SyntaxError: Unexpected token '.'`.
- **Cross-Platform Virtual Environment Compatibility:** Fixed Python virtual environment shell command injection in
  `packages/agent-core` to check for active bash/WSL targets, generating standard POSIX `export` statements rather
  than Windows PowerShell `$env:...` syntax in Linux/WSL environments.
- **Security Scanner Optimization & Noise Reduction:** Filtered out build, bundle, and cache directories (`dist/`,
  `out/`, `build/`, `.next/`, `.turbo/`, `coverage/`, `.cache/`, `.output/`) in `security_scan_repo`, preventing
  scanners from exhausting file budgets on generated bundles. Constrained `sql-concat` regex rules with word
  boundaries and whitespace to prevent false-positive alerts on DOM selector concatenations (`selector: " + selectorFor(el)`).
- **Actionable Browser Diagnostics on Refused Connections:** Added proactive interception for `ERR_CONNECTION_REFUSED`
  errors (`-102`) in `browser_navigate` for localhost and loopback targets, providing clear guidance to ensure the dev
  server is running before attempting browser navigation.
- **Unattended Automation Verification & Event Forwarding:** Reinforced the automation system prompt to mandate
  on-disk verification before claiming file operations succeeded, eliminating phantom file creation reports. Added
  `file-change` and `tool-end` event forwarding for automation subagents.

## 1.0.26 — 2026-09-20

### Highlights

- **Git Tools & Subagent Error Reporting:** Added Windows Git auto-discovery (`C:\Program Files\Git\cmd\git.exe`,
  `LOCALAPPDATA`, etc.), stripped trailing slashes to prevent `CreateProcess` argument escaping bugs, configured
  `safe.directory=*` to allow cross-boundary repository access, added parent-directory `.git` discovery fallback
  in `isRepo()`, and enhanced error diagnostics across all Git tools (`git_status`, `git_log`, `git_diff`, `git_blame`,
  `enter_worktree`, `exit_worktree`) replacing misleading `"No commits."` with clear error messages.
- **Unified Shell Execution & Background Process Termination:** Aligned Windows shell execution so both foreground
  `AgentShell` and background commands consistently target PowerShell (preferring PowerShell 7 `pwsh`) for native
  Windows workspaces, dynamically routing to WSL2 bash only for `\\wsl$` UNC paths. Emitted explicit start markers
  (`\033]6969;b\007`) in bash PTY sessions to eliminate dropped stdout in non-interactive environments. Enforced
  background command timeouts with tree-wide process killing (`taskkill /PID /T /F` on Windows, `SIGKILL` on POSIX)
  and drained stdio buffers on exit.
- **Hardened Computer-Use Window Routing & Automation:** Eliminated unsafe HWND-to-PID and top-window fallbacks
  that previously risked misdirected interactions on background windows (e.g., Notepad). Scoped UI Automation
  element references strictly per window handle to prevent cross-window coordinate clicks, added UIPI thread input
  attachment for reliable keyboard focus on WinUI3/XAML controls, introduced click down/up delays, and enabled
  instant window discovery for already running apps in `launch_app`.
- **Reliable Browser Automation & IPC Synchronization:** Guarded dialog callbacks against duplicate invocations,
  generated unique UUID-based screenshot paths with pre-capture paint synchronization via `requestAnimationFrame`,
  wired renderer IPC to `onTabCommand` with direct navigation fallback, implemented full HTML5 drag-and-drop event
  sequences with `DataTransfer`, and dispatched synthetic `InputEvent` and `change` events on `browser_type`.
- **Parallel Stream Tool-Call Demultiplexing:** Prevented tool name mangling (`bashbashbash`) caused by gateway
  function name repetition across streamed deltas, and allocated distinct call indices for parallel tool calls
  omitting explicit indices.
- **Resilient Image Generation:** Added automatic retry with exponential backoff, jitter, and network error recovery
  for HTTP 529 (overloaded) and 502/503/504 responses in chat-based image generation.
- **Expanded Subagent Toolsets:** Equipped `ci-investigator`, `bugbot`, `security-review`, `explorer`, and `reviewer`
  with read-tier tools (`codebase_search`, `git_blame`, `ls`, `web_fetch`, `websearch`, `todo_write`, `todo_read`).
- **Jupyter Notebook Formatting & Artifact Nesting:** Preserved standard newline-delimited array lines in `.ipynb`
  files during `notebook_edit`, and added safe nested path support for one-page website creation in `create_page`.

## 1.0.25 — 2026-09-20

### Highlights

- **Project Toolchain & Automated Command Discovery:** Added automatic workspace manifest introspection
  across Node.js/TypeScript (`package.json`, `tsconfig.json`), Rust (`Cargo.toml`), Go (`go.mod`), Python
  (`pyproject.toml`, `uv.lock`, `poetry.lock`, `Pipfile`, `requirements.txt`), Java/Kotlin (`pom.xml`,
  `build.gradle`), Ruby (`Gemfile`), PHP (`composer.json`), and C/C++ (`CMakeLists.txt`, `Makefile`).
  Automatically identifies primary language, package manager, and exact commands for test, build, typecheck,
  lint, and dev to provide agents with project-native context.
- **Python Virtual Environment Auto-Activation:** Automatically discovers local `.venv`, `venv`, `env`,
  and `.env` directories in workspaces, prepending virtual environment binaries to `PATH` and setting `VIRTUAL_ENV`
  for all shell executions and agent tool calls.
- **Unified Diff Patching Tool (`apply_patch`):** Added a native unified diff engine supporting multi-file
  patches, fuzzy context matching, and whitespace tolerance, with automatic mutation classification (`write`, `edit`,
  `delete`) recorded to durable checkpoint history.
- **Fast Compiler & Linter Verification Tool (`check_compiler_errors`):** Direct language server diagnostics
  querying with fallback to detected typecheck commands (`tsc --noEmit`, `cargo check`, `go vet`, `mypy`). Filters
  terminal noise to isolate compiler errors, warnings, and source locations.
- **Structured Test Runner Tool (`test_runner`):** Intelligent test execution engine that introspects project
  test commands, supports test filtering/targeting, and isolates failure traces and assertion diffs.
- **Universal Rule & Instruction Interoperability:** Automatically ingests `.cursorrules`, `.windsurfrules`,
  `.cursor/rules/*.mdc`, `.deyin/rules/*.md`, and `.github/copilot-instructions.md`.
- **Multi-Language AST Repo Map Grammars:** Extended `repo_map` symbol extraction to Java, Kotlin, Scala,
  C/C++, C#, Ruby, and PHP, including Python return type annotations and Ruby block depth tracking.
- **CLI TUI `/undo` Command:** Added interactive `/undo` slash command in the CLI TUI to rewind turns,
  revert file mutations via checkpoints, and reconcile active todo lists.
- **Silent One-Click Updates & Event-Driven Discovery:** Configured NSIS one-click installation with background
  silent installs and automatic restart. Implemented event-driven update polling on window focus and system wake.

## 1.0.24 — 2026-09-20

### Highlights

- **CLI Shell Command Escape (`!command`):** Execute terminal commands directly from
  the CLI composer without exiting or breaking conversational flow. Shell output is seamlessly
  integrated into prompt context as markdown blocks while preventing orphan tool turns that disrupt
  LLM provider schemas.
- **External `$EDITOR` Integration (`/editor` and `Ctrl+O`):** Compose or refine complex multiline
  prompts using preferred terminal or GUI editors (`$VISUAL` or `$EDITOR` with fallback to `nano` or
  `notepad`). Handles executable paths with whitespace, cleanly suspends and resumes TTY raw mode, and
  safeguards against corrupted terminal states.
- **AST-Based Structural Symbol Repo Map (`repo_map`):** Introduced a high-efficiency repository
  mapping tool supporting TypeScript, JavaScript, Python, Go, and Rust. Extracts classes, interfaces,
  functions, methods, types, and structs into hierarchical outlines and signature summaries with exact
  line numbers, drastically reducing context window usage during codebase exploration.
- **Reproducible Evaluation & Benchmark Harness (`deyin bench`):** Added a dedicated headless
  benchmark command for evaluating coding agents across reproducible task suites. Features path-traversal
  guards, timeout and step bounds, isolated workspace directories, flexible setup scripts, and rigorous
  multi-criteria verification (file existence, regex matching, shell exit codes) with detailed tabular and JSON reports.
- **Expanded Enterprise MCP Catalog & OAuth 2.0:** Integrated official MCP catalogs for **GitLab**,
  **Datadog**, **Postman**, **Google Workspace**, and **Exa**, offering turnkey tool and resource
  connectivity with secure PKCE OAuth 2.0 and API token authentication.
- **Official Multi-Tone SVG Brand Marks:** Added authentic brand marks sourced from official brand
  assets and LobeIcon for GitLab (tri-tone tanuki), Postman (spacesuit astronaut), Google Workspace
  (4-color "G"), Exa (4-facet geometric hourglass), and Datadog ("Bits" mascot).
- **Hardened Shell & Process Lifecycle Management:** Enhanced `executeShellCommand` with process group
  SIGKILL cascade to eliminate orphaned background processes upon timeout or user cancellation, and resolved
  mutability and lifecycle warnings in native Rust compression modules.

## 1.0.23 — 2026-09-20

### Highlights

- **Unified Modal Overlay Management in Project Selector:** Resolved double-overlay
  collision where the main project/folder search dialog remained visible beneath child
  dialogs (WSL/local folder browser, clone repository, SSH connect, and GitHub browser).
  Sub-dialogs now cleanly take over the viewport with proper modal hierarchy and backdrop isolation.
- **Robust Multi-Platform Breadcrumb & Path Navigation:** Overhauled path parsing and
  traversal in the folder browser dialog to natively handle Windows drive paths (`C:\...`),
  WSL UNC paths (`\\wsl.localhost\...` and `//wsl.localhost/...`), network shares, and POSIX
  filesystems. Breadcrumb navigation now correctly resolves without leading slash corruption.
- **Enhanced Directory Selection & Keyboard Navigation:** Differentiated single-click
  selection from double-click folder drilling, complete with a dedicated chevron button for
  intuitive navigation. Added keyboard selection (Enter to select or drill, Esc with proper
  propagation to close only the active sub-modal) and prevented duplicate action dispatches.
- **Debounced Remote Repository Search & Request Race Guards:** Added request ID sequencing
  and stale-response guards across asynchronous directory listings and GitHub/SSH repository
  queries to eliminate out-of-order race conditions and UI flickering. Debounced repository
  search inputs to minimize remote API calls.
- **Refined WSL Path Display & Shortening:** Streamlined recent workspace labels for WSL
  environments, replacing cluttered raw UNC paths with distro-aware relative paths (e.g.,
  `~/...` with `WSL · Ubuntu-22.04` environment badge).
- **Accessible & Consistent Modal UI:** Standardized modal hierarchy, titles, summary subtitles,
  buttons, and scrolling list boxes to conform with native design standards and eliminate
  invalid nested interactive elements.

## 1.0.22 — 2026-09-20

### Highlights

- **Continuous Autonomous Execution:** Removed legacy turn-based step limits by
  default (`agentMaxSteps: null`), aligning with modern ADE architectures for
  uninterrupted multi-step problem solving. Added proactive warnings before finite
  step caps so agents wrap up cleanly while retaining robust loop guards against
  stalemates and repetition.
- **Active Goal Completion Gate:** Goal-driven sessions now enforce objective verification.
  If an active goal is set on the thread, the agent runtime verifies whether `report_goal_met`
  was called and nudges up to a bounded budget to prevent premature exits without verified progress.
- **Mid-Flight Steering:** Users can inject follow-up messages into an actively running
  agent session without aborting or restarting. The agent runtime drains queued steering
  messages dynamically between steps.
- **Compiler & LSP Diagnostic Feedback Loop:** Added automated diagnostic loopback that
  queries workspace compiler and LSP diagnostics on modified files after every step,
  feeding errors and warnings back to the model for instant self-correction.
- **On-Demand Diagnostics Tool:** Added the `diagnostics` tool to allow models to query
  language server errors, syntax issues, and type diagnostics across files or the entire workspace.
- **Subagent Resumption Flexibility:** The `task` tool now supports `task_id` and
  `session_id` as aliases for `resume`, facilitating smoother workflow chaining across subagents.
- **Dynamic In-App Release Notes:** Added an interactive "What's New" release notes modal
  with version badges, feature highlights, and direct synchronization from repository release notes.
- **Brand & Icon Refresh:** Modernized application mark, wordmark, and desktop/web icon
  suites with refreshed geometric branding.

## 1.0.21 — 2026-09-19

### Highlights

- **Promo Trial Plan Support:** Added support for the $1/mo Promo trial tier with
  curated model access (Qwen3.8 27B, Llama 3.2 3B) at 0.1 request credit cost;
  suppressed annual billing discounts on Promo to enforce trial limits
- **Purchase Agreement & Terms Confirmation:** Added mandatory Terms of Service
  and non-refundable policy confirmation dialog for all paid plan selections and
  billing cycle switches before checkout is initiated
- **Downgrade & Scheduled Cancellation:** Switching to Promo or Free from an
  active paid subscription schedules end-of-period cancellation with expiration
  badges and clear downgrade notifications
- **Billing Cycle Desync Prevention:** Fixed cycle inheritance so checkout
  and 3DS confirmation requests strictly match user-agreed billing terms
- **Durable Checkpoints Revert:** Durable checkpoint revert and edit-and-resend
  capabilities in chat sessions across Desktop and Web

## 1.0.20 — 2026-09-04

### Highlights

- **Fix:** Video generation sends required Agnes API fields (`mode`, `seconds`,
  `aspect_ratio`, `720P` size) — fixes HTTP 400 “mode is required” on
  `Agnes-Video-2.5-Flash`
- **Video settings** bar above the composer (like image quality): mode
  (text / reference / keyframe), duration 4–12s, aspect ratio, seed — aligned
  with [Agnes Video 2.5 Flash](https://www.agnes-ai.com/en/docs/agnes-video-25-flash)
  docs; visible on web chat and desktop when a video model is selected
- Reference and keyframe modes map composer attachments to `images[]`,
  `first_frame`, and `last_frame`; polling includes `model_name` for Agnes retrieval

## 1.0.19 — 2026-09-04

### Highlights

- **Fix:** `Agnes-Video-2.5-Flash` (and other video models) no longer get sent to
  chat completions when the model cache predates video classification — stale
  catalogs now backfill `kind: "video"` from the id heuristic, and send uses
  `modelIsVideo()` so video models always route to `POST /v1/videos`

## 1.0.18 — 2026-09-03

### Highlights

- **Files panel fix:** opening workspace files (e.g. from chat links or the file
  tree) no longer fails with “Path escapes workspace root” when paths use WSL
  UNC vs POSIX forms or remote workspace display labels

## 1.0.17 — 2026-09-03

### Highlights

- **Video generation** for text-to-video models (Agnes Video, etc.): picking a
  video model in the composer routes prompts to `POST /v1/videos` instead of chat
  completions, polls until the async job finishes, and embeds the result inline
  with a player and download button (`::deyin-inline-video{file="…"}`)
- **Agnes video settings** bar when a video model is selected: aspect ratio
  (16:9, 9:16, 1:1, 4:3, 3:4), duration (frame presets), frame rate, inference
  steps, seed, mode (text-to-video / image-to-video / keyframes), and negative
  prompt — saved per model in Settings
- **Auto generate videos** toggle in Settings → General (like auto image
  generation): “make me a video of…” on a text model routes to your video model
- Image-to-video: attach reference images in the composer when a video model is
  selected

## 1.0.16 — 2026-09-03

### Highlights

- Unified `User-Agent` header on every outbound HTTP request (LLM providers,
  Openference, GitHub, web search): `Deyin/{version} ({surface}; {platform}; {runtime})`
  — one identity per process, initialized at app startup for desktop, CLI, and web host

## 1.0.15 — 2026-09-03

### Highlights

- Agents can no longer finish a turn with the todo list left stale: when a
 final answer arrives while items are pending or in progress, the loop
 injects one bounded "[todo reconcile]" nudge asking the model to mark
 finished items completed (or cancel obsolete ones) and keep working;
 budgeted at 2 nudges per run, opt-out via `todoReconcile: false`
- The todo list now survives context compaction exactly: the fold briefing
 carries a deterministic, tracker-derived "Todo list (authoritative)"
 section (id + status per item) instead of the summariser guessing state
 from prose, so resumed sessions reconcile against reality

## 1.0.14 — 2026-09-03

### Highlights

- Hotfix: threads with an attached screenshot could die permanently — every
  later message replayed the image to text-only models (GLM answers with
  error 1210) and failed identically; the request now self-heals by retrying
  without image parts, so the conversation keeps working
- Background commands that finish quickly (echo, file probes) are no longer
  reported as "Unknown background task" with their output lost — settled
  results stay pollable for a grace window
- Browser tool: `file://` and localhost/dev-server URLs are no longer forced
  to `https://` (which could never work); screenshots now come back as
  inline-image directives rendered in chat instead of a binary file the agent
  cannot read
- Settings: the last unstyled dropdowns (Computer Use page, image-model menu)
  now match the upgraded select styling

## 1.0.13 — 2026-09-03

### Highlights

- Settings → Models: the Openference card now live-updates to connected after
  sign-in (was stuck on "Not connected" until you left the page) and, once
  connected, shows the plan name, weekly reset date and a quota grid — 5-hour
  window, this week, requests today, credits
- "Renew / change plan" opens the in-app plan picker; "Manage billing" opens
  the portal's billing overview
- Plans support a forward-compatible `isSoldOut` flag: sold out plans render a
  localized badge and a disabled CTA (public catalog API omits the flag today;
  absent means available)
- Tooling: the bash tool description no longer tells agents to avoid `&&` on
  WSL-backed Windows sessions, and commands that finish before the persistent
  shell starts capturing output are labeled for retry instead of reading as
  "printed nothing"

## 1.0.12 — 2026-09-02

### Highlights

- Hotfix: blank screen on New Chat (and on startup thread-list hydration) — a timeline memoisation hook sat after ChatView's empty-state early return, so the first empty↔populated transition crashed the renderer with React error #300; hooks now run before the branch and the renderer is lint-guarded by `react-hooks/rules-of-hooks` so a conditional hook cannot ship again

## 1.0.11 — 2026-09-02

### Highlights

- Context engine: structured compaction briefings with a live context meter; the verbatim tail now scales with the model's window so small context windows keep folding viable
- Compaction reliability: failed fold summaries are receipt-gated — a summarizer that cannot shrink the transcript is paid for once per run instead of once per step; surfaced as `fold-failed` in the UI and run summaries
- Snipped tool results are no longer lost: the full raw text is retained (bounded) and pageable back with `read_session_context (tool_call_id=…)` instead of re-running the tool
- Loop guard (error storms, blocked streaks, repeated writes, no-progress nudges), tool-result deduplication with head/tail snipping, and per-run summaries (denied/failed/duplicate calls, guard trips, cache hit rate) with `runs:summary` aggregation
- Composer dock with draft persistence and per-thread queue bars
- New compaction benchmark (cost + fidelity arms) guarding policy actions, prune idempotency, tail scaling, and fold fidelity; results tracked in PERFORMANCE_REPORT.md

## 1.0.10 — 2026-09-01

### Highlights

- **Workspace trust gate:** Inline security trust prompt card in the renderer for untrusted workspaces (replacing native message boxes) with a configurable timeout
- **Unlimited agent steps:** Support `agentMaxSteps: null` for unbounded agent execution loops; exposed in Settings → General
- **Split diff view:** Side-by-side split diff mode in the workspace Diff tab alongside unified diff, sharing an LCS engine
- **Network resilience:** Automatic single-retry with exponential backoff on transient 408/429/5xx chat stream failures
- **OAuth session recovery:** Automatic session cleanup on `invalid_grant` / `invalid_client` to prevent permanently poisoned auth states

## 1.0.9 — 2026-08-31

### Highlights

- **CI & plugin parity:** Register `create_page` tool in plan tools plugin for catalog parity verification
- **Release update feed:** Ensure `make_latest` flag is set when publishing update feeds to `deyin-releases`

## 1.0.8 — 2026-08-31

### Highlights

- **Computer-use sidecar:** Fix pipe disposal race condition during fast disconnect/reconnect cycles
- **Security plugin:** Fix WSL path normalization and UNC path handling in security MCP server
- **Chat HTML preview:** Added inline HTML preview panel for chat-only web and desktop artifacts, with expandable long code blocks

## 1.0.7 — 2026-08-28

### Highlights

- **Web artifacts:** Added one-page website artifact generation backed by user-scoped Cloudflare R2 bucket storage
- **macOS packaging:** Fixed macOS packaging dependencies by bundling computer-use-host and desktop dependencies

## 1.0.6 — 2026-08-28

### Highlights

- **Native core fallback:** Made native-core Rust compilation optional during packaging on platforms without pre-installed toolchains

## 1.0.5 — 2026-08-28

### Highlights

- **macOS DMG packaging:** Fixed macOS release artifact generation for ARM64 and x64 DMG installers

## 1.0.4 — 2026-08-28

### Highlights

- **macOS CI pipeline:** Dedicated macOS GitHub-hosted runners for cross-compiling Darwin CLI and desktop binaries
- **Image generation controls:** Added image model tuning controls (aspect ratio, seed, inference steps, negative prompt) with inline rendering
- **Settings navigation:** Polished settings navigation hierarchy and profile dropdown dismissal behavior

## 1.0.3 — 2026-08-26

### Highlights

- Core chat & tools stabilization: register `complete_step` and `wait` in the plugin catalog; wire background job collection via `JobsManager`
- Per-thread composer isolation: concurrent agent runs no longer wedge the composer or share approval/queue state
- Local Vision (Ollama moondream): optional on-device image description when cloud vision is unavailable
- Agent startup hardening: duplicate-run and unexpected failures always emit `done` so the UI recovers
- Catalog parity test guards against silent tool drops after plugin-seam migrations

## 1.0.2 — 2026-08-25

### Highlights

- Computer-use sidecar fix: spawn with correct working directory so the Windows host can load and open the named pipe
- Computer-use diagnostics: sidecar stderr logged to `%APPDATA%\Deyin\computer-use\host.log`; Settings host status shows log path
- Update notice moved to a compact sidebar pill (Cursor-style) instead of a full-width top banner
- Pre-ship security audit skill bundled in the security plugin

## 1.0.1 — 2026-08-24

### Highlights

- Remote SSH workspaces with project picker (clone, browse, recent workspaces)
- Model reasoning options and chat UI improvements
- Computer-use host reliability fixes

## 1.0.0 — 2026-08-23

First public open-source release under the PolyForm Noncommercial License 1.0.0.

### Highlights

- Agentic IDE: desktop (Electron), web, and CLI with Openference OAuth
- Plugin system (GitHub install + bundled browser, computer-use, security, visualize)
- MCP catalog with OAuth support
- CI/CD: verify, CodeQL, Dependabot, Openference AI PR review
- Release builds: Linux + Windows installers from dell-runner; CLI binaries for all platforms
- In-app updates via public [DeYinAI/deyin-releases](https://github.com/DeYinAI/deyin-releases)

### Distribution

- Desktop: GitHub Releases + auto-update feed
- CLI: GitHub Release binaries + `scripts/install.sh`
- Content plugins: GitHub + [DeYinAI/registry](https://github.com/DeYinAI/registry)
- Kernel packages: monorepo source only (not on npm)

See [PLUGINS_AND_MCP.md](./PLUGINS_AND_MCP.md) and [RELEASE.md](./RELEASE.md) for details.

---

## Archived Pre-v1 Private Beta (v2.0.0 – v2.1.10)

*The following milestones document the pre-public private beta architecture prior to the official v1.0.0 open-source reboot. Release assets for these early builds were superseded by v1.0.0.*

### 2.0.0 — 2026-08-02 (Private Beta)

- **Prefix cache (Phase 1):** Prefix stability tracking with system/tools/log_rewrite attribution, tiered compaction (50% soft warning, 60% snip, 80% prune), model reasoning roundtrip and continuation.
- **Coordinator (Phase 2):** Planner/executor isolated sessions with deterministic routing policy (balanced, conservative, aggressive).
- **Fleet & scheduler (Phase 3):** Fleet tool with write-path preflight and parallel execution; background jobs with JSONL persistence and `wait` tool.
- **Delivery mode (Phase 5):** Evidence ledger, readiness gates, and `complete_step` sign-offs.
- **Observability:** Structured logging to `deyin.log` and privacy-respecting metrics in `agent-metrics.json`.

