# Progress

Milestones from [SPEC.md](SPEC.md). Each one is verified on emulator-5554 against `test/server` before the next starts.

## M1: connect, pin before auth, list sessions (2026-10-13)

See [SPIKE.md](SPIKE.md) and the README. Screenshots `01`–`08`.

## M2: live updates and pane output with scrollback (2026-10-13)

- `src/live/LiveSession.ts` opens one subscription connection (`events.subscribe`) for all tree lifecycle events
  plus `pane.agent_status_changed` per pane. Events only invalidate the cache: a debounced, serialised
  `session.snapshot` read on a separate request connection refreshes the tree, as Herdr's docs prescribe.
  When the pane set changes, it re-subscribes; the new subscription is open before the old one closes.
  On `events_lost` or a channel close it reconnects with exponential backoff (1 s up to 15 s). If the SSH session
  itself is gone, the session shows *offline* with a Reconnect button that redoes the pinned connect.
- `src/live/PaneReader.ts`: Herdr has no output-stream event, so the pane view polls
  `pane.read {source: recent, format: ansi}` every second while it is on screen. Polls never overlap, and unchanged
  text doesn't re-render. Scrollback starts at 300 lines and grows ×4 per "Load more" up to 10 000.
- `src/live/ansi.ts`: SGR colours (16/256/truecolor, bold/dim/italic/underline/inverse). Other escapes
  are stripped.
- `expo lint` is configured (eslint-config-expo) and clean.

Emulator evidence (screenshots `m2-*`):
1. With the sessions screen open, `herdr workspace create --label api` and `herdr tab create --label logs` run on
   the server. The tree updates without any user action (`m2-01`).
2. `seq 1 1500` in w1:p1, with colours (`m2-02`). A `live-tick-1..3` loop appears while the pane is open.
3. Scrolled to the top: "Load more scrollback (showing last 300 lines)", line 1207 (`m2-03`). After Load more:
   "last 1200 lines", line 507 (`m2-04`).
4. `docker restart herdr-test` shows *offline · connection lost* with Reconnect (`m2-05`). Reconnect brings it back to *● live*.

Tests: `liveSession.test.ts` (subscribe shape, burst coalescing, resubscribe on pane change, agent events,
events_lost backoff, offline), `paneReader.test.ts`, `ansi.test.ts`, `agents.test.ts`.

Open: polling costs one `pane.read` per second per open pane, and only while the pane view is visible.
Long lines wrap; there's no horizontal terminal emulation.

## M3: input and tab/pane/workspace actions (2026-10-13)

- Pane view input bar (`src/screens/InputBar.tsx`). There are three modes: **Line ⏎** (`pane.send_input` with the text plus
  `enter` in one request), **Text only** (`pane.send_text`) and **Agent prompt** (`agent.prompt`, the default when the
  pane has an agent). A special-key row sends Herdr key combos: Esc, ^C, ⏎, Tab, arrows, ⌫, ⇧Tab, ^D, ^Z, ^L, ^R.
- Long-pressing a workspace, tab or pane opens an action sheet: focus, new tab, new workspace, split right/down,
  close. The session card has a "+ Workspace" button. New tab/workspace asks for an optional name. Every close
  first shows a confirmation that says what will be terminated (`confirmText`). Herdr errors are translated
  (`describeActionError`).
