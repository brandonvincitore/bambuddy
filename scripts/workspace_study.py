"""Exercise the committed workspace UI against an in-process, read-only printer fixture."""

import hashlib
import json
import os
import subprocess
import sys
from contextlib import suppress
from functools import partial
from pathlib import Path
from urllib.parse import urlsplit

ORIGIN = "https://bambuddy.test"
PROFILES = {"desktop": (1280, 800, 1), "phone": (390, 844, 2)}
STATES = {
    "home": ("focus", False),
    "customize": ("focus", True),
    "persisted": ("studio", False),
    "reset": ("focus", False),
}
ACTIONS = ("open", "switch", "dismiss", "persist", "reset")
PRINTER = {"id": 1, "name": "Study H2D", "model": "H2D", "serial_number": "SIMULATED", "is_active": True}
STATUS = {
    **PRINTER,
    "connected": True,
    "state": "IDLE",
    "ams": [],
    "vt_tray": [],
    "hms_errors": [],
    "temperatures": {"nozzle": 25, "bed": 22, "chamber": 21},
}
READS = {
    "/auth/status": {"auth_enabled": True, "requires_setup": False},
    "/auth/me": {"id": 7, "username": "reader", "is_active": True, "groups": [], "permissions": ["printers:read"]},
    "/printers/": [PRINTER],
    "/printers/1/status": STATUS,
    "/printers/1/external-slots": {},
    "/inventory/colors/map": {"colors": {}, "byMaterial": {}, "bambu": []},
    "/settings/ui-flags": {},
    "/settings/ui-preferences": {},
    "/spoolman/status": {"enabled": False, "connected": False},
    "/updates/check": {"update_available": False},
    "/pending-uploads/count": {"count": 0},
    "/support/debug-logging": {"enabled": False},
    "/system/appliance": {"is_appliance": False},
    "/sponsor-prompt/check": {"show": False},
    "/auth/advanced-auth/status": {"enabled": False},
    "/printers/1/inventory-remain": {},
    "/archives/last-per-printer": {},
    "/obico/printer-status": {},
    "/octoeverywhere/printer-status": {},
}
EMPTY_LISTS = {
    "/announcements",
    "/external-links/",
    "/maintenance/overview",
    "/printer-sensor-history/1",
    "/printers/1/ams-labels",
    "/printers/1/slot-presets",
    "/printers/developer-mode-warnings",
    "/queue/",
    "/settings/default-sidebar-order",
    "/smart-plugs/",
    "/smart-plugs/by-printer/1/scripts",
}


def state_digest(state):
    observed = {key: state[key] for key in ("style", "stored", "panels", "dialog", "viewport_px", "overflow")}
    return hashlib.sha256(json.dumps(observed, sort_keys=True).encode()).hexdigest()


def serve(route, root, revision, errors):
    """Fulfill locally or reject. No request is forwarded to a server."""
    url = urlsplit(route.request.url)
    method = route.request.method
    if url.scheme == "https" and url.netloc == "bambuddy.test":
        if url.path.startswith("/api/v1/"):
            key = url.path.removeprefix("/api/v1")
            if method == "POST" and key in ("/auth/media-token", "/auth/ws-token"):
                return route.fulfill(json={"token": "simulation"})
            if method == "GET":
                if key == "/updates/version":
                    return route.fulfill(json={"version": "0.1.5", "commit": revision})
                if key == "/smart-plugs/by-printer/1":
                    return route.fulfill(body="null", content_type="application/json")
                if key in READS or key in EMPTY_LISTS:
                    return route.fulfill(json=READS.get(key, []))
        elif method == "GET":
            asset = (root / (url.path.lstrip("/") or "index.html")).resolve()
            if asset.is_relative_to(root) and asset.is_file():
                return route.fulfill(path=asset, headers={"X-Bambuddy-Revision": revision})
    errors.append(f"Unexpected request {method} {url.path}")
    route.abort()


