#!/usr/bin/env python3
"""Hermetic capture contracts. No simulator, daemon or network is used."""
import json
import os
import sys
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
RUNNER = ROOT / "scripts/rn-capture.sh"
SOAK_RUNNER = ROOT / "scripts/rn/soak.sh"
DEVICES = (("iPhone 17e", "390"), ("iPad Air 11-inch (M4)", "820"))
# Every simctl call after resolution names the device by UDID, so a capture
# run can coexist with another lane's booted simulator instead of driving
# whichever device happens to be `booted`. The fixture reports these two.
PHONE = "iPhone 17e"
TABLET = "iPad Air 11-inch (M4)"
PHONE_UDID = "11111111-1111-1111-1111-111111111111"
TABLET_UDID = "22222222-2222-2222-2222-222222222222"
SIM_UDIDS = {PHONE: PHONE_UDID, TABLET: TABLET_UDID}


def parse_flow(path):
    """Parse the subset of YAML a Maestro flow uses, without a YAML library.

    The capture contracts must run on a host with only the standard library,
    and a flow is a list of single-key mappings nested by indentation. Quoted
    scalars are returned verbatim (escapes are not interpreted), which is what
    the assertions below compare.
    """
    lines = path.read_text().splitlines()
    # Maestro's header (`appId: …`) is a separate YAML document; the commands
    # start after the `---` separator.
    if "---" in lines:
        lines = lines[lines.index("---") + 1:]
    root = []
    stack = [(0, root)]
    index = 0

    def next_content(start):
        while start < len(lines) and (
            not lines[start].strip() or lines[start].lstrip().startswith("#")
        ):
            start += 1
        return start

    while index < len(lines):
        raw = lines[index]
        index += 1
        if not raw.strip() or raw.lstrip().startswith("#"):
            continue
        indent = len(raw) - len(raw.lstrip(" "))
        body = raw.strip()
        while len(stack) > 1 and indent < stack[-1][0]:
            stack.pop()
        container = stack[-1][1]
        if body.startswith("- "):
            entry = {}
            assert isinstance(container, list), f"sequence item outside a list: {raw!r}"
            container.append(entry)
            stack.append((indent + 1, entry))
            container = entry
            body = body[2:].strip()
            if not body:
                continue
        key, separator, value = body.partition(":")
        if not separator:
            # Maestro also has valueless commands (`- hideKeyboard`, `- back`).
            # They are valid flow steps, not malformed mappings.
            container[body] = None
            continue
        key, value = key.strip(), value.strip()
        if value:
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            container[key] = value
            continue
        following = next_content(index)
        child = []
        if following < len(lines) and lines[following].strip().startswith("- "):
            pass
        else:
            child = {}
        container[key] = child
        stack.append((indent + 1, child))
    return root


def list_flow_steps():
    return parse_flow(ROOT / "scripts/rn/flows/list.yaml")


def project_expansions(steps):
    """Every runFlow step that taps a project header: (index, project, when, commands)."""
    found = []
    for index, step in enumerate(steps):
        spec = step.get("runFlow")
        if not isinstance(spec, dict):
            continue
        commands = spec.get("commands")
        if not isinstance(commands, list):
            continue
        taps = [entry.get("tapOn") for entry in commands if isinstance(entry.get("tapOn"), str)]
        project = next(
            (name for name in ("Project Alpha", "Project Beta", "Project Gamma")
             if any(name in tap for tap in taps)),
            None,
        )
        if project is not None:
            found.append((index, project, spec.get("when") or {}, commands))
    return found


def seen_text(commands, command):
    """The text each `command:` wait in a runFlow block waits for."""
    out = []
    for entry in commands:
        spec = entry.get(command)
        if isinstance(spec, dict):
            visible = spec.get("visible")
            if isinstance(visible, str):
                out.append(visible.replace("\\", ""))
    return out


def flow_timeouts_ms(steps):
    """Every `timeout:` value in a flow, including nested runFlow commands."""
    total = 0
    stack = [steps]
    while stack:
        node = stack.pop()
        if isinstance(node, dict):
            for key, value in node.items():
                if key == "timeout":
                    total += int(value)
                else:
                    stack.append(value)
        elif isinstance(node, list):
            stack.extend(node)
    return total


def root_assertion(steps):
    """The index of the `assertVisible: {id: list-root}` step."""
    return next(
        position for position, step in enumerate(steps)
        if isinstance(step.get("assertVisible"), dict)
        and step["assertVisible"].get("id") == "list-root"
    )


def ask_dismissals(steps, start, stop):
    """Conditional taps between `start` and `stop` that dismiss the one-time ask.

    The card is modal and its dismiss control is labelled `t("app.close")`
    (关闭 / Close), so a step qualifies only when it is optional and names
    both locales — an unconditional or single-locale tap would either fold a
    list row or stall on an English device.
    """
    positions = []
    for position in range(start + 1, stop):
        spec = steps[position].get("tapOn")
        if not isinstance(spec, dict) or spec.get("optional") != "true":
            continue
        text = spec.get("text") or ""
        if "关闭" in text and "Close" in text:
            positions.append(position)
    return positions


