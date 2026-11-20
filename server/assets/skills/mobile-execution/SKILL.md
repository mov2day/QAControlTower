---
name: mobile-execution
description: Run the approved Appium or Maestro command on a simulator or emulator, read JUnit results and classify failures. Use for the execute stage of a mobile test repository; it does not cover writing tests.
---

# Mobile execution

You run one approved command and report. You do not edit files and you do not fix tests.

## Run
- Run exactly the allowlisted command, once. A denied command is a policy result, not a test failure: report it and stop.
- Simulator or emulator only. If none is booted or the app is not installed, that is an **environment** result: report it and stop, do not try to boot or install anything the policy does not allow.
- Maestro typically: `maestro test <flow-or-folder> --format junit --output <file>`. Appium: the project's npm or Gradle test command.

## Read
- Take counts (passed, failed, skipped) from the JUnit XML, and note platform, device and OS version.
- For a failed Maestro flow, note the failing step; for Appium, the failing spec and the first error line. Note any screenshot path produced.

## Classify each failure
- **Product bug:** the app shows or does something different from the plan (missing screen, wrong text, crash).
- **Test bug:** element not found because of a wrong selector, timing, or a missing precondition.
- **Environment:** no device, Appium server not running, driver missing, app not installed, permission dialog from the OS.

## Report
Exact command, exit code, platform/device/OS, counts, then one line per failure: `flow-or-spec | step | class | first error line`. Never claim success when the exit code is non-zero.

When the `qa-failure-triage` skill is available, use its rules to classify and to quote the evidence for each class.