def exercise(page, profile, directory, errors):
    from playwright.sync_api import expect

    captures = {}
    actions = {}
    customize = page.get_by_role("button", name="Customize", exact=True)
    dialog = page.get_by_role("dialog", name="Customize", exact=True)

    def capture(name):
        style, opened = STATES[name]
        expect(page.get_by_role("button", name=PRINTER["name"], exact=True)).to_be_visible()
        expect(page.get_by_role("region", name="Filament", exact=True)).to_be_visible()
        expect(page.locator(".ws-shell")).to_have_attribute("data-style", style)
        expect(dialog).to_have_count(int(opened))
        state = page.evaluate("""async () => {
            await document.fonts.ready
            return {
                style: document.querySelector('.ws-shell').dataset.style,
                stored: localStorage.getItem('workspace:7:style'),
                panels: Array.from(document.querySelectorAll('.ws-grid section'), el => el.getAttribute('aria-label')),
                dialog: !!document.querySelector('dialog[open]'),
                viewport_px: [innerWidth * devicePixelRatio, innerHeight * devicePixelRatio],
                overflow: document.documentElement.scrollWidth > innerWidth
            }
        }""")
        if state["stored"] != style or state["dialog"] != opened or state["overflow"]:
            raise ValueError(f"Unexpected {profile} state at {name}: {state}")
        if errors:
            raise ValueError(errors[0])
        path = directory / f"{profile}-{name}.png"
        image = page.screenshot(path=path, animations="disabled", scale="device")
        captures[name] = {**state, "capture": path.name, "sha256": hashlib.sha256(image).hexdigest()}
        return state_digest(state)

    response = page.goto(ORIGIN, wait_until="domcontentloaded")
    initial = capture("home")
    customize.click()
    expect(dialog.get_by_role("button", name="Focus")).to_have_attribute("aria-pressed", "true")
    capture("customize")
    actions["open"] = True
    studio = dialog.get_by_role("button", name="Studio")
    studio.click()
    expect(studio).to_have_attribute("aria-pressed", "true")
    actions["switch"] = True
    dialog.get_by_role("button", name="Close", exact=True).click()
    expect(dialog).to_have_count(0)
    expect(customize).to_be_focused()
    actions["dismiss"] = True
    page.reload(wait_until="domcontentloaded")
    capture("persisted")
    actions["persist"] = True
    customize.click()
    dialog.get_by_role("button", name="Focus").click()
    dialog.get_by_role("button", name="Close", exact=True).click()
    page.reload(wait_until="domcontentloaded")
    reset = capture("reset")
    actions["reset"] = reset == initial
    return {
        "revision": response.header_value("x-bambuddy-revision"),
        "initial_state": initial,
        "reset_state": reset,
        "actions": actions,
        "states": captures,
    }


def run(directory, revision):
    try:
        from playwright.sync_api import Error, sync_playwright
    except ImportError as exc:
        raise ValueError("Install the optional browser tools in docs/compute-checks.md") from exc

    snapshot = Path(__file__).with_name("frontend_snapshot.py")
    # The standard build is independent of a developer's personal Vite flags.
    env = {key: value for key, value in os.environ.items() if not key.startswith("VITE_")}
    command = [sys.executable, snapshot, "--expect-commit", revision]
    with (directory / "snapshot.log").open("w") as log:
        result = subprocess.run(command, stdout=subprocess.PIPE, stderr=log, text=True, env=env)
    if result.returncode:
        raise ValueError(f"Preview failed with exit {result.returncode}. See {log.name}")
    root = Path(result.stdout.strip()).resolve(strict=True)
    profiles = {}
    with sync_playwright() as driver:
        browser = driver.chromium.launch()
        for name, (width, height, scale) in PROFILES.items():
            context = browser.new_context(
                viewport={"width": width, "height": height},
                device_scale_factor=scale,
                is_mobile=name == "phone",
                has_touch=name == "phone",
                locale="en-US",
                reduced_motion="reduce",
                service_workers="block",
                storage_state={
                    "cookies": [],
                    "origins": [
                        {
                            "origin": ORIGIN,
                            "localStorage": [
                                {"name": "auth_token", "value": "simulation"},
                                {"name": "workspace:7:style", "value": "focus"},
                            ],
                        }
                    ],
                },
            )
            errors = []
            context.route("**/*", partial(serve, root=root, revision=revision, errors=errors))
            context.route_web_socket("**/*", lambda _socket: None)
            page = context.new_page()
            page.set_default_timeout(7000)
            page.on("pageerror", lambda error, issues=errors: issues.append(str(error)))
            try:
                profiles[name] = exercise(page, name, directory, errors)
            except (AssertionError, Error, ValueError) as exc:
                with suppress(Error):
                    page.screenshot(path=directory / f"{name}-failure.png", timeout=2000)
                raise ValueError(
                    f"{name} check failed. Evidence in {directory}. {errors[0] if errors else exc}"
                ) from exc
            finally:
                context.close()
            if errors:
                raise ValueError(errors[0])
        browser.close()
    return {"scenario": "workspace-style", "revision": revision, "simulated": True, "profiles": profiles}