class CaptureTests(unittest.TestCase):
    def run_capture(self, *args, env=None):
        return subprocess.run(
            ["/bin/bash", str(RUNNER), "--slug", "capture-test", *args],
            cwd=ROOT, env=env, text=True, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, timeout=15,
        )

    def plan(self, device="iPhone 17e", journey="list"):
        result = self.run_capture("--journey", journey, "--scheme", "both",
                                  "--device", device, "--dry-run")
        self.assertEqual(result.returncode, 0, result.stdout)
        return result.stdout

    def test_dry_run_plans_without_a_slug(self):
        # A plan writes nothing, so it must not demand the slug a real run
        # needs to name its evidence directory. The inventory row's dry-run
        # contract is the bare landscape command for all four surfaces.
        for journey in ("list", "thread", "approvals", "usage"):
            with self.subTest(journey=journey):
                result = subprocess.run(
                    ["/bin/bash", str(RUNNER), "--device", "iPad Air 11-inch (M4)",
                     "--landscape", "--scheme", "both", "--journey", journey,
                     "--dry-run"],
                    cwd=ROOT, text=True, stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT, timeout=15,
                )
                self.assertEqual(result.returncode, 0, result.stdout)
                self.assertIn("pixels=2360x1640", result.stdout)
                for scheme in ("light", "dark"):
                    self.assertIn(f"1180-{journey}-{scheme}.png", result.stdout)

    def test_run_settings_journey_plans_and_reaches_the_sheet(self):
        # The conversation's run sheet is a new surface: the capture runner
        # must accept its journey and the flow must open the sheet through the
        # composer entry, open the model layer, and close that layer with the
        # sheet's ×. Removing the journey from the runner (or the flow's
        # sheet steps) leaves this red.
        result = self.run_capture("--journey", "run-settings", "--scheme", "both",
                                  "--device", "iPhone 17e", "--dry-run")
        self.assertEqual(result.returncode, 0, result.stdout)
        for scheme in ("light", "dark"):
            self.assertIn(f"390-run-settings-{scheme}.png", result.stdout)
        # The sheet's rows are switchable only when a machine with agents is in
        # /api/machines, which a standalone daemon never is (runsWork). The
        # plan names the Node catalogue this journey starts, so dropping the
        # wiring that starts it leaves this red.
        self.assertIn("catalogue=node", result.stdout)
        other = self.run_capture("--journey", "list", "--scheme", "both",
                                 "--device", "iPhone 17e", "--dry-run")
        self.assertNotIn("catalogue=node", other.stdout)
        # Gate 5's 820 frame must show the answer's markdown table, and the
        # open sheet covers the phone's clear window entirely. The plan names
        # the tablet's lift and the phone's absence of it, so lifting the
        # wrong device leaves this red.
        self.assertIn("lift=0", result.stdout)
        tablet = self.run_capture("--journey", "run-settings", "--scheme", "dark",
                                  "--device", "iPad Air 11-inch (M4)", "--dry-run")
        self.assertIn("lift=1", tablet.stdout)
        # Gate 5's 820 frame must show the conversation's markdown table. The
        # open sheet's fixed card top sits over the pane and the pane fits its
        # viewport, so the same run also photographs the reading state after
        # closing the sheet; the plan must name that second frame.
        self.assertIn("820-run-settings-reading-dark.png", tablet.stdout)
        flow = (ROOT / "scripts/rn/flows/run-settings.yaml").read_text()
        self.assertIn('id: "conversation:run-settings"', flow)
        self.assertIn('id: "thread-row-model"', flow)
        self.assertIn('id: "thread-run-close"', flow)

    def test_run_settings_capture_photographs_the_reading_state_with_the_table(self):
        # Gate 5's 820 frame must show the conversation's markdown table. The
        # open sheet's fixed card top covers the pane's lower half and the pane
        # fits its viewport, so no scroll can lift the table above the card;
        # an open sheet also hides the conversation from the accessibility
        # tree. The capture must therefore run a second flow after the sheet
        # frame: close the sheet through its × and leave the table on screen.
        # Removing that flow (or its close/assert steps) leaves this red.
        root, result, calls = self.runtime(journey="run-settings")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        shots = sorted(p.name for p in (root/'rsi/state/shots/fixture/rn').glob('*.png'))
        self.assertEqual(shots, [
            '390-run-settings-dark.png', '390-run-settings-light.png',
            '390-run-settings-reading-dark.png',
            '390-run-settings-reading-light.png',
        ])
        reading_flow = (root/'run-settings-reading.yaml').read_text()
        self.assertIn('id: "thread-run-close"', reading_flow)
        self.assertIn('id: "conversation:md:table:4"', reading_flow)
        events = []
        for name, args in calls:
            if name == 'maestro':
                events.append(Path(args[-1]).name)
            elif name == 'xcrun' and args[:2] == ['simctl', 'io']:
                events.append('screenshot')
        self.assertEqual(events, [
            'run-settings.yaml', 'screenshot',
            'run-settings-reading.yaml', 'screenshot',
            'run-settings.yaml', 'screenshot',
            'run-settings-reading.yaml', 'screenshot',
        ], calls)
        self.assert_cleaned(root)

    def test_real_run_without_a_slug_is_refused_before_the_java_check(self):
        # The dry-run exemption must not become a bypass: a real run with no
        # --slug and no --out has no evidence directory to name, and its
        # refusal must fire before the java precondition so a stripped-PATH
        # host reads the missing slug, not a missing JDK. Deleting the
        # `elif [[ "$DRY" != 1 ]]` guard lets the run fall through to the
        # dry-run OUT fallback, so this is the only test that pins it.
        with tempfile.TemporaryDirectory() as stripped:
            env = dict(os.environ, PATH=stripped, JAVA_HOME="/java-home-is-set")
            result = subprocess.run(
                ["/bin/bash", str(RUNNER), "--journey", "list", "--scheme", "both",
                 "--device", "iPhone 17e"],
                cwd=ROOT, env=env, text=True, stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT, timeout=15,
            )
        self.assertEqual(result.returncode, 2, result.stdout)
        self.assertIn(
            "PRECONDITION slug: a capture run needs the evidence directory name (--slug)",
            result.stdout)
        self.assertNotIn("PRECONDITION java", result.stdout)
        # The fallback guard behind the OUT assignment names itself: if the
        # early guard is deleted, this message is what the host reads.
        self.assertNotIn("fall back to the dry-run evidence directory", result.stdout)

    def test_dry_run_plan_names_a_free_loopback_port_and_temp_state(self):
        names = []
        for device, width in DEVICES:
            plan = self.plan(device)
            port = int(re.search(r"127\.0\.0\.1:(\d+)", plan)[1])
            self.assertGreater(port, 0)
            self.assertNotEqual(port, 7777)
            state = Path(re.search(r"^state=(.+)$", plan, re.M)[1])
            self.assertTrue(state.is_relative_to(Path(tempfile.gettempdir())), plan)
            self.assertFalse(state.exists(), "dry-run must clean its temporary state")
            self.assertIn(device, plan)
            names += re.findall(r"^output=(.+)$", plan, re.M)
            for scheme in ("light", "dark"):
                self.assertIn(f"appearance={scheme}", plan)
                self.assertIn(f"{width}-list-{scheme}.png", plan)
        self.assertEqual(len(names), 4)

    def test_dry_run_never_names_the_live_node(self):
        source = RUNNER.read_text()
        plan = self.plan()
        for text in (source, plan):
            self.assertNotIn(":7777", text)
            self.assertNotIn("~/.kin", text)
            self.assertNotIn("$HOME/.kin", text)

    def test_landscape_names_the_1180_frame_on_the_tablet(self):
        # The tablet's landscape reading is 1180x820pt / 2360x1640px (the
        # 2026-11-28 and 2026-12-02 iPad captures). The rotated capture must
        # name that frame and check that size, not the portrait 820 one.
        result = self.run_capture("--journey", "thread", "--scheme", "light",
                                  "--device", "iPad Air 11-inch (M4)",
                                  "--landscape", "--dry-run")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("1180-thread-light.png", result.stdout)
        self.assertIn("pixels=2360x1640", result.stdout)
        self.assertNotIn("820-", result.stdout)

    def test_landscape_is_refused_on_the_phone(self):
        # An iPhone has no 1180pt frame; rotating one would photograph a
        # width the phone never has and name it as the tablet's evidence.
        result = self.run_capture("--journey", "list", "--scheme", "light",
                                  "--device", "iPhone 17e", "--landscape", "--dry-run")
        self.assertEqual(result.returncode, 2, result.stdout)
        self.assertIn("PRECONDITION landscape", result.stdout)
        self.assertNotIn("output=", result.stdout)

    def test_landscape_rotates_before_the_tablet_screenshot(self):
        # The tablet's 1180 frame is the journey rotated after it reaches its
        # surface. The rotation is a production Maestro flow the capture
        # generates and runs itself, so its call must land after the journey
        # and before the screenshot; deleting that block or skipping its
        # Maestro call leaves the landscape proof a no-op.
        root, result, calls = self.runtime(landscape=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(result.stdout.count("pixels=2360x1640"), 2, result.stdout)
        self.assertIn("setOrientation: LANDSCAPE_RIGHT",
                      (root / "landscape.yaml").read_text())
        events = []
        for name, args in calls:
            if name == "maestro":
                events.append(Path(args[-1]).name)
            elif name == "xcrun" and args[:2] == ["simctl", "io"]:
                events.append("screenshot")
        self.assertEqual(
            events,
            ["list.yaml", "landscape.yaml", "screenshot",
             "list.yaml", "landscape.yaml", "screenshot"],
            calls,
        )

    def test_java_home_precondition_names_the_measured_keg(self):
        with tempfile.TemporaryDirectory() as stripped:
            env = dict(os.environ, PATH=stripped)
            env.pop("JAVA_HOME", None)
            result = self.run_capture("--journey", "list", "--scheme", "both",
                                      "--device", "iPhone 17e", env=env)
        self.assertEqual(result.returncode, 2, result.stdout)
        self.assertIn("PRECONDITION java", result.stdout)
        self.assertIn("/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home",
                      result.stdout)

    def test_pairing_flow_keeps_the_pairing_flag(self):
        plan = self.plan()
        self.assertIn("/pair?pairing=1&token=<redacted>", plan)
        for journey in ("list", "thread", "thread-focus", "keyboard", "approvals", "usage", "run-settings"):
            flow = (ROOT / f"scripts/rn/flows/{journey}.yaml").read_text()
            self.assertIn("${PAIR_URL}", flow)
            self.assertIn("timeout:", flow)
            self.assertIn("assertVisible:", flow)

    def test_pairing_flows_wait_for_the_first_run_screen_before_tapping_it(self):
        # On a freshly erased simulator the first-launch developer-menu sheet
        # covers the pairing screen while it loads, and the node form mounts
        # only after the toggle's state change. A tap that runs before either
        # is on screen is swallowed, so both waits must precede their tap.
        for journey in ("list", "thread", "thread-focus", "keyboard", "approvals", "usage", "run-settings"):
            steps = parse_flow(ROOT / f"scripts/rn/flows/{journey}.yaml")
            link_wait = next(
                position for position, step in enumerate(steps)
                if isinstance(step.get("extendedWaitUntil"), dict)
                and isinstance(step["extendedWaitUntil"].get("visible"), dict)
                and step["extendedWaitUntil"]["visible"].get("id") == "pair-segment-node"
            )
            link_tap = next(
                position for position, step in enumerate(steps)
                if isinstance(step.get("tapOn"), dict)
                and step["tapOn"].get("id") == "pair-segment-node"
            )
            self.assertLess(
                link_wait, link_tap,
                f"{journey}.yaml: the node segment mounts behind the first-launch "
                "sheet, so the tap must wait for it",
            )
            optional_before = [
                step["tapOn"].get("text")
                for step in steps[:link_wait]
                if isinstance(step.get("tapOn"), dict)
                and step["tapOn"].get("optional") == "true"
            ]
            for label in ("Continue", "Close"):
                self.assertIn(
                    label, optional_before,
                    f"{journey}.yaml: the first-launch sheet must be dismissed "
                    f"before waiting for the pairing link (saw {optional_before})",
                )
            # Cold first bundle (measured 2026-12-03, iPad Air 11-inch): the
            # first segment tap can be swallowed while Expo Go finishes its
            # first load, leaving the Hub form on screen. The flow must wait
            # for the node form by its testID after the tap, and retry that
            # one tap only while the form is absent.
            form_waits = [
                position for position, step in enumerate(steps)
                if isinstance(step.get("extendedWaitUntil"), dict)
                and isinstance(step["extendedWaitUntil"].get("visible"), dict)
                and step["extendedWaitUntil"]["visible"].get("id") == "pair-node-link"
            ]
            self.assertTrue(
                form_waits,
                f"{journey}.yaml: after selecting the node segment the flow must "
                "wait for id: pair-node-link, the form's stable selector",
            )
            self.assertLess(
                link_tap, form_waits[0],
                f"{journey}.yaml: the node-form wait must follow the segment tap",
            )
            self.assertEqual(
                steps[form_waits[0]]["extendedWaitUntil"].get("optional"), "true",
                f"{journey}.yaml: the first node-form wait must be optional, or "
                "a swallowed segment tap fails the flow before the retry runs",
            )
            retries = [
                (position, step["runFlow"])
                for position, step in enumerate(steps)
                if isinstance(step.get("runFlow"), dict)
                and isinstance(step["runFlow"].get("when"), dict)
                and isinstance(step["runFlow"]["when"].get("notVisible"), dict)
                and step["runFlow"]["when"]["notVisible"].get("id") == "pair-node-link"
            ]
            self.assertTrue(
                retries,
                f"{journey}.yaml: the segment tap needs one retry guarded by "
                "`when: notVisible: id: pair-node-link`",
            )
            retry_at, retry = retries[0]
            self.assertLess(
                form_waits[0], retry_at,
                f"{journey}.yaml: retry only after the first node-form wait gave up",
            )
            commands = retry.get("commands") or []
            self.assertTrue(
                any(isinstance(entry.get("tapOn"), dict)
                    and entry["tapOn"].get("id") == "pair-segment-node"
                    for entry in commands),
                f"{journey}.yaml: the guarded retry must tap pair-segment-node again",
            )
            self.assertTrue(
                any(isinstance(entry.get("extendedWaitUntil"), dict)
                    and isinstance(entry["extendedWaitUntil"].get("visible"), dict)
                    and entry["extendedWaitUntil"]["visible"].get("id") == "pair-node-link"
                    for entry in commands),
                f"{journey}.yaml: the retry must wait for pair-node-link before typing",
            )
            # The hint above the input carries the same accessibility name, so
            # tapping the localized text selected the wrong node or nothing;
            # the input has its own testID.
            input_taps = [
                position for position, step in enumerate(steps)
                if isinstance(step.get("tapOn"), dict)
                and step["tapOn"].get("id") == "pair-node-link"
            ]
            self.assertTrue(
                input_taps,
                f"{journey}.yaml: select the node input by id: pair-node-link",
            )
            self.assertLess(
                retry_at, input_taps[0],
                f"{journey}.yaml: type into the input only after the guarded retry",
            )
            localized_taps = [
                step["tapOn"].get("text") for step in steps
                if isinstance(step.get("tapOn"), dict)
                and "粘贴节点打印的链接" in str(step["tapOn"].get("text", ""))
            ]
            self.assertEqual(
                localized_taps, [],
                f"{journey}.yaml: the hint and input share the paste text, so "
                "the input tap must use its testID instead",
            )

    def test_each_flow_clears_the_pair_field_before_typing(self):
        # Measured 2026-12-03 on an erased iPad Air 11-inch (M4): Maestro typed
        # the first 11 characters of the pairing URL before the field held
        # focus and the app rejected "h.0.1:64614/pair?...". Every flow pastes
        # the same one-time link into the same input, so every flow must let
        # the keyboard settle and clear the field before `inputText`.
        for journey in ("list", "thread", "thread-focus", "keyboard", "approvals", "usage", "run-settings"):
            steps = parse_flow(ROOT / f"scripts/rn/flows/{journey}.yaml")
            tap = next(
                position for position, step in enumerate(steps)
                if isinstance(step.get("tapOn"), dict)
                and step["tapOn"].get("id") == "pair-node-link"
            )
            erase = next(
                position for position, step in enumerate(steps)
                if "eraseText" in step
            )
            typed = next(
                position for position, step in enumerate(steps)
                if step.get("inputText") == "${PAIR_URL}"
            )
            self.assertLess(tap, erase, f"{journey}.yaml: clear the field only after selecting it")
            self.assertLess(erase, typed, f"{journey}.yaml: clear the field before typing the link")
            self.assertTrue(
                any(isinstance(step.get("waitForAnimationToEnd"), dict)
                    for step in steps[tap:erase]),
                f"{journey}.yaml: the keyboard mounts with the tap; wait for focus before typing",
            )
            self.assertTrue(
                any(isinstance(step.get("tapOn"), dict)
                    and step["tapOn"].get("text") == "Continue|继续"
                    and step["tapOn"].get("optional") == "true"
                    for step in steps[tap:erase]),
                f"{journey}.yaml: dismiss iOS's one-time keyboard tutorial "
                "between selecting the pair field and typing the link",
            )

    def test_list_and_thread_flows_dismiss_the_first_run_notification_ask(self):
        list_steps = list_flow_steps()
        first_expansion = project_expansions(list_steps)[0][0]
        self.assertTrue(
            ask_dismissals(list_steps, root_assertion(list_steps), first_expansion),
            "list.yaml: a fresh install's one-time notification ask is modal and "
            "swallows the first project tap; dismiss it (optional, 关闭|Close) "
            "after the list appears and before expanding a project",
        )
        thread_steps = parse_flow(ROOT / "scripts/rn/flows/thread.yaml")
        first_conversation_tap = next(
            position for position, step in enumerate(thread_steps)
            if "reading" in (step.get("tapOn") if isinstance(step.get("tapOn"), str)
                             else (step.get("tapOn") or {}).get("text", ""))
        )
        self.assertTrue(
            ask_dismissals(thread_steps, root_assertion(thread_steps),
                           first_conversation_tap),
            "thread.yaml: the same ask card covers the list, so the first "
            "conversation tap needs the same conditional dismissal",
        )

    def test_keyboard_journey_is_accepted_and_named(self):
        # The parity inventory's 继续问 row needs a 390 capture of the
        # composer above the software keyboard. The dry-run plan is the
        # harness contract: the journey is accepted and its files are named
        # by width, journey and appearance like every other one.
        plan = self.plan(journey="keyboard")
        files = re.findall(r"^output=(.+)$", plan, re.M)
        self.assertEqual([Path(path).name for path in files],
                         ["390-keyboard-light.png", "390-keyboard-dark.png"])
        self.assertNotIn("PRECONDITION journey", plan)
        result = self.run_capture("--journey", "no-such-journey", "--scheme", "both",
                                  "--device", "iPhone 17e", "--dry-run")
        self.assertEqual(result.returncode, 2, result.stdout)
        self.assertIn("PRECONDITION journey", result.stdout)

    def test_keyboard_flow_ends_with_the_software_keyboard_up(self):
        # The harness screenshots right after Maestro exits, so the flow must
        # end with the keyboard still mounted. Anything that dismisses it in
        # the last steps (hideKeyboard, back, a send tap, Return) turns the
        # capture into a plain thread shot that proves nothing about the
        # composer's keyboard avoidance.
        flow_path = ROOT / "scripts/rn/flows/keyboard.yaml"
        self.assertTrue(flow_path.exists(), "the keyboard journey has no committed flow")
        steps = parse_flow(flow_path)
        self.assertIn("- openLink: \"${EXP_URL}/--/pair\"", flow_path.read_text())
        composer_tap = next(
            position for position, step in enumerate(steps)
            if isinstance(step.get("tapOn"), dict)
            and step["tapOn"].get("id") == "conversation:composer"
        )
        typed = next(
            position for position in range(composer_tap + 1, len(steps))
            if isinstance(steps[position].get("inputText"), str)
            and steps[position]["inputText"].strip()
        )
        self.assertRegex(steps[typed]["inputText"], r"^[\x20-\x7e]+$",
                         "type an ASCII string: the iOS keyboard has no IME here")
        dismissals = []
        for position in range(typed + 1, len(steps)):
            step = steps[position]
            key = next(iter(step), "")
            if key in ("hideKeyboard", "back", "stopApp", "launchApp", "openLink",
                       "clearState"):
                dismissals.append((position, key))
            elif key == "pressKey" and str(step[key]).strip().lower() in (
                    "enter", "return", "escape"):
                dismissals.append((position, key))
            tap_spec = step.get("tapOn")
            if isinstance(tap_spec, dict) and tap_spec.get("id") in (
                    "conversation:send", "conversation:stop"):
                dismissals.append((position, tap_spec.get("id")))
        self.assertEqual(
            dismissals, [],
            "keyboard.yaml dismisses the keyboard after typing, so the screenshot "
            f"cannot show the composer above it: {dismissals}",
        )
        self.assertEqual(
            steps[-1].get("assertVisible", {}).get("id"), "conversation:composer",
            "the flow must end on the composer, with the keyboard still up",
        )

    def test_capture_accepts_a_thread_focus_journey(self):
        plan = self.plan(journey="thread-focus")
        files = re.findall(r"^output=(.+)$", plan, re.M)
        self.assertEqual([Path(path).name for path in files],
                         ["390-thread-focus-light.png", "390-thread-focus-dark.png"])
        result = self.run_capture("--journey", "no-such-journey", "--scheme", "both",
                                  "--device", "iPhone 17e", "--dry-run")
        self.assertEqual(result.returncode, 2, result.stdout)
        self.assertIn("PRECONDITION journey", result.stdout)

    def test_approvals_and_usage_journeys_are_accepted_and_named(self):
        # The approval card and the usage sheet are the two surfaces the
        # R-rn-visual-craft row still judged without a current-tree capture
        # (docs/plans/2026-11-29-mobile-parity-inventory.md:24). The dry-run
        # plan is the harness contract: both journeys are accepted and their
        # files are named by width, journey and appearance like every other
        # one.
        for journey in ("approvals", "usage"):
            plan = self.plan(journey=journey)
            files = re.findall(r"^output=(.+)$", plan, re.M)
            self.assertEqual(
                [Path(path).name for path in files],
                [f"390-{journey}-light.png", f"390-{journey}-dark.png"],
            )
            self.assertNotIn("PRECONDITION journey", plan)
            if journey == "approvals":
                self.assertIn("target=seed:j1", plan,
                              "the approval plan must name the seed's j1 target")
        result = self.run_capture("--journey", "no-such-journey", "--scheme", "both",
                                  "--device", "iPhone 17e", "--dry-run")
        self.assertEqual(result.returncode, 2, result.stdout)
        self.assertIn("PRECONDITION journey", result.stdout)

    def test_approvals_flow_lands_on_the_seeded_approval_card(self):
        # The seed's `j1 targets` line names the conversation and the approval
        # record (scripts/journeys_seed.py:36). The flow must open that exact
        # deep link, wait for the card the push route addresses as
        # `card:approval:<record>`, and leave the card and composer on screen:
        # the capture photographs the waiting card, so nothing may decide it.
        flow_path = ROOT / "scripts/rn/flows/approvals.yaml"
        self.assertTrue(flow_path.exists(), "the approval card has no committed flow")
        steps = parse_flow(flow_path)
        self.assertIn(
            'openLink: "${EXP_URL}/--/thread/${CONVERSATION}?focus=${FOCUS}"',
            flow_path.read_text(),
        )
        card_waits = [
            (position, int(step["extendedWaitUntil"]["timeout"]))
            for position, step in enumerate(steps)
            if isinstance(step.get("extendedWaitUntil"), dict)
            and isinstance(step["extendedWaitUntil"].get("visible"), dict)
            and step["extendedWaitUntil"]["visible"].get("id")
            == "card:approval:${FOCUS}"
        ]
        self.assertTrue(
            card_waits,
            "approvals.yaml: the landing must wait for the named approval card "
            "by id, or the screenshot may catch the dock mid-reveal",
        )
        card_at, card_timeout = card_waits[0]
        self.assertGreaterEqual(
            card_timeout, 180000,
            "approvals.yaml: the card wait must stay at the landing's own bound; "
            "a shorter one fires while Expo Go reloads the deep link",
        )
        asserted = {
            step["assertVisible"].get("id")
            for step in steps[card_at:]
            if isinstance(step.get("assertVisible"), dict)
        }
        self.assertIn("approve:${FOCUS}", asserted,
                      "approvals.yaml: the seeded card must show its approve action")
        self.assertIn("deny:${FOCUS}", asserted,
                      "approvals.yaml: the seeded card must show its deny action")
        dismissals = [
            step["tapOn"].get("id") for step in steps[card_at:]
            if isinstance(step.get("tapOn"), dict)
            and step["tapOn"].get("id") in (
                "approve:${FOCUS}", "deny:${FOCUS}", "usage-close")
        ]
        self.assertEqual(dismissals, [],
                         "approvals.yaml: the capture must photograph the waiting "
                         "card, never decide or close it")
        self.assertEqual(
            [steps[-2].get("assertVisible", {}).get("id"),
             steps[-1].get("assertVisible", {}).get("id")],
            ["card:approval:${FOCUS}", "conversation:composer"],
            "approvals.yaml: end on the card and the composer, both still on screen",
        )

    def test_usage_flow_opens_the_sheet_with_real_rows(self):
        # The usage sheet must be photographed in its reading state, not its
        # empty one: open the seeded conversation, wait for its turn to settle,
        # open the sheet through the conversation's token pill, and assert a
        # real `usage-agent:` row is on screen before the screenshot.
        flow_path = ROOT / "scripts/rn/flows/usage.yaml"
        self.assertTrue(flow_path.exists(), "the usage sheet has no committed flow")
        steps = parse_flow(flow_path)
        reading_taps = [
            position for position, step in enumerate(steps)
            if isinstance(step.get("tapOn"), dict)
            and "[seed] reading" in str(step["tapOn"].get("text", "")).replace("\\", "")
        ]
        self.assertTrue(reading_taps,
                        "usage.yaml: open the seeded reading conversation")
        composer_waits = [
            position for position, step in enumerate(steps)
            if isinstance(step.get("extendedWaitUntil"), dict)
            and isinstance(step["extendedWaitUntil"].get("visible"), dict)
            and step["extendedWaitUntil"]["visible"].get("id") == "conversation:composer"
        ]
        self.assertTrue(composer_waits and reading_taps[0] < composer_waits[0],
                        "usage.yaml: wait for the composer after the conversation tap")
        usage_taps = [
            position for position, step in enumerate(steps)
            if isinstance(step.get("tapOn"), dict)
            and step["tapOn"].get("id") == "conversation:usage"
        ]
        self.assertTrue(usage_taps, "usage.yaml: open the sheet through conversation:usage")
        sheet_waits = [
            position for position, step in enumerate(steps)
            if isinstance(step.get("extendedWaitUntil"), dict)
            and isinstance(step["extendedWaitUntil"].get("visible"), dict)
            and step["extendedWaitUntil"]["visible"].get("id") == "provider-usage-screen"
        ]
        self.assertTrue(sheet_waits and usage_taps[0] < sheet_waits[0],
                        "usage.yaml: wait for the sheet after tapping the token pill")
        asserted = {
            step["assertVisible"].get("id")
            for step in steps[sheet_waits[0]:]
            if isinstance(step.get("assertVisible"), dict)
        }
        self.assertIn("usage-window-control", asserted,
                      "usage.yaml: the segmented window must be in the frame")
        self.assertTrue(
            any(isinstance(value, str) and re.fullmatch(r"usage-agent:.*", value)
                for value in asserted),
            "usage.yaml: assert a real usage-agent row (regex), or the capture "
            "may photograph the sheet's empty state",
        )
        closes = [
            step["tapOn"].get("id") for step in steps[sheet_waits[0]:]
            if isinstance(step.get("tapOn"), dict) and step["tapOn"].get("id") == "usage-close"
        ]
        self.assertEqual(closes, [], "usage.yaml: leave the sheet open — that is the shot")
        # The runner must name the seeded target for approvals, and each new
        # flow needs its own outer Maestro bound (the existing bound contract).
        bounds = dict(re.findall(
            r"^\s*(\S+)\) MAESTRO_LIMIT=(\d+) ;;$", RUNNER.read_text(), re.M))
        self.assertIn("approvals", bounds,
                      "the approval landing needs its own Maestro bound")
        self.assertIn("usage", bounds,
                      "the usage flow needs its own Maestro bound")

    def test_approvals_runner_reads_the_seeded_j1_target(self):
        # Like the thread-focus landing, the approvals link may only name ids
        # the seed printed. Threading the *approve* pair through TARGET_ENV is
        # what makes `${CONVERSATION}` and `${FOCUS}` real in the flow.
        seed = ('print("seeded")\n'
                'print("j1 targets approve conversation=task-9 focus=ap-2 deny '
                'conversation=task-7 focus=ap-3")\n')
        root, result, calls = self.runtime(journey="approvals", seed=seed)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        maestro = [args for name, args in calls if name == "maestro"]
        self.assertEqual(len(maestro), 2)
        for args in maestro:
            self.assertIn("CONVERSATION=task-9", args)
            self.assertIn("FOCUS=ap-2", args)
        self.assertEqual(
            sorted(p.name for p in (root / "rsi/state/shots/fixture/rn").glob("*.png")),
            ["390-approvals-dark.png", "390-approvals-light.png"],
        )
        self.assert_cleaned(root)

    def test_approvals_runner_refuses_a_seed_without_the_j1_line(self):
        root, result, calls = self.runtime(journey="approvals")
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("PRECONDITION seed", result.stderr)
        self.assertIn("j1 targets", result.stderr)
        self.assertFalse(any(name == "maestro" for name, _ in calls),
                         "a seed without the approve pair must not run a made-up link")
        self.assert_cleaned(root)

    def test_thread_focus_flow_opens_the_seeded_focus_link(self):
        flow_path = ROOT / "scripts/rn/flows/thread-focus.yaml"
        self.assertTrue(flow_path.exists(), "the push landing has no committed flow")
        steps = parse_flow(flow_path)
        links = [step["openLink"] for step in steps if isinstance(step.get("openLink"), str)]
        landing = next(
            (link for link in links
             if "?focus=" in link and "${FOCUS}" in link and "${CONVERSATION}" in link),
            None,
        )
        self.assertIsNotNone(
            landing,
            "the flow must open /thread/${CONVERSATION}?focus=${FOCUS} — the link "
            "a waiting-card push builds (mobile-rn/src/push/route.ts:170)",
        )
        landing_index = steps.index(next(step for step in steps
                                         if step.get("openLink") == landing))
        # The ask card is still mounted when the deep link lands, so the flow
        # must dismiss it before opening the link.
        self.assertTrue(
            ask_dismissals(steps, root_assertion(steps), landing_index),
            "thread-focus.yaml: the one-time ask must be dismissed before the "
            "deep link, or its modal swallows the landing",
        )
        self.assertTrue(
            any(isinstance(step.get("assertVisible"), dict)
                and step["assertVisible"].get("id") == "card:question:${FOCUS}"
                for step in steps[landing_index:]),
            "the flow must assert the named question card is on screen "
            "(the dock keys entries as question:<record-id>)",
        )
        # Maestro deducts the time since the last interaction from an
        # extendedWaitUntil timeout. The landing openLink is that interaction,
        # and Expo Go restarts the experience for the deep link (measured: 41s
        # from openLink to the first screen), so a 30s composer bound fails in
        # ~0.3s while the bundle is still loading.
        composer_waits = [
            int(step["extendedWaitUntil"]["timeout"])
            for step in steps[landing_index:]
            if isinstance(step.get("extendedWaitUntil"), dict)
            and isinstance(step["extendedWaitUntil"].get("visible"), dict)
            and step["extendedWaitUntil"]["visible"].get("id") == "conversation:composer"
        ]
        self.assertTrue(
            composer_waits and composer_waits[0] > 30000,
            "thread-focus.yaml: the composer wait after the landing must stay "
            "well past Expo Go's reload of the experience, or Maestro's "
            "interaction-adjusted timeout zeroes it before the first screen",
        )

    def test_thread_focus_runner_reads_the_seeded_target(self):
        seed = ('print("seeded")\n'
                'print("j15 target conversation=task-9 focus=q-2")\n')
        root, result, calls = self.runtime(journey="thread-focus", seed=seed)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        maestro = [args for name, args in calls if name == "maestro"]
        self.assertEqual(len(maestro), 2)
        for args in maestro:
            self.assertIn("CONVERSATION=task-9", args)
            self.assertIn("FOCUS=q-2", args)
        self.assertEqual(
            sorted(p.name for p in (root / "rsi/state/shots/fixture/rn").glob("*.png")),
            ["390-thread-focus-dark.png", "390-thread-focus-light.png"],
        )
        self.assert_cleaned(root)

    def test_thread_focus_runner_refuses_a_seed_without_the_target(self):
        root, result, calls = self.runtime(journey="thread-focus")
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("PRECONDITION seed", result.stderr)
        self.assertIn("j15 target", result.stderr)
        self.assertIn("seed.log", result.stderr)
        self.assertFalse(any(name == "maestro" for name, _ in calls),
                         "a seed without the fixture must not run a made-up link")
        self.assert_cleaned(root)

    def test_list_flow_expands_every_folded_project_before_the_screenshot(self):
        steps = list_flow_steps()
        expansions = {project: (index, when, commands)
                      for index, project, when, commands in project_expansions(steps)}
        self.assertEqual(set(expansions),
                         {"Project Alpha", "Project Beta", "Project Gamma"},
                         "the list flow must open Alpha, Beta and Gamma before the screenshot")
        for project, titles in (("Project Alpha", ("Morning planning",)),
                                ("Project Beta", ("Phone review",)),
                                ("Project Gamma", ("planning", "review"))):
            index, when, commands = expansions[project]
            condition = (when.get("notVisible") or "").replace("\\", "")
            for title in titles:
                self.assertIn(title, condition,
                              f"{project}: the guard must watch its child rows")
            waits = seen_text(commands, "extendedWaitUntil")
            self.assertTrue(
                any(all(title in wait for title in titles) for wait in waits),
                f"{project}: the expansion must wait for its child row, saw {waits}",
            )
            root = next(
                position for position, step in enumerate(steps)
                if isinstance(step.get("assertVisible"), dict)
                and step["assertVisible"].get("id") == "list-root"
            )
            self.assertGreater(index, root, f"{project}: expand only after the list is up")

    def test_list_flow_does_not_collapse_an_open_project(self):
        steps = list_flow_steps()
        expansions = project_expansions(steps)
        self.assertGreaterEqual(len(expansions), 2,
                                "the list flow must actually open the folded projects")
        for _, project, when, _ in expansions:
            condition = (when.get("notVisible") or "").replace("\\", "")
            self.assertTrue(condition,
                            f"{project}: an unconditional tap folds an open project back")
        unconditional = []

        def walk(entries, guarded):
            for step in entries:
                spec = step.get("runFlow")
                if isinstance(spec, dict):
                    walk(spec.get("commands") or [], guarded or bool(spec.get("when")))
                tap = step.get("tapOn")
                if isinstance(tap, str) and "Project " in tap and not guarded:
                    unconditional.append(tap)

        walk(steps, False)
        self.assertEqual(unconditional, [],
                         "a project header may only be tapped behind `when: notVisible`")

    def test_list_flow_runs_a_second_guarded_pass(self):
        expansions = project_expansions(list_flow_steps())
        counts = {}
        for _, project, when, _ in expansions:
            counts[project] = counts.get(project, 0) + 1
            condition = (when.get("notVisible") or "").replace("\\", "")
            self.assertTrue(condition,
                            f"{project}: every pass must stay behind a child-row guard")
        self.assertEqual(
            counts,
            {"Project Alpha": 2, "Project Beta": 2, "Project Gamma": 2},
            "the flow must expand every project twice: the second pass in the same "
            "app session is what proves an open project is not folded back",
        )

    def test_every_external_wait_is_bounded(self):
        source = RUNNER.read_text()
        seen = 0
        for line in source.splitlines():
            if line.lstrip().startswith("#"):
                continue
            if re.search(r"\b(curl|gh|maestro|npx|xcrun)\s|\bgit fetch\b", line):
                seen += 1
                self.assertTrue(
                    re.search(r"(?:^|\s)timeout\s|bounded_run|--max-time| -m |# bounds-ok: .{20,}", line),
                    line,
                )
        self.assertGreater(seen, 5, "the production capture path must exist")

    def test_each_flow_fits_its_journeys_maestro_bound(self):
        # The flow's own `timeout:` values are the real deadline, so their sum
        # must fit inside the runner's outer Maestro bound. Otherwise a slow
        # bundle is killed as `no verdict: command exceeded Ns` before the flow
        # can fail at the step whose bound it actually blew.
        bounds = dict(re.findall(
            r"^\s*(\S+)\) MAESTRO_LIMIT=(\d+) ;;$", RUNNER.read_text(), re.M))
        self.assertEqual(bounds.get("*"), "420", "list and thread keep the 420s bound")
        for journey in ("list", "thread", "thread-focus", "keyboard", "approvals", "usage", "run-settings"):
            total_ms = flow_timeouts_ms(parse_flow(ROOT / f"scripts/rn/flows/{journey}.yaml"))
            limit_ms = int(bounds.get(journey, bounds["*"])) * 1000
            self.assertLessEqual(
                total_ms, limit_ms,
                f"{journey}.yaml waits sum to {total_ms}ms, past its {limit_ms}ms "
                "Maestro bound; a slow run would die as `no verdict`",
            )
        self.assertGreaterEqual(int(bounds.get("thread-focus", "0")), 800,
                                "thread-focus needs its own bound past its 778s of waits")

    def test_output_files_are_named_by_width_journey_scheme(self):
        for device, width in DEVICES:
            for journey in ("list", "thread", "keyboard", "approvals", "usage", "run-settings"):
                files = re.findall(r"^output=(.+)$", self.plan(device, journey), re.M)
                expected = [f"{width}-{journey}-light.png", f"{width}-{journey}-dark.png"]
                if journey == "thread":
                    expected += [f"{width}-thread-running-light.png",
                                 f"{width}-thread-running-dark.png"]
                if journey == "run-settings":
                    expected = [f"{width}-run-settings-light.png",
                                f"{width}-run-settings-reading-light.png",
                                f"{width}-run-settings-dark.png",
                                f"{width}-run-settings-reading-dark.png"]
                self.assertEqual([Path(p).name for p in files], expected)
                self.assertTrue(all(f"rsi/state/shots/capture-test/rn/" in p for p in files))
        result = self.run_capture("--journey", "thread", "--scheme", "dark",
                                  "--device", "iPhone 17e", "--out", "/tmp/capture-custom", "--dry-run")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("output=/tmp/capture-custom/390-thread-dark.png", result.stdout)
        self.assertNotIn("-light.png", result.stdout)

    def test_check_job_is_listed_and_executed(self):
        env = dict(os.environ, RSI_CHECK_JOB_STUB='echo "EXECUTED $0"')
        env.pop("KIN_CHECK_SCOPE", None)
        result = subprocess.run(["bash", "scripts/check.sh", "--list"], cwd=ROOT,
                                env=env, capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("rn-capture", result.stdout.splitlines())
        result = subprocess.run(["bash", "scripts/check.sh"], cwd=ROOT, env=env,
                                capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertRegex(result.stdout, r"ok\s+rn-capture")


    def runtime(self, *, fail=False, memory=5000, swap=1000, dry=False, missing=None,
                boot_fail=False, foreign_slot=False, held_slot=False, journey="list",
                seed='print("seeded")\n', landscape=False,
                booted_udid="", omit_device="", lane_lock=False):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        for folder in ('scripts/rn/flows', 'mobile-rn/node_modules', 'bin',
                       'home/.expo/ios-simulator-app-cache/Expo-Go-58.0.7.tar.app'):
            (root / folder).mkdir(parents=True)
        if missing == 'modules':
            (root / 'mobile-rn/node_modules').rmdir()
        if missing == 'cache':
            (root / 'home/.expo/ios-simulator-app-cache/Expo-Go-58.0.7.tar.app').rmdir()
        shutil.copy(RUNNER, root / 'scripts/rn-capture.sh')
        shutil.copytree(ROOT / 'scripts/rn/flows', root / 'scripts/rn/flows', dirs_exist_ok=True)
        (root / 'scripts/journeys_seed.py').write_text(seed)
        dispatcher = root / 'bin/tool'
        dispatcher.write_text('#!' + sys.executable + '\n' + r"""
import json, os, pathlib, struct, sys, time
root = pathlib.Path(os.environ['FIXTURE_ROOT'])
name, args = pathlib.Path(sys.argv[0]).name, sys.argv[1:]
with (root/'calls').open('a') as log:
    log.write(json.dumps([name, args])+'\n')
if name == 'vm_stat':
    print('page size of 1048576 bytes\nPages free: '+os.environ['MEMORY']+
          '\nPages speculative: 0\nPages inactive: 0')
elif name == 'sysctl':
    print('vm.swapusage: free = '+os.environ['SWAP']+'M')
elif name == 'go':
    binary = pathlib.Path(args[args.index('-o')+1])
    binary.write_text('#!'+sys.executable+'\n'+
        'import os,pathlib,time\n'+
        'pathlib.Path(os.environ["KIN_STATE_DIR"],"token").write_text("test-master")\n'+
        'pathlib.Path(os.environ["FIXTURE_ROOT"],"daemon.pid").write_text(str(os.getpid()))\n'+
        'print("Authorization: Bearer test-master", flush=True)\n'+
        'time.sleep(120)\n')
    binary.chmod(0o755)
    # The reading agent the capture installs before this build is the only
    # proof of the fixture's tool history; keep the exact text and path it
    # exported (the seed reads the path's parent directory name).
    agent = os.environ.get('KIN_CLAUDE_BIN')
    if agent and pathlib.Path(agent).is_file():
        (root/'reading-agent.sh').write_text(pathlib.Path(agent).read_text())
        (root/'reading-agent-path.txt').write_text(agent)
elif name == 'curl':
    url = args[-1]
    running = '{"id":"test-reading","status":"running","tokens_in":42,"tokens_out":7}'
    if url.endswith('/api/tasks') or '/api/tasks/' in url:
        # The seeded task must stay inside the run's throwaway state; a task
        # created with the caller's cwd would write outside it.
        if '-d' in args:
            body = json.loads(args[args.index('-d')+1])
            assert body.get('cwd') == os.environ['KIN_STATE_DIR'], 'cwd is required inside temporary state'
        if (root/'follow-up').exists():
            print(running)
        else:
            print('{"id":"test-reading","status":"succeeded"}')
    elif url.endswith('/api/pairing/sessions'):
        print(json.dumps({"secret": "example-" + "code"}))
    elif url.endswith('/api/pairing/exchange'):
        print(json.dumps({"token": "node-token"}))
    elif url.endswith('/api/machines'):
        # The run-settings journey starts a Node catalogue so its rows are
        # switchable; without an agent here the harness refuses the run.
        print(json.dumps([{"id": "fixture-node", "agents": [
            {"id": "claude-code", "label": "Claude Code",
             "models": ["auto/fixture"], "permissionModes": ["yolo"]}]}]))
    elif url.endswith('/api/health'):
        sys.exit(0 if list(root.glob('daemon.pid')) else 22)
    else:
        sys.exit(0 if (root/'metro.pid').exists() else 22)
elif name == 'npx':
    (root/'metro.pid').write_text(str(os.getpid()))
    time.sleep(120)
elif name == 'xcrun':
    if args[:2] == ['simctl', 'boot']:
        # What this lane's lock dir named at the moment the device was booted:
        # the claim must exist while the capture drives it, not only after.
        lock = os.environ.get('RSI_LANE_LOCK', '')
        names = sorted(p.name for p in pathlib.Path(lock).glob('*')) if lock else []
        (root/'claims-at-boot.json').write_text(json.dumps(names))
        if os.environ['FOREIGN_SLOT'] == '1':
            sys.exit(75)
        (root/'sim-booted').touch()
        if os.environ['BOOT_FAIL'] == '1':
            sys.exit(124)
    if args[:3] == ['simctl', 'list', 'devices']:
        # The host's two allowed simulators, with stable UDIDs. A test boots
        # exactly one of them through FIXTURE_BOOTED_UDID; the default is an
        # empty booted list, so the other tests see the same quiet host they
        # always did.
        devices = [
            {'name': 'iPhone 17e', 'udid': '11111111-1111-1111-1111-111111111111',
             'state': 'Shutdown'},
            {'name': 'iPad Air 11-inch (M4)', 'udid': '22222222-2222-2222-2222-222222222222',
             'state': 'Shutdown'},
        ]
        booted = os.environ.get('FIXTURE_BOOTED_UDID', '')
        omit = os.environ.get('FIXTURE_OMIT_DEVICE', '')
        for device in devices:
            if device['udid'] == booted:
                device['state'] = 'Booted'
        devices = [d for d in devices if d['name'] != omit]
        if args[3] == 'booted':
            devices = [d for d in devices if d['state'] == 'Booted']
        print(json.dumps({'devices': {'com.apple.CoreSimulator.SimRuntime.iOS-27-2': devices}}))
    if args[:2] == ['simctl', 'io']:
        # A rotated tablet screenshot is 2360x1640; the phone stays portrait.
        width, height = ((2360, 1640) if os.environ.get('FIXTURE_LANDSCAPE') == '1'
                         else (1170, 2532))
        pathlib.Path(args[-1]).write_bytes(b'\x89PNG\r\n\x1a\n'+b'\0'*8+struct.pack('>II', width, height))
elif name == 'maestro':
    flow = pathlib.Path(args[-1])
    if flow.name == 'thread-follow-up.yaml':
        # The follow-up is sent from the app's own composer, so model the
        # daemon's running row here; the capture's poll and the running flows
        # read it back through curl. Keep the generated flow for the test.
        (root/'thread-follow-up.yaml').write_text(flow.read_text())
        (root/'follow-up').write_text(flow.read_text())
    elif flow.name == 'thread-running.yaml':
        # The running capture reuses the already-paired app; keep the generated
        # flow so a test can read the step the screenshot depends on.
        (root/'thread-running.yaml').write_text(flow.read_text())
    elif flow.name == 'run-settings-reading.yaml':
        # The reading frame closes the sheet and asserts the table; keep the
        # generated flow so the test can pin both steps.
        (root/'run-settings-reading.yaml').write_text(flow.read_text())
    elif flow.name == 'landscape.yaml':
        # The rotation flow is generated inside the build directory, which
        # cleanup deletes; keep it so a test can read what the capture rotated.
        (root/'landscape.yaml').write_text(flow.read_text())
    else:
        assert ('pairing=1&token=example-' + 'code') in os.environ['PAIR_URL']
    debug = pathlib.Path(args[args.index('--debug-output')+1])
    debug.mkdir(parents=True, exist_ok=True)
    if os.environ['FAIL_JOURNEY'] == '1':
        print(os.environ['PAIR_URL'])
        # Maestro's own failure artifacts: the hierarchy it matched against
        # (carrying the typed pairing link) and the shot it took.
        for step in range(25):
            step_file = debug/('step-%03d.json' % step)
            step_file.write_text('{"step":%d}' % step)
            os.utime(step_file, (1700000000 + step, 1700000000 + step))
        (debug/'hierarchy.xml').write_text(
            '<hierarchy><node text="' + os.environ['PAIR_URL'] + '"/></hierarchy>')
        (debug/'screen.png').write_bytes(b'\x89PNG\r\n\x1a\n' + b'\0'*8)
        sys.exit(9)
""")
        dispatcher.chmod(0o755)
        for tool in ('go', 'curl', 'java', 'vm_stat', 'sysctl', 'npx', 'xcrun', 'maestro'):
            (root/'bin'/tool).symlink_to(dispatcher)
        env = dict(os.environ, FIXTURE_ROOT=str(root), HOME=str(root/'home'),
                   PATH=str(root/'bin')+':'+os.environ['PATH'], JAVA_HOME=str(root),
                   FAIL_JOURNEY=str(int(fail)), MEMORY=str(memory), SWAP=str(swap),
                   BOOT_FAIL=str(int(boot_fail)), FOREIGN_SLOT=str(int(foreign_slot)),
                   FIXTURE_LANDSCAPE=str(int(landscape)),
                   FIXTURE_BOOTED_UDID=booted_udid, FIXTURE_OMIT_DEVICE=omit_device)
        env.pop('RSI_LANE_PID', None)
        env.pop('RSI_SIM_SLOT', None)
        env.pop('RSI_LANE_LOCK', None)
        if lane_lock:
            # A real lane lock dir: the capture names the UDID it drives here.
            lock = root/'lane-lock'
            lock.mkdir()
            env['RSI_LANE_LOCK'] = str(lock)
        if foreign_slot:
            slot = root/'foreign-slot'
            slot.mkdir()
            (slot/'pid').write_text('other-lane')
            env.update(RSI_LANE_PID='this-lane', RSI_SIM_SLOT=str(slot))
        if held_slot:
            # The real xcrun shim on PATH, with the slot held by another live
            # lane: the capture's boot must stop at the shim instead of booting
            # another lane's machine slot (RSI_SIM_SLOT_WAIT=1 keeps the wait
            # hermetic; the boot's own 45s bound is what reports "no verdict"
            # on a real host).
            holder = subprocess.Popen(['sleep', '30'])
            self.addCleanup(holder.kill)
            slot = root/'lane-slot'
            slot.mkdir()
            (slot/'pid').write_text(str(holder.pid))
            (slot/'lane').write_text('2')
            # The capture prepends $JAVA_HOME/bin to PATH after this; point it
            # at a dir with no xcrun so the shim stays the first match.
            env.update(RSI_LANE_PID=str(os.getpid()), RSI_SIM_SLOT=str(slot),
                       RSI_SIM_SLOT_WAIT='1', JAVA_HOME=str(root/'home'),
                       PATH=str(ROOT/'rsi/runtime/shim') + ':' + env['PATH'])
        args = ['/bin/bash', str(root/'scripts/rn-capture.sh'), '--slug', 'fixture',
                '--journey', journey, '--scheme', 'both',
                '--device', 'iPad Air 11-inch (M4)' if landscape else 'iPhone 17e']
        if landscape:
            args.append('--landscape')
        if dry:
            args.append('--dry-run')
        # A hermetic run spawns about 100 child processes, each waiting behind
        # the gate's parallel jobs; under load this fixture crossed a 20s bound
        # in eight gate logs on four items (2026-11-30 … 2026-12-04). 100
        # spawns x ~1s = 120s: still bounded, and 30x the 3.8s standalone
        # measurement (2026-12-04, load average 6.8).
        result = subprocess.run(args, cwd=root, env=env, capture_output=True, text=True, timeout=120)
        calls = [json.loads(line) for line in (root/'calls').read_text().splitlines()] if (root/'calls').exists() else []
        return root, result, calls

    def assert_cleaned(self, root):
        for pidfile in root.glob('*.pid'):
            pid = int(pidfile.read_text())
            with self.assertRaises(ProcessLookupError, msg=f'{pidfile.name} survived cleanup'):
                os.kill(pid, 0)

    def test_runtime_pairs_captures_and_cleans_owned_processes(self):
        root, result, calls = self.runtime()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        files = sorted((root/'rsi/state/shots/fixture/rn').glob('*.png'))
        self.assertEqual([p.name for p in files], ['390-list-dark.png', '390-list-light.png'])
        self.assertEqual(result.stdout.count('pixels=1170x2532'), 2)
        self.assertEqual(sum(name == 'maestro' for name, _ in calls), 2)
        self.assertEqual(sum(name == 'curl' and args[-1].endswith('/api/pairing/sessions')
                             for name, args in calls), 2)
        self.assertIn(['xcrun', ['simctl', 'shutdown', PHONE_UDID]], calls)
        self.assertNotIn('example-' + 'code', result.stdout + result.stderr)
        self.assert_cleaned(root)

    def test_reading_wrapper_keeps_the_seeds_fake_agent_directory(self):
        # journeys_seed.py:976 refuses every conversation fixture unless the
        # daemon's claude-code binary lives under a directory named
        # journeys_fake_agent. A wrapper in the build root leaves the list
        # journey without Project Alpha/Beta, so its flow fails before the
        # screenshot instead of photographing the seeded list.
        root, result, calls = self.runtime(journey="thread")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        path = Path((root/'reading-agent-path.txt').read_text())
        self.assertEqual(path.parent.name, 'journeys_fake_agent', path)

    def test_reading_fixture_puts_two_completed_tool_calls_before_the_answer(self):
        # The reading capture must photograph the collapsed tool group, not a
        # settled answer with no calls above it. The wrapper is generated by
        # the capture itself and the shared fake agent must stay untouched, so
        # the wrapper is executed here exactly as the daemon would run it.
        root, result, calls = self.runtime(journey="thread")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        agent = root/'reading-agent.sh'
        self.assertTrue(agent.is_file(), 'the capture must install its reading agent')
        real = root/'real-agent.sh'
        real.write_text('#!/bin/sh\nprintf "READING ANSWER\\n"\n')
        real.chmod(0o755)
        env = dict(os.environ, KIN_READING_REAL_AGENT=str(real))
        reading = subprocess.run(
            ['/bin/sh', str(agent), '-p', '[seed] reading', '--output-format', 'stream-json'],
            env=env, capture_output=True, text=True, timeout=10)
        self.assertEqual(reading.returncode, 0, reading.stdout + reading.stderr)
        lines = reading.stdout.splitlines()
        events = [json.loads(line) for line in lines if line.startswith('{')]
        uses = [block for event in events if event.get('type') == 'assistant'
                for block in event['message']['content'] if block.get('type') == 'tool_use']
        results = [block for event in events if event.get('type') == 'user'
                   for block in event['message']['content'] if block.get('type') == 'tool_result']
        self.assertEqual([block['id'] for block in uses],
                         ['toolu_seed_reading_1', 'toolu_seed_reading_2'])
        self.assertEqual([block['tool_use_id'] for block in results],
                         ['toolu_seed_reading_1', 'toolu_seed_reading_2'])
        self.assertTrue(all(block['is_error'] is False for block in results))
        answer_at = next(index for index, line in enumerate(lines) if 'READING ANSWER' in line)
        last_result_at = max(index for index, line in enumerate(lines)
                             if '"tool_result"' in line)
        self.assertLess(last_result_at, answer_at,
                        'the answer must arrive after both calls completed')
        # Every other prompt delegates untouched: no invented history.
        other = subprocess.run(['/bin/sh', str(agent), '-p', '[seed] hold'],
                               env=env, capture_output=True, text=True, timeout=10)
        self.assertEqual(other.returncode, 0, other.stdout + other.stderr)
        self.assertNotIn('tool_use', other.stdout)
        self.assertIn('READING ANSWER', other.stdout)

    def test_thread_capture_photographs_the_running_footer_after_a_follow_up(self):
        # The second changed state: the same conversation while a follow-up
        # turn is working. The engine keeps the finished turn's 42+7 tokens on
        # the row, so the footer paints a real count. The follow-up is typed
        # and sent through the app's own composer, never posted by the harness:
        # the screen sets its running flag from the send it made itself, so an
        # outside POST would stream the answer in and leave the footer
        # unpainted (measured 2026-12-03). The app is already on the
        # conversation, so the generated running flow only scrolls to the line.
        root, result, calls = self.runtime(journey="thread")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        shots = sorted(p.name for p in (root/'rsi/state/shots/fixture/rn').glob('*.png'))
        self.assertEqual(shots, ['390-thread-dark.png', '390-thread-light.png',
                                 '390-thread-running-dark.png',
                                 '390-thread-running-light.png'])
        flows = [Path(args[-1]).name for name, args in calls if name == 'maestro']
        self.assertEqual(flows, ['thread.yaml', 'thread.yaml',
                                 'thread-follow-up.yaml',
                                 'thread-running.yaml', 'thread-running.yaml'], calls)
        follow_up = (root/'thread-follow-up.yaml').read_text()
        self.assertIn('id: "conversation:composer"', follow_up)
        self.assertIn('inputText: "[seed] hold"', follow_up)
        self.assertIn('id: "conversation:send"', follow_up)
        # No prompt may be posted from the harness: the send has to be the
        # app's own, or the footer's running flag never turns on.
        self.assertEqual(
            [args for name, args in calls
             if name == 'curl' and args[-1].endswith('/prompt')], [], calls)
        follow_at = next(index for index, (name, args) in enumerate(calls)
                         if name == 'maestro'
                         and Path(args[-1]).name == 'thread-follow-up.yaml')
        polls = [index for index, (name, args) in enumerate(calls)
                 if name == 'curl' and args[-1].endswith('/api/tasks/test-reading')]
        self.assertTrue(any(index > follow_at for index in polls),
                        'the capture must confirm the running row before photographing it')
        running_flow = (root/'thread-running.yaml').read_text()
        self.assertIn('scrollUntilVisible', running_flow)
        self.assertIn('conversation:activity', running_flow)
        self.assert_cleaned(root)

    def test_each_appearance_is_a_clean_install(self):
        # A simulator that still carries a previous run's app opens it on that
        # run's stored session: the list route draws "对话列表读不出来" and the
        # pairing screen the flow waits for never appears (measured on a dirty
        # iPad Air 11-inch (M4), 2026-12-02). A second pairing on the same
        # install also hangs in the app's exchange ("connecting this device"
        # never clears, measured on an erased iPhone 17e). Both appearances —
        # including the first — must boot from a freshly erased device and
        # reinstall Expo Go instead of re-pairing the app the first appearance
        # left behind.
        root, result, calls = self.runtime()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        erases = [index for index, (name, args) in enumerate(calls)
                  if name == 'xcrun' and args[:2] == ['simctl', 'erase']]
        boots = [index for index, (name, args) in enumerate(calls)
                 if name == 'xcrun' and args[:2] == ['simctl', 'boot']]
        maestros = [index for index, (name, _) in enumerate(calls) if name == 'maestro']
        self.assertEqual(len(erases), 2, calls)
        self.assertEqual(len(boots), 2, calls)
        self.assertEqual(len(maestros), 2, calls)
        for erase, boot in zip(erases, boots):
            self.assertLess(erase, boot, calls)
        # The second appearance shuts the first install down before erasing it.
        erase = erases[1]
        self.assertEqual(calls[erase - 1][1][:2], ['simctl', 'shutdown'], calls)
        self.assertLess(maestros[0], erase)
        self.assertLess(erase, maestros[1])
        self.assertTrue(
            any(name == 'xcrun' and args[:2] == ['simctl', 'install']
                for name, args in calls[erase:]),
            f'the erased appearance must reinstall Expo Go: {calls}',
        )
        # Expo Go's floating dev button covers the header's new-conversation
        # square, so each appearance seeds the preference before its launch.
        dev_buttons = [index for index, (name, args) in enumerate(calls)
                       if name == 'xcrun'
                       and args[:3] == ['simctl', 'spawn', PHONE_UDID]
                       and args[3:5] == ['defaults', 'write']
                       and args[5:7] == ['host.exp.Exponent', 'EXDevMenuShowFloatingActionButton']
                       and args[-2:] == ['-bool', 'false']]
        launches = [index for index, (name, args) in enumerate(calls)
                    if name == 'xcrun' and args[:2] == ['simctl', 'launch']]
        self.assertEqual(len(dev_buttons), 2, calls)
        self.assertEqual(len(launches), 2, calls)
        for button, launch in zip(dev_buttons, launches):
            self.assertLess(button, launch)

    def test_failed_journey_preserves_a_redacted_diagnostic_bundle(self):
        # A timeout is exactly when the evidence matters, and cleanup used to
        # delete the one directory holding it. A failed run keeps a bounded
        # bundle under the output directory: the logs, the seed tail and the
        # hierarchy Maestro failed on — with every pairing secret redacted.
        root, result, calls = self.runtime(fail=True)
        self.assertNotEqual(result.returncode, 0)
        dest = root/'rsi/state/shots/fixture/rn/diagnostics'
        self.assertTrue(dest.is_dir(), result.stdout + result.stderr)
        names = sorted(path.name for path in dest.iterdir())
        for name in ('daemon.log', 'metro.log', 'maestro.log', 'seed.log',
                     'failure.txt', 'maestro-hierarchy.xml', 'maestro-screen.png'):
            self.assertIn(name, names)
        texts = {path.name: path.read_text(errors='replace')
                 for path in dest.iterdir() if path.suffix != '.png'}
        for name, text in texts.items():
            self.assertNotIn('example-' + 'code', text, name)
            self.assertNotIn('test-master', text, name)
        self.assertIn('maestro-step-024.json', names)
        self.assertNotIn('maestro-step-000.json', names)
        self.assertIn('token=<redacted>', texts['maestro.log'])
        self.assertIn('token=<redacted>', texts['maestro-hierarchy.xml'])
        self.assertIn('Bearer <redacted>', texts['daemon.log'])
        self.assertIn('status=1', texts['failure.txt'])
        self.assertIn('Maestro journey', texts['failure.txt'])

    def test_successful_journey_leaves_no_diagnostic_bundle(self):
        root, result, calls = self.runtime()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse((root/'rsi/state/shots/fixture/rn/diagnostics').exists())

    def test_failed_journey_redacts_secrets_and_cleans_processes(self):
        root, result, calls = self.runtime(fail=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('FAIL: Maestro journey', result.stderr)
        self.assertIn('token=<redacted>', result.stderr)
        self.assertNotIn('example-' + 'code', result.stdout + result.stderr)
        self.assertFalse(any('screenshot' in args for _, args in calls))
        self.assert_cleaned(root)

    def test_memory_floor_refuses_before_build(self):
        for memory, swap in ((4095, 1000), (5000, 511)):
            root, result, calls = self.runtime(memory=memory, swap=swap)
            self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
            self.assertIn(f'memory_available_mib={memory} swap_free_mib={swap}.00', result.stderr)
            self.assertFalse(any(name == 'go' for name, _ in calls))
            self.assert_cleaned(root)

    def test_partial_simulator_boot_is_cleaned(self):
        root, result, calls = self.runtime(boot_fail=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue((root/'sim-booted').exists())
        self.assertIn('no verdict:', result.stderr)
        self.assertIn(['xcrun', ['simctl', 'shutdown', PHONE_UDID]], calls)
        self.assert_cleaned(root)

    def test_foreign_simulator_slot_is_left_alone(self):
        root, result, calls = self.runtime(foreign_slot=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((root/'sim-booted').exists())
        self.assertFalse(any(name == 'xcrun' and args[:2] == ['simctl', 'shutdown'] for name, args in calls))
        self.assert_cleaned(root)

    def test_a_held_lane_slot_stops_the_capture_at_the_real_shim(self):
        # Parallel capture has a limit the fixture above does not model: a
        # second lane's boot waits on the machine-wide slot in
        # rsi/runtime/shim/xcrun, and the capture's 45s boot bound turns that
        # wait into "no verdict". This runs the capture through the real shim
        # with a live lane holding the slot: the fake xcrun never sees a boot,
        # but the erase of this run's own UDID already went through the shim.
        root, result, calls = self.runtime(held_slot=True)
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('sim slot busy: lane 2 holds the simulator', result.stderr)
        self.assertFalse([args for name, args in calls
                          if name == 'xcrun' and args[:2] == ['simctl', 'boot']], calls)
        self.assertIn(['xcrun', ['simctl', 'erase', PHONE_UDID]], calls)
        self.assertFalse([args for name, args in calls if TABLET_UDID in args], calls)
        self.assert_cleaned(root)

    def test_a_foreign_booted_device_is_left_alone_and_the_capture_still_runs(self):
        # AGENTS §29: replay the path that used to fail — another lane's tablet
        # is booted while this phone capture starts. The old "any device is
        # booted" refusal exited 2 here, so this is red before the fix. The run
        # must proceed and never touch the foreign UDID.
        root, result, calls = self.runtime(booted_udid=TABLET_UDID)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(sorted(p.name for p in
                                (root/'rsi/state/shots/fixture/rn').glob('*.png')),
                         ['390-list-dark.png', '390-list-light.png'])
        foreign = [args for name, args in calls
                   if name == 'xcrun' and TABLET_UDID in args]
        self.assertEqual(foreign, [], f'the foreign device was touched: {calls}')
        # Every device-targeting call names this capture's own device.
        targets = [args[2] for name, args in calls
                   if name == 'xcrun' and args[:1] == ['simctl']
                   and args[1] not in ('list',)]
        self.assertTrue(targets, calls)
        self.assertEqual(set(targets), {PHONE_UDID}, calls)
        # Maestro is a device target too: with no --device it drives whichever
        # simulator is `booted` — here the other lane's tablet.
        self._assert_maestro_device(calls, PHONE_UDID)

    def _assert_maestro_device(self, calls, udid):
        maestros = [args for name, args in calls if name == 'maestro']
        self.assertTrue(maestros, calls)
        for args in maestros:
            self.assertIn('--device', args, args)
            self.assertEqual(args[args.index('--device') + 1], udid, args)
        return {Path(args[-1]).name for args in maestros}

    def test_every_maestro_call_runs_on_the_captures_own_device(self):
        # Four Maestro call sites drive the simulator: the journey per
        # appearance, the tablet rotation, the composer follow-up and the
        # running-footer scroll. Each must name the UDID resolved for this run.
        _, result, calls = self.runtime(journey="thread")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        flows = self._assert_maestro_device(calls, PHONE_UDID)
        self.assertLessEqual({'thread-follow-up.yaml', 'thread-running.yaml'}, flows, calls)
        _, lresult, lcalls = self.runtime(journey="thread", landscape=True)
        self.assertEqual(lresult.returncode, 0, lresult.stdout + lresult.stderr)
        lflows = self._assert_maestro_device(lcalls, TABLET_UDID)
        self.assertIn('landscape.yaml', lflows, lcalls)

    def test_the_capture_claims_its_device_in_the_lane_lock_only_while_it_runs(self):
        # lane_release_host protects a live lane's simulator by the sim.<udid>
        # name in that lane's lock dir. The capture must name its device before
        # booting it and remove the name when the run ends, or a lane ending
        # either shuts down a device still being driven or leaves an abandoned
        # one up.
        root, result, calls = self.runtime(lane_lock=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(json.loads((root/'claims-at-boot.json').read_text()),
                         ['sim.' + PHONE_UDID])
        self.assertEqual(list((root/'lane-lock').glob('sim.*')), [],
                         'the claim outlived the capture')

    def test_every_simctl_call_after_boot_names_its_own_device_not_booted(self):
        # The literal `booted` targets whichever simulator happens to be up,
        # which may be another lane's. Every simctl call that acts on a device
        # must carry the resolved UDID instead; only `list devices booted -j`
        # may use the word, as a listing selector.
        root, result, calls = self.runtime()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        acting = [args for name, args in calls
                  if name == 'xcrun' and args[:1] == ['simctl'] and args[1] != 'list']
        self.assertTrue(acting, calls)
        for args in acting:
            self.assertNotIn('booted', args,
                             f'simctl {args[1]} still targets the literal booted device: {args}')
            self.assertIn(PHONE_UDID, args, f'simctl {args[1]} does not name its device: {args}')

    def test_the_capture_refuses_only_when_its_own_device_is_already_booted(self):
        # A real conflict is still refused: erasing, installing over and
        # shutting down a device another lane is using would trample it. The
        # refusal must happen before this run claims ownership, so nothing is
        # erased or shut down and the daemon/Metro teardown still runs.
        root, result, calls = self.runtime(booted_udid=PHONE_UDID)
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn(f'PRECONDITION simulator: {PHONE} ({PHONE_UDID}) is already booted',
                      result.stdout + result.stderr)
        acting = [args for name, args in calls
                  if name == 'xcrun' and args[:1] == ['simctl'] and args[1] != 'list']
        self.assertEqual([args for args in acting if args[1] in ('erase', 'shutdown')], [],
                         calls)
        self.assertEqual([args for args in acting if args[1] in ('install', 'launch')], [],
                         calls)
        self.assert_cleaned(root)

    def test_the_device_name_is_resolved_to_its_udid_before_the_foreign_check(self):
        # The available list (both devices, distinct UDIDs) is read before the
        # booted list, and the run that follows drives the named device's
        # UDID — never the tablet that happens to be booted alongside it.
        root, result, calls = self.runtime(booted_udid=TABLET_UDID)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        available = [index for index, (name, args) in enumerate(calls)
                     if name == 'xcrun' and args[:4] == ['simctl', 'list', 'devices', 'available']]
        booted = [index for index, (name, args) in enumerate(calls)
                  if name == 'xcrun' and args[:4] == ['simctl', 'list', 'devices', 'booted']]
        boots = [index for index, (name, args) in enumerate(calls)
                 if name == 'xcrun' and args[:2] == ['simctl', 'boot']]
        self.assertTrue(available, calls)
        self.assertTrue(booted, calls)
        self.assertTrue(boots, calls)
        self.assertLess(available[0], booted[0], calls)
        self.assertLess(booted[0], boots[0], calls)
        # The name, not the booted tablet's UDID, chose the target.
        boot_targets = [args[2] for name, args in calls
                        if name == 'xcrun' and args[:2] == ['simctl', 'boot']]
        self.assertTrue(boot_targets, calls)
        self.assertEqual(set(boot_targets), {PHONE_UDID}, calls)
        # A device missing from `list devices available` is a precondition,
        # never a fallback to the name or to `booted`.
        _, absent, absent_calls = self.runtime(omit_device=PHONE)
        self.assertEqual(absent.returncode, 2, absent.stdout + absent.stderr)
        self.assertIn('PRECONDITION simulator:', absent.stdout + absent.stderr)
        self.assertFalse([args for name, args in absent_calls
                          if name == 'xcrun' and args[:2] in (['simctl', 'boot'],
                                                              ['simctl', 'erase'])], absent_calls)
        self.assert_cleaned(root)

    def test_capture_job_runs_suite_and_propagates_failure(self):
        source = (ROOT/'scripts/check.sh').read_text()
        body = re.search(r'^job_rn_capture\(\) \{\n.*?^\}', source, re.M|re.S)
        self.assertIsNotNone(body)
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root/'scripts').mkdir()
            (root/'scripts/rn-capture.test.py').write_text('print("CAPTURE_JOB_EXECUTED")\nraise SystemExit(7)\n')
            result = subprocess.run(['/bin/bash', '-c', body[0]+'\njob_rn_capture'], cwd=root,
                                    text=True, capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 7, result.stdout + result.stderr)
        self.assertIn('CAPTURE_JOB_EXECUTED', result.stdout)

    def test_missing_dependencies_refuse_without_installing(self):
        for missing, message in (('modules', 'node_modules'), ('cache', 'expo-cache')):
            _, result, calls = self.runtime(missing=missing)
            self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
            self.assertIn('PRECONDITION ' + message, result.stderr)
            self.assertEqual(calls, [])

    def test_dry_run_boots_nothing(self):
        _, result, calls = self.runtime(dry=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(calls, [])


class SoakDeviceTests(unittest.TestCase):
    """The soak resolves and claims its own device, like the capture.

    The runner's device block is one shell function, so it can be executed
    here without a daemon, Metro or a simulator: the function is extracted
    from the runner unchanged and run against a fake xcrun — the same shape
    rsi/runtime/tests/test-sim-slot.sh uses for lane_release_host.
    """

    def soak_resolve(self, *, booted):
        match = re.search(r"^soak_resolve_device\(\) \{\n.*?^\}\n",
                          SOAK_RUNNER.read_text(), re.M | re.S)
        if match is None:
            self.fail('scripts/rn/soak.sh has no soak_resolve_device')
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        (root/'bin').mkdir()
        lock = root/'lane-lock'
        lock.mkdir()
        xcrun = root/'bin/xcrun'
        xcrun.write_text((
            '#!/bin/bash\n'
            'if [ "$1 $2 $3" = "simctl list devices" ]; then\n'
            '  if [ "$4" = available ]; then\n'
            '    printf \'%s\\n\' \'{"devices":{"r":['
            '{"name":"iPhone 17e","udid":"@PHONE@","state":"Shutdown"},'
            '{"name":"iPad Air 11-inch (M4)","udid":"@TABLET@","state":"Shutdown"}]}}\'\n'
            '  else\n'
            '    printf \'%s\\n\' \'{"devices":{"r":[{"udid":"@BOOTED@","state":"Booted"}]}}\'\n'
            '  fi\n'
            'fi\n'
            'exit 0\n'
        ).replace('@PHONE@', PHONE_UDID)
         .replace('@TABLET@', TABLET_UDID)
         .replace('@BOOTED@', booted))
        xcrun.chmod(0o755)
        program = '\n'.join([
            'bounded_run() { local limit="$1"; shift; "$@"; }',
            'precondition() { printf "PRECONDITION %s\\n" "$*" >&2; exit 2; }',
            match.group(0),
            'soak_resolve_device',
            'printf "UDID=%s\\nCLAIM=%s\\n" "$SOAK_UDID" "$SIM_CLAIM"',
        ])
        env = dict(os.environ, PATH=str(root/'bin') + ':' + os.environ['PATH'],
                   DEVICE=PHONE, RSI_LANE_LOCK=str(lock))
        env.pop('RSI_LANE_PID', None)
        env.pop('RSI_SIM_SLOT', None)
        result = subprocess.run(['/bin/bash', '-c', program], cwd=root, env=env,
                                text=True, capture_output=True, timeout=30)
        return lock, result

    def test_the_soak_resolves_its_device_to_a_udid_and_claims_it(self):
        # A foreign tablet is booted: the soak proceeds, drives the phone's
        # UDID and names it in the lane lock while it owns the device.
        lock, result = self.soak_resolve(booted=TABLET_UDID)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('UDID=' + PHONE_UDID, result.stdout)
        self.assertIn('CLAIM=' + str(lock/('sim.' + PHONE_UDID)), result.stdout)
        self.assertTrue((lock/('sim.' + PHONE_UDID)).is_file())

    def test_the_soak_refuses_only_when_its_own_device_is_booted(self):
        # A real conflict is still refused before the soak claims anything.
        lock, result = self.soak_resolve(booted=PHONE_UDID)
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn(f'PRECONDITION simulator: {PHONE} ({PHONE_UDID}) is already booted',
                      result.stdout + result.stderr)
        self.assertEqual(list(lock.glob('sim.*')), [])


if __name__ == "__main__":
    unittest.main()
