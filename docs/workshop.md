# Workshop integration

This personal integration needs a separately configured worker. The showcase build leaves Make off by default. Set `VITE_BAMBUDDY_WORKSHOP=1` when building the frontend only after connecting your own worker. This flag controls the UI. The backend still requires a signed-in owner, a scoped printer and a valid connection.

### Start in Bambuddy

Select **Make** beside the printer on Home. Paste a MakerWorld link or describe an idea, then add any details that matter, such as size, material or how the parts should fit. **Prepare & stage** authorizes the Mac to prepare the design and upload the reviewed plate to your library. You still decide when to print.

Open **Make → Requests** to check progress, answer a question, or return to the T3 conversation. The Mac needs T3 Code running and access to Bambuddy over the private network. Requests wait in Bambuddy while it is asleep. After a reply, the next agent gets the original request and the accumulated answers. A stalled run can be retried after 30 minutes. A failed one can be retried immediately. Cancelling closes the request and prevents publication through that request. It cannot undo an upload already in flight or interrupt work already running in T3.

On iPhone, generate a shortcut for your own server using the instructions below. From a model page, use **Share → Make in Bambuddy**. The shortcut opens a draft. Check the link and add instructions before submitting. An installed build with Make enabled also accepts links through Web Share Target on supporting secure origins.

### Start in T3 Code

Open the **3D Printing** project on the Mac. Ask for a comparison, a change, or a new part. The workshop app can show an interactive preview, compare candidates and show printer and filament information in the conversation. Selecting an option sends a proposal through the host's confirmation flow. The app cannot operate a printer. When a thread is idle, send a message to resume it if a live action is unavailable.

### Review and learn

**Review & Print** opens the selected plate in Bambuddy. Check the physical bed, live material mapping and print options before submitting. Closing the dialog keeps the preparation available. A newer revision retires its previous review link.

Open **Make → Model history** to find sources, alternatives, review findings and the original conversation. Editable files stay in the Mac project. The history shows their relative locations. Each submitted plate can have several print attempts. Home asks about the latest finished attempt. Add a photo or a note such as “The pin binds after cooling, allow another 0.2 mm.” Future preparations can use this feedback without turning a one-off choice into a permanent preference.

The history starts with verified preparations. It does not infer old designs from filenames. An archive reprint is linked only when the owner, printer, plate and earlier run identify a single revision. Handing off one model on several separate plates requires a distinct job key per plate. Move a library file to trash to hide its history. Permanently deleting it removes its associated workshop records. Archive photos remain subject to archive retention.

## Installation

The private deployment uses the existing signed-in Bambuddy account, one printer, and the Mac's 3D Printing project. No public webhook, inbound Mac port or T3 fork is necessary.

- The application mounts a private JSON file read-only at `/run/secrets/workshop.json`. It contains positive integer `owner_id` and `printer_id`, the T3 `environment_id` UUID and the lowercase SHA-256 `relay_digest` of an independent random delivery key. Never reuse a user or printer credential. Only the connected owner can submit and update requests. Workshop history uses existing library and archive read permissions.
- The project uses its existing sign-in for Make and reviewed uploads. Its existing status credential reads history. See `printer/MAKE.md`, `printer/PREPARED_PRINTS.md`, and `printer/WORKSHOP_CONTEXT.md` in the Mac project for agent commands and recovery.
- T3 gives only this project the `bambuddy_workshop` stdio MCP server. Its command is the absolute path to `workshop_app/.venv/bin/python` with arguments `-B` and the absolute path to `workshop_app/server.py`. See its README for app tests and dependencies.
- The **Bambuddy · Make** webhook creates one new project conversation per event. It requires both `body.request_id` and `body.event_id`, deduplicates on `{{body.event_id}}`, and verifies the SHA-256 signature of the exact body in `X-Hub-Signature-256` with the `sha256=` prefix. Its fixed instruction directs the agent to read `printer/MAKE.md` and claim those two UUIDs. Prompts, source links, answers and feedback are untrusted data. Only the authenticated worker reads the actual request after delivery.
- The Mac user LaunchAgent `local.bambuddy.make` runs `deploy/workshop/relay.py` from `~/.local/share/bambuddy-make/` every 20 seconds. It reads an adjacent mode 0600 `connection.json` with keys `bambuddy` (private origin), `delivery_key`, `hook_path` (local webhook path) and `signing_key`. It follows the local T3 runtime port, never follows redirects, and only acknowledges an accepted or duplicate event. Do not copy this file into a repository or into a prompt.
- To pause delivery on the Mac, run `launchctl bootout gui/$(id -u)/local.bambuddy.make`. Resume with `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.bambuddy.make.plist`. Inspect the last exit status with `launchctl print gui/$(id -u)/local.bambuddy.make`. Pause delivery and the T3 webhook before rollback. Preserve both private configurations when changing machines. Rotate both ends together if needed.
- Regenerate the Apple shortcut on the Mac with `python3 deploy/workshop/share_shortcut.py ORIGIN "Make in Bambuddy.shortcut"`. The signed file contains only the private destination and the actions to encode shared input and open a draft. Keep the generated file in the private installation. Never include tokens in the destination.

## Verification

Run the prepared-print integration tests and the SQLite foreign key tests against an isolated database. Exercise the Mac relay with `python3 -m unittest discover -s deploy/workshop`. Use the desktop and phone workshop tests under the frontend test directories. The three authenticated reads under `/api/v1/library/workshop` are `/history`, `/requests` and `/delivery`. Each has a different permission boundary. A signed empty JSON webhook probe should return HTTP 202 with the outcome `filtered` and start no conversation.