- The pane view and prompt dialog avoid the keyboard (edge-to-edge Android doesn't resize the window).

Emulator evidence (screenshots `m3-*`):
1. `echo m3-input-ok` was sent from the input bar and echoed in w1:p1. `sleep 100`, then ^C, interrupts it and returns to the prompt (`m3-02`).
2. Tab action sheet (`m3-03`) → New tab "m3tab" (`m3-04`) appears in the tree. Split right on w1:p3 creates w1:p4.
3. Close pane w1:p4 shows the confirm dialog "Close pane w1:p4? Its process will be terminated." (`m3-05`). Cancel
   keeps it; confirming removes it. Closing tab m3tab asks "Close tab m3tab and all 1 pane(s)…" and removes it.
4. Focus workspace "api" moves the focus (`herdr workspace list` confirms `api` focused). "+ Workspace" →
   "m3ws" creates workspace 3 (`m3-06`).
5. Fake agent: an agent prompt while it is blocked shows "The agent is waiting for an answer (blocked)…" (`m3-07`).
   Answering "y" in Line mode gives "approved … done." (`m3-08`).

Open:
- `agent.prompt` only accepts *named* agents that Herdr itself detects (claude, codex, …). The test fixture's
  self-reported `fake` agent gets "agent w1:p1 is not an active named agent" (`m3-09`).
- **Resolved 2026-10-13 (test infra):** `herdr-test-agent` (port 2225) runs real opencode on a free model.
  Agent prompts from the app ran end to end: status idle → working → idle, and the files were created
  on the server (`hello.txt`/`phone.txt`, `m3-10`; first prompt on a fresh server, `fresh.txt`, `m3-11`).
  Caveat: Herdr lists opencode as idle before its TUI is drawn, and a prompt sent then is accepted
  (`ok`) but lost. `herdr agent prompt` does the same, so it's not an app bug. While that pane was blank, the
  pane view also showed "connection closed: eof" until reopened. Worth a look on the app side.
- Fixture bug, reported to the test-infra owner: fake-agent restarts `--seq` at 1 on every run, and Herdr ignores
  reports whose seq isn't above the last one for the same source. So only the first run in a pane changes status.

## M4: agent status and notifications (2026-10-13)

- Agent status comes from `pane.agent_status_changed` subscriptions (applied right away) and from
  `session.snapshot` agents (authoritative). It shows next to panes, tabs and workspaces in the tree.
- Alert rules (`src/live/agents.ts`): **blocked** when an agent enters `blocked`; **completed** when a `working`
  agent becomes `idle`/`done` or disappears from the agent list (Herdr drops idle agents). The first snapshot
  after starting a session is a silent baseline, so agents that were already blocked at connect don't re-alert,
  but transitions missed during a reconnect do. Repeats per pane+kind are deduped for 15 s (`AlertDeduper`).
- Notifications use expo-notifications on a dedicated `agents` channel (high importance). There's no alert while
  the user is looking at that pane. Tapping a notification opens the pane, and also connects first if the app was on
  the server list.
- Background: while connected, a foreground service (`MonitorService`, type `dataSync`, ongoing "Watching agents
  on <server>" notification) keeps the process, the JS runtime and the SSH sockets alive. SSH keepalives (15 s × 3)
  detect dead links, and LiveSession reconnects.

Emulator evidence (screenshots `m4-*`, cropped to this app's notifications):
1. With the app backgrounded (HOME), fake-agent in w2:p2 posts "fake needs your input · Blocked in test box · api · w2:p2" on
   channel `agents`, next to the ongoing monitor notification (`m4-02`).
2. Tapping it opens w2:p2 at the `[y/n]` prompt (`m4-03`). Answering y and going HOME posts "fake finished ·
   Completed in …" (`m4-04`).
3. In the tree, w2:p2 shows `fake ● working`, then `● blocked` (`m4-05`, `m4-06`).
4. Answering while viewing w2:p2 posts no new "finished" notification.
5. Screen off + `dumpsys battery unplug` + `dumpsys deviceidle force-idle` (deep IDLE): the blocked alert
   still arrives within the 12 s window, and the service stays `isForeground=true`.

### Background limits (Android)
- Alerts need the process alive. If the user swipes the app away from recents, force-stops it, or the OS kills it
  under memory pressure, the service stops (`START_NOT_STICKY`) and no alerts arrive until the app is opened again.
  There is no push path without a server-side component (paired-device mode, M6, is future work).
- Some OEM battery managers kill foreground services regardless; users may need to exempt the app.
- Android 13+ asks for notification permission once. If it's denied, status is still shown in-app but nothing is posted.
- Android 14+ requires a foreground-service type. `dataSync` is time-limited on Android 15+ (about 6 h per 24 h). When
  the system times it out, the service stops itself and background alerts pause until the app is foregrounded.
- Doze: verified on Android 11 that a foreground-service process keeps its connection in forced deep idle. Newer
  versions and OEM builds weren't tested.
- Network changes (Wi-Fi ↔ cellular) drop the SSH session. Keepalives notice within about 45 s and the UI shows
  *offline* with Reconnect. Automatic SSH re-dial in the background is not implemented.

Known gap: a successful `agent.prompt` isn't exercised end to end. It needs a Herdr-detected agent CLI, and the test
server has none (no API keys). It's covered by unit tests (`inputRequest`) and the error-path evidence in M3.

## M5: key auth, install flow, biometrics, edit server, polish (2026-10-13)

- **Device key** (`Keys.kt`, `src/store/deviceKey.ts`, Settings screen): an Ed25519 key pair generated on the phone
  with JSch + Bouncy Castle. The private key (OpenSSH v1) lives only in Keystore-backed storage. The public key is
  shown with Copy / Share / Regenerate (regenerate asks for confirmation). Server auth can be **Device key** (the
  default for new servers, with the saved password as optional fallback) or **Password**. With both, JSch tries
  publickey first. A wrong password is tried exactly once, not retried until sshd's MaxAuthTries.
- **Edit server** (long-press → Edit): every field, the auth method, the password (empty keeps it, or
  "Remove saved password") and an optional herdr path.
- **Herdr discovery** (closes the M1 PATH-guess issue), in order: the configured herdr path (strictly validated so
  it can't inject shell) → `command -v herdr` → the login shell (`$SHELL -lc "command -v herdr"`) → the official
  installer's default `~/.local/bin/herdr`.
- **Install / start**: when herdr is missing, the sessions screen offers **Install Herdr**. It downloads the official
  `https://herdr.dev/install.sh` to a temp file and runs it with `sh` (installs into ~/.local/bin for the user), then
  starts a detached `herdr server` and waits for its socket. Failure reasons: no curl, can't reach herdr.dev, the
  installer's own `✗` messages (unsupported OS/arch, checksum, …), and server didn't start. When herdr is installed but
  not running: **Start Herdr**. Every generated script is checked with `sh -n` in tests.
- **Forwarding refused**: OpenSSH reports `AllowStreamLocalForwarding no` with the same generic failure as a missing
  socket. The app checks `test -S <socket>` over exec. If the socket exists, it shows "sshd doesn't allow Unix-socket
  forwarding (AllowStreamLocalForwarding)…" and stops retrying.
- **Biometric unlock** (Settings toggle): passwords and the device private key move into one SecureStore item that
  requires user authentication (`requireAuthentication`, own Keystore alias). One fingerprint prompt unlocks it, and it
  re-locks when the app goes to the background. Turning it off moves them back. Cancel and invalidation (changed
  biometrics) get clear messages.
- **Polish**: a monochrome notification icon (expo-notifications plugin), also used by the foreground-service
  notification. Agent panes default to Line mode while the agent is blocked. Server rows show the auth method.

Emulator evidence (screenshots `m5-*`):
1. Settings → Create device key → `ssh-ed25519 AAAA… herdr-client`, "Public key copied" (`m5-01`). The key was
   added to herdr-test's authorized_keys, and the server was edited to Device key (`m5-02`, `m5-03`). Connecting gives sshd
   `Accepted publickey … ED25519 SHA256:…`, which equals `ssh-keygen -lf` of the device key (`m5-04`).
2. Key removed from authorized_keys → `Accepted password` (fallback). Wrong password + no key → "Authentication
   failed. Check the user and password, or that the device public key is in ~/.ssh/authorized_keys…" (`m5-05`). sshd
   logs exactly one `Failed password`. (Before the fix, JSch retried until "Too many authentication failures".)
3. herdr-test-nofwd (2223): fingerprint Q2N8…6lw → *offline* with the AllowStreamLocalForwarding message (`m5-06`).
   sshd logs `refused streamlocal port forward`.
4. herdr-test-noherdr (2224), fresh container: "Herdr is not installed" → Install → herdr 0.9.3 installed and server
   started → *● live* (`m5-07`–`m5-09`). With `herdr.dev` pointed at 127.0.0.1 in the container: "The server could not
   download the installer from https://herdr.dev/install.sh. Check its internet access, proxy or firewall." (`m5-10`).
   After restoring the network, "Try again" → *● live*. With the server stopped: "Herdr is not running" → Start →
   *● live*.
5. Biometrics (temporary emulator PIN + fingerprint, removed afterwards): enable → system prompt "Protect saved
   credentials" (`m5-12`). Connecting asks "Unlock saved server credentials". Cancel → "Unlock
   cancelled…" (`m5-14`). A fingerprint touch → *● live*. Disabled again → connects without a prompt.
6. Notification with the new icon (`m5-15`).

Tests: jest (protocol, live session, actions, alerts, discovery and scripts, stores, secrets vault, device key) and
JVM (`PinnedHostKeyRepositoryTest`, `KeysTest`, and `StreamLocalIntegrationTest` with pin mismatch, stream-local
ping and device-key login against test/server).

Open / future:
- **M6 (paired-device mode)** is not implemented. It's optional per SPEC. It's the only way to get alerts when the app
  process is dead (see the M4 limits).
- Successful `agent.prompt` isn't exercised end to end (no Herdr-detected agent CLI on the test server).
- Biometric-protected credentials were tested on the Android 11 emulator only. Keystore invalidation after a
  biometric change is handled by message but wasn't reproduced.
- iOS is not started (the native module is Android-only).

## Security review fixes (2026-10-13)

An independent review found 0 critical, 0 high, 2 medium and 10 low issues. It verified pin-before-auth clean end to end. Fixes:

| ID | Fix | Tests |
|---|---|---|
| M1 | `LineBuffer` is linear (it only splits when a chunk has a newline). Lines over 2M chars close the connection with a `protocol` error. Pane text is capped at 1M chars (newest kept) before ANSI parsing. Snapshot records are capped at 1000 per kind, with typed field copies. | client, paneReader, snapshot |
| M2 | The installer download uses `curl --proto =https --tlsv1.2`. The Install card says it "downloads and runs https://herdr.dev/install.sh as <user> on <host>". | sessions |
| L1 | Server-supplied socket paths go into a shell probe only if they match `^/[A-Za-z0-9_./+-]+$`. All generated scripts are single-line (csh/tcsh) and pass `sh -n`. | sessions |
| L2 | `Exec.run` has a deadline (120 s by default, 300 s for install). It drains stdout/stderr concurrently and always closes the channel and cancels readers. `openSocket` closes the channel on failure. | JVM `execTimesOutAndClosesTheChannel` |
| L3 | Keyboard-interactive answers one hidden prompt containing "password", once, and never 2FA/OTP prompts. | JVM `PasswordUserInfoTest` |
| L4 | Secret get/set/delete wait until settings have loaded. | secrets |
| L5 | Turning biometrics off needs a fresh `authenticateAsync` and re-reads the vault (no cached unlock). | secrets |
| L6 | `android.allowBackup=false`. The input bar has a hidden-input toggle for password prompts. Optional FLAG_SECURE setting. | — (emulator) |
| L7 | Agent alerts use a new channel `agent-alerts` with lock-screen visibility PRIVATE (the old channel is deleted). Names and labels in alerts are sanitised and truncated. | text |
| L8 | The ANSI parser drops C1 controls and bidi overrides/isolates. Snapshot labels, titles and agent names are sanitised (`cleanLabel`) and ids are type-checked. | ansi, text, snapshot |
| L9 | The host-key hint follows the algorithm (ed25519/ecdsa/rsa). "Forget host key" remembers the old fingerprint, and the next confirmation shows "Previously pinned … Same key as before / The key has changed". | pinning |
| L10 | `npx expo install --fix` aligned `@types/jest`. `npm audit` still reports advisories (braces, node-forge, sprintf-js, uuid). All of them come through Expo's CLI/config-plugin tooling (`@expo/cli`, `xcode`) or jest, none of which is in the app bundle. They're left for an Expo SDK update. | — |

Also found while verifying: removing a server profile purged the host-key pin of another profile on the same host:port. Pins are now kept while any profile uses the endpoint (`endpointInUse`).

Residual risk (M2): `install.sh` itself has no published checksum, so it's trusted through HTTPS/TLS to herdr.dev only. The installer then verifies the binary's SHA-256 against Herdr's release manifest. Install runs only after the user taps it on a card that names the URL, user and host.

Emulator evidence (screenshots `sec-*`):
- **M1**: a malicious socket on herdr-test (reverse stream-local forward to a local server that sends 15 MB without a newline), reached through a profile with herdr path `/home/herdr/fake-herdr`. The session shows "reconnecting… response line longer than 2097152 characters" within 4 s (`sec-01`). The server sees a broken pipe after about 2 MB. Retries back off (5 attempts in about 24 s), the UI keeps navigating, and logcat shows no ANR.
- **L3**: password logins still work: the fallback and password profiles connect (`Accepted password` in sshd). The 2FA/OTP refusal is covered by JVM tests (the test sshd has no keyboard-interactive challenge).
- **L6**: the installed package has no `ALLOW_BACKUP` in `pkgFlags`. The hidden-input toggle shows `••••••••` (`sec-02`). With "Hide app content from screenshots" on, the window flags include `SECURE` and `screencap` yields no image. Turned off, screenshots work again (`sec-03`).
- **L9**: after Forget host key, reconnecting shows "Confirming the host key again…", "Previously pinned … SHA256:9LrZ…/o · Same key as before" and `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` (`sec-04`).

## Fixes from agent testing with opencode (2026-10-13)

Reported by black-box testing against `herdr-test-agent` (real opencode).

**Pane view rendered block and box characters as loose tiles, with drifting columns.**
- Cause: each line was one `Text` in Android's `monospace` font. That font lacks U+2580–259F block elements and most box drawing, so those characters came from fallback fonts with other advance widths. `lineHeight` was taller than the glyphs, and span backgrounds filled only the glyph box.
- Fix: `src/live/grid.ts` lays each line out on a cell grid. Backgrounds are full-cell rectangles. Block elements (all of U+2580–259F, including shades and quadrants) are filled rectangles. Light and heavy box drawing (U+2500–2503, 250C–254B, 2574–257F) are line segments from the cell centre, and ╭╮╯╰ are rounded corners. ASCII/Latin text stays in runs. Character widths follow the shared [`cellWidth` rule](../src/live/grid.ts), also used by the Core VT buffer, so a fallback glyph can't shift what follows. The cell width is measured from the font on the device. Panes wider than the phone scroll sideways instead of wrapping. No font is bundled: alignment no longer depends on font coverage. Double and dashed lines are still drawn by the font, so they can show small gaps.
- Tests: grid (layout, wide chars, combining marks, backgrounds, blocks, tabs, inverse). The box-drawing table was checked against the Unicode character names for all 80 code points.
- Evidence: `fix-pane-grid-before.png` / `fix-pane-grid-after.png` (opencode start screen in w2:p1), `fix-pane-grid-coverage.png` (rounded/heavy/double/dashed boxes, shades, quadrants, eighths, 24-bit progress bar, CJK, emoji, cell backgrounds, inverse). Vertical scrolling and "↓ Latest" still work (`seq 1 200`). The horizontal-scroll path has not been exercised on the emulator because no test pane is wider than the phone.

**"connection closed: eof" banner on a blank pane.**
- Cause: Herdr's socket server reads one request per connection, answers it, and closes the connection; only subscriptions and waits stay open (`handle_connection_with_stop` in herdr `src/api/server.rs`; reproduced with a raw socket client in the container). `LiveSession` reused its request connection until it noticed the close. A `pane.read` written just before the server's EOF was never answered and failed with "connection closed: eof". `PaneReader` cleared the error only when the text changed, which never happens on a blank pane, so the banner stayed. The `events.subscribe … stream_closed` log lines are the client replacing its subscription; they aren't the cause.
- Fix: every request opens its own connection, and the next successful read after a failure is always re-emitted, which clears the banner. The fake server in tests now behaves like Herdr: it answers the first line, ignores the rest and sends EOF.
- Tests: liveSession (back-to-back requests on fresh connections, which failed with the eof before the fix), paneReader (recovery on an unchanged blank pane).
- Evidence: a blank pane (`clear; sleep`) stayed open for 18 s with no banner, and five back/reopen cycles showed none (`fix-pane-blank.png`). A freshly started opencode opened within about 1 s showed no banner and filled in when its TUI drew.

**Agent prompt before the agent is ready** (Herdr reports opencode idle before its TUI draws, so the prompt is lost). In Agent-prompt mode, the input bar now warns when the pane has nothing on screen yet. It doesn't block sending (`fix-agent-not-ready.png`, from a blank pane Herdr detects as opencode). It doesn't show on a pane that has drawn.

## Minimum Herdr version and older-server robustness (2026-10-13)

Reported by black-box testing against a Mac running Herdr 0.7.5: the session reconnected forever.

**Endless reconnect loop against Herdr 0.7.5.**
- Cause: the subscription names `workspace.reordered`, which Herdr added in 0.8.0 (CHANGELOG 0.8.0, #1694). 0.7.5 rejects the whole `events.subscribe` with `invalid_request` ("unknown variant `workspace.reordered`, expected one of …"). Before 0.8 Herdr sends errors for unparseable requests with an empty `id` (`handle_connection` in `src/api/server.rs` at v0.7.5; 0.8+ echoes the id when it can). The client couldn't match the error to `req_1`, reported a stream error, closed the connection and reconnected, which hit the same rejection.
- Fix: since Herdr reads one request per connection, an error with an empty id now goes to the single request in flight (`HerdrClient`). `invalid_request` is no longer retried: the session shows "not supported" with the server's message. If a subscription is rejected for an unknown event type, `LiveSession` drops the types the server doesn't list as accepted, subscribes again and never asks for them again. This way newer optional event types don't break slightly older servers.

**Minimum version check.** `LiveSession` sends `ping` on every connect, before subscribing. If the version is older than `MIN_HERDR_VERSION` (`src/protocol/version.ts`, the only place it is defined), the session stops with "Herdr X on this server is too old; this app needs 0.8.0 or newer. Update it with `herdr update` (or your package manager), then restart the Herdr server." It offers **Check again** and **Continue anyway**; Continue skips the check and relies on the subscription fallback.
- Choosing 0.8.0: every method and event the app uses (`ping`, `session.snapshot`, `events.subscribe`, `agent.prompt`, `pane.read`/`send_input`/`send_text`/`send_keys`/`focus`/`split`/`close`, `tab.*`, `workspace.*`, and the 19 tree events plus `pane.agent_status_changed`) exists by name in Herdr's source at v0.8.0. At v0.7.5 only `workspace.reordered` is missing, and v0.7.0 lacks several more (`session.snapshot`, `agent.prompt`, `pane.focus`, …). The request parameters the app sends match the v0.8.0 structs.
- Compared on semver, not `protocol`: Herdr's socket API docs ("Protocol stability") say the numbered protocol covers only the internal binary protocol (direct attach, live handoff), and JSON clients should handle unsupported methods as normal errors.
- Tests: version (parse, numeric compare, check, serde message parsing); client (an empty-id error goes to the one request in flight, and is a stream error when more than one is pending); liveSession against a fake 0.7.5 (`legacyHerdr` in `src/testing/fakes.ts`). These check: stops before subscribing, opens no connections over 60 s; Continue anyway goes live without `workspace.reordered`, which no later resubscription asks for again; the fallback works on a 0.8.0 that rejects a type; any other uncorrelated `invalid_request` is final, with no retries.
- Evidence (emulator, `herdr-test-old` on 2226 running real Herdr 0.7.5):
  - `herdr-too-old.png`: the session shows "not supported" with the alert. It stayed that way over 30 s and after Check again; it never showed reconnecting.
  - `herdr-too-old-continue.png`: after Continue anyway the session is live on 0.7.5. A tab created with the CLI showed up through events.
  - `herdr-current-ok.png`: `herdr-test-agent` (2225, 0.9.3) is live as before; `herdr-test` (2222) was live too.

## UX overhaul: agent-supervision console (2026-10-13)

Requested as a feature batch. Everything was checked on the emulator against `herdr-test-agent` (:2225, real opencode).

1. **Connect progress** (72cea49): six steps with "Step n of 6", a progress bar, user@host and elapsed seconds.
   - The steps: SSH handshake (host key probe), host key check (pin), authenticating, checking Herdr (`herdr --version`), listing sessions, loading the first snapshot.
   - A failure names its step, e.g. "Step 6 of 6 · Loading snapshot failed: …AllowStreamLocalForwarding…" on the nofwd server.
   - Cancel stops the attempt at its next step.
   - Screenshots: `connect-progress.png` (a frame from a screen recording; the whole connect takes under a second), `connect-step-failed.png`.
2. **Workspace-first navigation** (86fea10): after picking a session (skipped when there is only one), one workspace is shown at a time.
   - The header is a workspace switcher plus a status line (state · user@host · herdr version).
   - Tabs are chips with a status dot and a + chip.
   - The selected tab's pane is shown inline, with pane chips when a tab has several.
   - The switcher sheet lists every workspace with its rolled-up status and its agent and tab counts. Tap switches; long-press closes after confirmation; it can create a workspace.
   - Selection is local: `herdr workspace list` / `pane list` showed desktop focus unchanged after switching workspaces and panes on the phone. Focus happens only through the explicit Focus actions.
   - Screenshots: `workspace-main.png`, `workspace-switcher.png`, `workspace-panes.png`.
3. **Agents sheet** (46e81f8): a header button with the agent count (amber while one needs you) opens every agent, grouped needs you → working → done → idle.
   - Unseen done agents come first and are marked new. "Unseen" means the status changed after the pane was last opened. LiveSession records when it saw each status change; last-viewed times are stored per server profile, session and pane (capped at 200).
   - Tap opens the pane; long-press closes it after confirmation.
   - Herdr reports the desktop-focused pane as idle (not done) when it finishes, so "done" shows for agents in unfocused panes.
   - Screenshots: `agents-button.png`, `agents-working.png`, `agents-unseen-done.png`.
4. **Composer** (20a0718): multi-line input with Send, and Expand opens a full-screen editor on the same draft.
   - Collapsing, dismissing the keyboard, switching panes or workspaces, and even leaving and reconnecting keep the draft. Drafts are in memory per server, session and pane; hidden input is never kept.
   - Modes are unchanged; the special keys moved behind a keys button.
   - The editor modal needed safe-area insets: edge-to-edge put its top bar under the status bar, where taps were lost.
   - Screenshots: `composer-draft.png`, `composer-keys.png`, `composer-editor.png`.
5. **Slash-command palette** (995783f): a draggable / button over the output.
   - Tap types `/`, reads the agent's menu from the screen (`pane.read` visible text) and lists it.
   - Load more moves the selection to the last command seen, then steps down and re-reads until the menu wraps. If a step jumps past the end, it walks back one row at a time so the last commands aren't skipped. On :2225 it loads all 28 opencode commands; a check stepping one row at a time from the CLI also finds 28.
   - Choosing a command types the rest of it, then presses Enter as a separate request: opencode treats text plus Enter in one `pane.send_input` write as a paste and drops the `/`. `/help` opened opencode's help dialog.
   - Closing sends Esc, plus Backspace if a lone `/` is left.
   - Long-press opens special keys; a pane without an agent shows a disabled explanation.
   - The parser is agent-agnostic: box borders, selection markers, dash/colon separators, name-only lists; paths and status lines don't match. Tests use menus captured on :2225 plus synthetic shapes.
   - Screenshots: `slash-button.png`, `slash-palette.png`, `slash-palette-all.png`, `slash-keys.png`, `slash-disabled.png`.
6. **Quick answers** (e315c15): while the agent is blocked, its options are parsed from the last screen and shown as buttons above the composer.
   - Recognised shapes: numbered or lettered lists (↑/↓ from the marked option, or the key typed), button rows (←/→, with the highlighted button found by its background shade) and `[y/n]` prompts.
   - Each answer is confirmed with the question's context. Without recognised options, Enter / Esc / ↑ / ↓ are offered.
   - Tested on opencode's real permission prompt. For the test, `~/demo/opencode.json` on :2225 sets `bash: ask` (see below). "Reject" (→→⏎) rejected the command; "Allow once" ran `wc`.
   - Screenshots: `quick-answers.png`, `quick-answers-confirm.png`.
7. **Resume and reconnect** (ad3b73d): on returning to the foreground the app checks the SSH session with a cheap exec.
   - If it is gone, the app reconnects in place with the pinned key and every live view retries. The screen, selection, drafts, last output and per-pane scroll position stay.
   - A session dropped while the app is open reconnects the same way, and Reconnect now reconnects in place.
   - Since 1.1.3 reconnecting retries with backoff (1 s doubling to 30 s) until the server answers, also in the background (a headless JS task keeps timers running while monitoring; biometric-locked credentials wait for the foreground). A silent link is noticed within ~20 s. Checked on emulator against :2225 by pausing the container 60–90 s in the foreground and background, and by killing the user's sshd twice 6 s apart.
   - The output list uses fixed row heights so a saved scroll position restores exactly (same top row after switching tabs).
   - Tested by killing the user's sshd on :2225 with the app in the background and in the foreground.
   - Screenshots: `resume-reconnecting.png` (the brief "not connected" while the dead session is detected), `resume-reconnected.png`, `resume-scroll-kept.png`.
8. **Audit log** (a247d85): records closing a pane, tab or workspace, quick answers and continuing on an old Herdr, with time, server profile, target and action. Prompt text and secrets are never recorded.
   - Entries are stored in pages of 10 under 2 KB each, capped at 200.
   - Settings → Activity log shows them and can clear them after confirmation.
   - Screenshot: `audit-log.png`.
9. **Ongoing notification, landscape and tablets** (d5d7465): while connected, the foreground-service notification reads e.g. "opencode box: 1 working · 1 needs you" and updates with statuses, checked with `dumpsys notification`.
   - Tapping it from the home screen opened the app on the agents sheet. This uses a VIEW intent to the launcher activity, which React Native reads as a Linking URL; **it needs the native rebuild**.
   - The app now rotates (`orientation: default`). From 840 dp wide the agent list is a side panel, and on short screens the composer is shorter.
   - Screenshots: `notification-opens-agents.png`, `landscape-agents-panel.png`.

Known limits:
- Quick-answer and slash parsers are heuristics, tested on opencode and synthetic shapes only.
- Drafts aren't persisted across app restarts (they may hold secrets typed for a prompt).
- The rotate and side-panel layout was checked on a phone in landscape only, not on a tablet.

## Batch 2: key bar, status pill, prompt queue, pin/mute/snooze (2026-10-13)

Emulator checks were against `herdr-test-agent` (:2225).

**A. Key bar** (b9cbb51).
- One-shot **Ctrl** and **Alt**: they apply to the next special key (`ctrl+left`) or the next character typed in the input, which goes to the pane as a key combination (`alt+period`, `ctrl+u`) instead of into the input; then they reset. Herdr's key-combo names were checked in its source at v0.8.0 and current (punctuation is named: `period`, `slash`…).
- **Paste** sends the clipboard with CRLF normalised, control characters other than newline and tab removed (escape sequences included), capped at 64 KB, and says what changed.
- **Esc Esc** and **⇧Tab** lead the special keys. The bar stays one horizontally scrolling row.
- Emulator: in a shell pane, Alt+`.` inserted bash's last argument, Ctrl+`u` cleared the line, Ctrl+`l` cleared the screen, and Paste typed the 93-character device public key. On opencode, ⇧Tab switched Build ↔ Plan.
- Screenshots: `keybar-ctrl-armed.png`, `keybar-paste.png`, `keybar-shift-tab.png`.

**B. Status pill** (b887183): floats top-centre over the output, clear of the bottom-right / button.
- It shows working with elapsed time (from the status event the phone saw), needs you, reconnecting, or offline/unsupported. Connection states retry on tap.
- Emulator: "Working · 2s" → "Working · 6s"; "Needs you" on the blocked w2:p1; "Reconnecting… tap to retry" while the sshd session was killed.
- Screenshots: `pill-working.png`, `pill-needs-you.png`, `pill-reconnecting.png`.

**C. Prompt queue** (266dec2).
- In agent-prompt mode, a prompt sent while the agent is working or blocked (or while earlier prompts still wait) joins a per-pane queue under the composer. Each item can be edited, moved up/down, deleted or sent now.
- When the agent goes idle or done, the first item is sent. The next waits until the agent has worked and finished again, or 20 s pass without it starting.
- The queue pauses while disconnected and while the agent is blocked, so it never answers a question.
- Queues are stored per server profile, session and pane in chunks under 2 KB, run for panes that aren't on screen, and are dropped when their pane closes.
- Emulator, while opencode worked:
  - two prompts were queued, then reordered (beta before alpha);
  - the app was force-stopped before either was sent;
  - after a relaunch, beta went out first without the pane being opened, and alpha followed once the agent finished.
  - A prompt queued on the blocked w2:p1 showed "Paused: the agent is waiting for an answer".
  - Note: the free model on :2225 sometimes hangs "working"; Esc Esc interrupts it.
- Screenshots: `queue-two.png`, `queue-reordered.png`, `queue-paused-blocked.png`.

**D. Pin, mute, snooze** (91baf08): long-pressing an agent (or a pane chip) adds Pin / Mute / Snooze… to the pane actions.
- Pinned agents head the agents list in a Pinned group.
- Muted panes post no notifications: w2:p1 went blocked again while muted and no alert was posted.
- Snoozed panes leave the list and stay silent until 1 hour, tomorrow 9:00 or a chosen HH:MM. They come back by themselves: a custom snooze about a minute ahead reappeared in the open sheet at that minute. They can also be un-snoozed earlier from the Snoozed rows.
- Marks are stored per server profile, session and pane and forgotten when the pane closes; pin and mute survived a force-stop.
- Fixed while testing: the first tap on a sheet was lost after a long-press in the agents sheet. Closing a modal mid-gesture left React Native's touch responder on the removed view. Long-press now acts when the finger lifts, and a sheet that replaces another opens after it has closed.
- Screenshots: `flags-actions.png`, `flags-pinned.png`, `flags-snooze-presets.png`, `flags-snoozed.png`, `flags-snooze-ended.png`.

The test environment on :2225 is restored:
- the temporary `~/demo/opencode.json` (bash: ask) is removed;
- opencode in w2:p1 was restarted without it;
- the files the test prompts wrote are deleted;
- each workspace has one tab again.

## Scrollback while a full-screen agent works or asks (1.1.4, 2026-10-23)

Claude Code with `"tui": "fullscreen"` (and OpenCode) draws on the alternate screen, which has no scrollback. Herdr reads such an agent's history only by scrolling it while it is **idle** (`alt_screen_read_spec` and `agent_read_not_idle_error` in Herdr's `src/server/headless.rs`). While the agent was working or showing a choice prompt, a 1000-line `pane.read` returned just the 40-row screen, so the app had nothing to scroll back to, and "Load agent history" answered "No older agent history".

- `src/live/scrollback.ts`: between polls the transcript shifts up above a pinned prompt box or dialog. The app finds that shift and keeps the rows that left the top, up to 3000 per pane. They are kept per session and pane across tab switches and shown above the live screen. Content is stable while it grows, so a reader keeps their place.
  - A shift needs a row unique in both screens, enough matching rows, and no second plausible shift. Rows that stayed in place (the prompt box, a dialog) don't vote, and matching ignores the pinned rows learned from earlier scrolls, so a big scroll with a small overlap, or a one-row scroll above a tall dialog, still counts. The rows a shift says left must really have changed (a prompt moving from the input box into the transcript is not a scroll), and a repeated transcript row at the top is not taken for a pinned header.
  - When the screen changes too much between two reads to tell what scrolled (more than a screenful of output), the last screen's transcript is kept and marked "⋯ the screen changed between reads; some output may be missing". If that screen comes back (an overlay such as a transcript view or picker closed), the rows are taken back.
  - Rows that move back down onto the screen (a dialog closes; someone scrolls the agent on the desktop) are not drawn twice, and they come back before anything new is kept. A jump back to rows already kept adds nothing.
- The header says "Earlier output loads when the agent is idle" while it works or waits, instead of offering a read that can only return the screen. Once idle it offers "Load agent history" as before.
- Validated against real Claude Code 2.1.308 (fullscreen, Haiku) in a separate local Herdr session, polled once a second while it worked and then asked for permission. The kept rows were compared with the history Herdr read once the agent was idle (362 lines): every kept row was there, contiguous and in order, with the gap marked where a 30-line list printed in under a second. These screens are the test fixtures (`src/__tests__/fixtures/claude-fullscreen/`, local paths scrubbed).
- Emulator, against `herdr-test-agent` (:2225) in a separate Herdr session with a 40×119 pane: the recorded Claude Code screens replayed on the alternate screen, once a second, by a script that reports itself to Herdr as `claude` (working, then blocked on the permission prompt).
  - 1.1.3: while blocked, the list starts at the screen ("11. Blackberry"), and Load agent history says "No older agent history" (`scrollback-before-blocked.png`, `scrollback-before-no-history.png`).
  - 1.1.4: while blocked, it scrolls back through the four shell steps to "row 125", with the gap marker above the screen (`scrollback-after-blocked.png`, `scrollback-after-top.png`). After "1. Yes" was sent from the app, the agent went idle and the header offered "Earlier output not loaded · Load agent history" (`scrollback-after-idle.png`).
- Known limits: only what scrolls by while the pane is on screen is kept (polling stops elsewhere and in the background), and output faster than a screen a second is marked as a gap, not recovered. The full history still needs the agent to be idle. If someone on the desktop scrolls the agent back further than the app has kept, the rows that come back can be kept twice.
- An independent review found duplicated or reordered rows in four cases: an overlay that closes, a dialog that closes, a repeated top row, and a one-row scroll above a tall dialog. Each is fixed and covered by a test, and the emulator run was repeated on the final build.
- The test environment is restored: the extra Herdr session and replay script were removed from the container, and the local Herdr session was deleted.

## Scrolling a long full-screen agent session (1.1.5, 2026-10-23)

In 1.1.4, after a while you couldn't scroll an agent's output up or down. Reproduced on the emulator with a synthetic full-screen agent on `herdr-test-agent` (:2225), printing 20 numbered rows a second above a pinned prompt box, so the kept rows passed the 3000 cap in about 2.5 minutes:

- **Rows dropped under a reader.** At the cap the oldest 500 rows were dropped even while you were scrolled back reading them. The list kept your place until your rows were among those dropped, then sat at the top with the content changing under it at each drop: scrolling back went nowhere and scrolling forward was pulled back up. While you read back (not following the end), rows are now dropped only past 6000, 500 at a time; the rest go once you're back at the end.
- **↓ Latest didn't stick.** Any scroll event short of the end turned following off, including the list's own animated scroll to the end, which falls short while the output grows (a full-screen agent's list never grew before 1.1.4). Now only your drag or fling stops following, and reaching the end starts it again. A fling cut short by a scroll never reports its end, so ↓ Latest, a new drag and reaching the end clear it.
- **A drag pulled back to the end.** Following the end no longer scrolls while a finger is on the list.
- **Every visible row redrawn on each poll.** `useCellMetrics` made a new metrics object each render, so the memoized `TermRow` never skipped. It's now one object per size. Measured with temporary logging: commits went from about 28 ms to about 17 ms with 2500–3000 kept rows; polls stayed at about 1.12 s either way, so this was not what stopped scrolling.
- Emulator, 1.1.5: scrolled back to row 733 at 30 s, still on row 733 at 230 s (about 4600 rows printed) and scrolling both ways; ↓ Latest followed the end and kept following. The one gap marker seen came when the emulator was starting a screen recording, which delayed a poll past a screenful at 20 rows a second.

## iOS (2026-11-03)

The app now builds and runs on iOS. The SSH module has a Swift implementation over vendored libssh2 1.11.1 +
OpenSSL 3.6 with the same JS API and error codes as the Kotlin one. The library choice and design are in
SPIKE.md §6. The JS side is unchanged apart from platform wording, plus one iOS fix: the server form clears its
password field before leaving, so iOS no longer offers to save server passwords to the user's Passwords app.

- **Native core test** (`modules/herdr-ssh/ios/tests/run.sh`): the same Swift sources plus libssh2, built for macOS,
  against `herdr-test` (:2222) and `herdr-test-old` (:2226), all passing. It covers probe (stable, matches the
  server's `ssh-keygen -lf`), wrong pin → `ERR_HOSTKEY_MISMATCH`, wrong password → `ERR_AUTH`, no credentials →
  `ERR_ARGS`, closed port → `ERR_CONNECT`; exec (stdout/stderr/exit code, UTF-8, 300 kB output, > 1 MiB →
  `ERR_EXEC`, timeout → `ERR_TIMEOUT` with the session still usable); a Herdr ping and `events.subscribe` over
  direct-streamlocal; 4 parallel execs while a socket channel is open; server close → `onChannelClose(eof)`;
  `closeChannel`; write after close → `ERR_NO_CHANNEL`; missing socket → `ERR_SOCKET_UNAVAILABLE`; a generated
  Ed25519 key (authorized → key-only login, unauthorized → `ERR_AUTH`); jump host probe and connect; a wrong
  inner pin; jump to a closed port → `ERR_JUMP_UNREACHABLE`; three hops with a subscription at the far end; an inner
  disconnect closes its channels and leaves the hop up; closing the first hop ends everything behind it; and
  `AllowStreamLocalForwarding no` (:2223).
- **iPhone 17 Pro simulator (iOS 26.5)**, debug build, driven headlessly with AXe:
  - Probe and pin: "Verify host key" shows `ssh-ed25519 SHA256:9LrZ…AY/o`, the server's real fingerprint
    (`screenshots/ios/ios-01-hostkey-confirm.png`).
  - Password login → live Herdr 0.9.3 session (`ios-02-connected.png`). Typed input: `echo hello-from-ios-$((6*7))
    && uname -s` printed `hello-from-ios-42` / `Linux` (`ios-03-typed-input.png`).
  - Device key: generated on the simulator, key-only server → live. sshd logged `Accepted publickey … ED25519
    SHA256:HXFs…6NA`, the fingerprint of the key the app generated (`ios-04-key-auth-connected.png`).
  - Host key mismatch: the pinned endpoint was switched (via a local TCP forwarder) to a server with a different
    key. Connection blocked, showing pinned vs presented fingerprints (`ios-05-hostkey-mismatch.png`). That
    server's sshd logged only `Disconnected … [preauth]`: no credentials were sent.
  - Multi-hop: phone → mh-internal (:2240, password) → mh-pi (10.77.0.20, device key only) → mh-target
    (192.168.88.111, password). Each hop was probed through the previous one and its fingerprint matched the
    container's key (`ios-06-multihop-hostkey.png`). mh-pi logged `Accepted publickey` for the simulator's key
    from mh-internal's address, and mh-target logged a password login from mh-pi's LAN address. Typed `echo
    multihop-ios-ok; hostname` came back as `multihop-ios-ok` / `a0156aead59f`, mh-target's hostname
    (`ios-07-multihop-live.png`).
  - Biometrics: with a simulated Face ID enrolled, turning on "Require biometrics" showed the Face ID sheet and
    the simulated match enabled it. "Hide app content in the app switcher" covered the app while the sheet made it
    inactive (`ios-08-faceid-prompt.png`).
- **Not verified on the simulator:** a Face ID prompt when the biometry-protected Keychain item is *read*.
  Connecting after enabling the vault went through without a prompt, even after a simulated non-match. The
  expo-secure-store item is written with `SecAccessControl(.biometryCurrentSet)`, and as far as I know the
  simulator doesn't enforce Keychain access control, but that isn't confirmed. Check this on a device before an
  iOS release.
- **Independent review:** a code review of the native module found these, all fixed and re-verified:
  - libssh2 sessions leaked on every disconnect. The native test now counts live sessions; it reports 2 left
    with the fix reverted and 0 with it.
  - A session could wedge when a channel was freed, or a rekey arrived, while a packet was half-sent. Fixed with
    a shim and a one-line libssh2 patch (`vendor/libssh2/PATCHES.md`).
  - A killed command reported exit 0 (now -1).
  - Smaller fixes: a wake-pipe fd race, blocked GCD threads, error-code parity with Android, and spin guards.
  - After the fixes the simulator flows were repeated on the rebuilt app (multi-hop live session, typed input).
- **Known iOS limits:** no background monitoring beyond the ~30 s grace period iOS grants (no foreground
  service; agent alerts need the app open). Apps can't block screenshots (only the app-switcher snapshot is
  covered). Dead peers behind a jump host are detected by the app's `alive()` check, not by SSH keepalive.

## Selectable Herdr Core backend (2026-11-09, Android first)

Branch `fm/herdr-core-backend`. Existing profiles and new profiles stay **Herdr TUI**; Core is a per-profile
explicit choice. Nothing silently falls back: a Core profile that cannot connect shows a Core-specific error, and a
saved Core profile on iOS is gated before any native call.

**Implemented**

- `src/store/servers.ts`: additive optional `backend?: 'legacy' | 'core'` and independent `hcPath?: string`.
  Missing/unknown stored backend loads as legacy; unknown input is a validation error. Switching backends keeps
  both `herdrPath` and `hcPath` and never clones or moves the saved password. `ServerFormScreen` shows the selector
  and the `hc` field; `ServersScreen` labels each row.
- `modules/herdr-ssh` (Android): `ExecStream.kt` is a long-lived no-PTY `ChannelExec` with bounded stdout
  (16 MiB pending; a consumer that falls further behind closes the stream with `output queue overflow`, there is no
  SSH-window backpressure), capped stderr (64 KiB), a start gate so early stdout is not lost, an EOF sentinel that
  lets queued bytes drain before `onChannelClosed`, and a close that wakes and ends the worker tasks. New events are separate from the legacy
  text events: `onChannelBytes` (base64 envelope only) and `onChannelClosed`.
- `src/core/`: independent protocol and state (`bytes`, `frames`, `types`, `commands`, `transport`, `client`,
  `events`, `layout`, `labels`, `terminalBuffer`, `platform`, `CorePane`, `CoreSession`). `CoreClient` validates the
  hello (generation/framed/required methods), switches modes safely when the reply and first frame share a chunk,
  handles request timeouts, bounded early frames and exact consumed-byte CREDIT (viewer input has no core-granted
  credit and is written immediately; `NativeCoreTransport` serializes writes so frames keep call order). `CoreSession`
  subscribes before reading documents, resnapshots on `missed`, refreshes the read-only `herdr-app` layout on local doc
  events/reconnect, raises `herdr.seen` once per turn, writes pin/unpin labels, and guards stale callbacks with a
  generation token. `CorePane` starts in observe mode, reattaches as active on first input, and detaches with CLOSE
  (never kills the terminal).
- `src/core/terminalBuffer.ts`: bounded (10,000-line history) incremental VT screen for raw attach bytes, reusing
  `Line`/`Style`/`cellWidth`/`layoutLine`/`TermRow`. It covers CR/LF/backspace/tab, wrapping, cursor save/restore and
  movement, erase, scroll regions, insert/delete, SGR 16/256/RGB, alt screen, split CSI/OSC and split UTF-8.
  CSI repeat/insert/delete/scroll/tab counts are clamped to the screen size.
- `src/screens/CoreConsoleScreen.tsx` and `App.tsx`: Core route, desktop layout grouping plus unplaced/finished
  terminals, pinned/needs-you/done ordering, shared pin/mark-unread actions, streamed terminal view, special keys,
  raw typing and prompt submit (blocked prompts refused without `force`). Reconnect reopens the SSH route with the
  saved pin/credentials before a new `hc connect`.
- iOS: no native Core transport. `src/core/platform.ts` gates Core before any `openExecStream` call and the server
  form explains the Android-only status; legacy iOS behavior is unchanged.

**Verification (host has no disposable real `hc` fixture; the Android emulator lane was later provisioned separately)**

- `npm test -- --runInBand`: all suites pass; review rounds keep adding tests, so the pipeline's test step is the
  current count (baseline before this work: 33 suites / 249 tests).
- `npm run typecheck`: pass. `npm run lint`: 0 errors; the only warning is the pre-existing
  `require()` warning in `sheet.test.tsx`.
- New source-level tests: `coreFrames` (bytes, frames, limits, hc command/error mapping), `coreTransport` (iOS
  platform gate before any native call, listeners before `startExecStream`, in-order native writes),
  `coreClient` (split/coalesced hello, incompatible hello, banner stdout, missing hc, out-of-order requests,
  timeouts, early frames, exact credit, CLOSE detach, malformed frames), `coreSession` (subscribe → doc order,
  split event lines, doc/missed refresh, reconnect generation guard, seen raise-once, pin/unpin, mark-unread,
  blocked submit), `corePane` (observe attach, first paint, claim-input reattach, RESIZE/FOCUS/AUTOMATIC_INPUT,
  detach without kill, reconnect reattach, finished terminal detach), `coreEvents` (producer-shaped payloads for
  created/status/turn/title/foreground/size/labels/lost/finished/removed/missed/doc, stale seq, unsafe integers),
  `coreLabels`, `coreLayout`, `coreTerminalBuffer`, `servers` backend regressions, and `serverForm` iOS/Android
  selector behavior.
- Android device evidence: `npx expo run:android` built and installed version 1.2.0 (versionCode 10) on an API 36
  x86_64 emulator and drove the Core flow (profile selection, host-key pin, native exec stream, list, terminal,
  prompt-submit round-trip (`terminal.send`), hardware Back). Screenshots and the fake-`hc` caveat are in
  [EMULATOR-EVIDENCE.md](EMULATOR-EVIDENCE.md). The JVM unit tests were not run on that host.
- Not run, and not claimed: a real `hc connect`/desktop event exchange (the emulator server was a protocol-faithful
  fake); first-input active-viewer reattach with typed input on the attach channel; on-device `herdr.seen` /
  `herdr.pinned` label sync; iOS platform-gate device screenshots; iOS Core transport (follow-up). The source
  tests use an independent in-process wire peer and pinned schema shapes, not a live core.

**Known limits**

- Core attach is Android-only in this delivery; iOS keeps the legacy TUI path.
- Core v1 layout is read-only: no `doc.set`, no desktop focus/layout RPC, no terminal creation/close from the phone.
- The VT buffer crops/pads on resize instead of reflowing text. Combining marks and wide cells are handled; ZWJ
  emoji clusters are not grapheme-clustered. Mouse, image protocols, IME parity and full win32-keyboard parity are
  not promised.
- No real full-screen Core agent fixture was available, so desktop fidelity for those screens is unverified.

## Reading earlier output while a pane's app owns the screen (2026-11-29)

A pane whose inner app runs on the alternate screen (a full-screen agent TUI at work, or any TUI Herdr does not
recognise as an agent) can refuse deep `pane.read` reads: Herdr can only capture that history by scrolling the
pane while the app is idle, and its answer says to use `--source visible` instead. On such a pane the poll's
`recent` read failed, the pane showed an error box instead of output, nothing accumulated to scroll back
through, and "Load agent history" dead-ended in a retry that could only fail again.

- `src/live/PaneReader.ts`: when the `recent` poll read fails, the tick falls back to `source: visible` (the
  current screen) so the pane keeps rendering; the next tick tries `recent` again on its own, so full reads
  resume without sticky state when the app goes idle. `loadHistory` does the same for the history read and now
  reports which source answered. If even the visible read fails, the original deep-read error is reported.
- `src/live/PaneReader.ts` paging: the history window starts at 1 000 lines and "Load earlier" widens it ×4 up
  to the 10 000-line poll cap, re-reading server-side scrollback in pages instead of one shot.
- `src/screens/PaneView.tsx`: a refused history read now answers with an honest header — "Older output is
  unreadable while the pane's app owns the screen · Retry" — instead of pretending to load. This also covers
  panes without a detected agent, which previously had no history affordance at all (their normal-screen
  shallow reads keep the plain "Start of scrollback" header). While a paged history is partial, the header
  offers "Load earlier"; the floating ↓ Back to live button stays for the way back, and the reader's place is
  held across the page swap (older lines are prepended above the rows in view).
- Swipes never had to reach the pane's app for any of this: the readback is server-side `pane.read` traffic,
  so it works exactly when mouse capture swallows wheel gestures (the input path is untouched).
- Follow-up review fixes: the reader now says *why* a `recent` read fell back to `visible` — only Herdr's
  documented not-idle refusal ("can only be captured by scrolling while idle") marks a result as refused, so
  timeouts and dropped connections get neutral wording ("Older output is temporarily unreadable · Retry")
  instead of a false screen-ownership claim, and the claim clears on its own once a recent read succeeds
  again. A paged "Load earlier" that is refused or fails no longer wipes the history page in view: the page
  stays up with its scroll place, the header explains the block, and Retry re-runs the paged read. When a
  paged re-read at the app's read cap brings nothing older, the page stays and the header says "Older output
  is beyond the readable history cap" instead of offering a "Load earlier" press that cannot act.

Verification: unit tests in `paneReader.test.ts` (visible fallback and recovery of the poll, visible fallback
of history reads, paged windows 1 000 → 4 000 → 10 000, error propagation when both reads fail) and
`paneView.test.tsx` (header matrix for the screen-owned state, paging flow with place kept via
`scrollToOffset`, honest header for refused reads, non-agent panes rendering through the fallback). Full suite
green (45 suites / 386 tests), `npm run typecheck` and `npm run lint` clean (the pre-existing `require()`
warning in `sheet.test.tsx` remains). Not run, and not claimed: emulator or live-Herdr validation — this task
had no disposable Herdr session to drive; the fallback behaviour is pinned to Herdr 0.9.5's documented
`--source` semantics (recent readback refusal on alternate-screen panes, `visible` as the always-answering
fallback) from the scout report.
