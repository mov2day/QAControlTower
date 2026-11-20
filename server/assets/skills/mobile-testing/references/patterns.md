# Mobile test patterns

Read the section you need. Follow what the repository already does when it differs.

## What mobile adds to the risk list
Consider these for every journey and include the ones the risk justifies:

| Area | Cases |
| --- | --- |
| Lifecycle | Send the app to the background and return; kill and relaunch in the middle of a flow; return after the session expired |
| Interruptions | Incoming notification, permission dialog, system alert, rotation |
| Network | Offline at launch, connection lost during a request, slow network, back online and retry |
| Permissions | Allowed, denied, denied permanently, changed later in Settings |
| Deep links | Opened when signed in, when signed out, and with an invalid id |
| Device | Small and large screen, larger text setting, dark mode, oldest supported OS version |
| Input | Keyboard covering the field, autofill, paste, emoji, right-to-left text |
| Data | First launch with no data, upgrade from the previous version with existing data |

State the device matrix in the plan: platform, OS versions and screen sizes, and why those.

## Stable selectors
Ask for an accessibility id or `testID` on the element instead of working around its absence. In order:
1. Accessibility id (`~checkout-button`, `id: checkout-button`).
2. Visible text, when it is unique and not translated per run.
3. Platform locator (`-ios predicate string`, `-android uiautomator`).
4. XPath as a last resort, never by index.

## Maestro
```yaml
appId: com.example.shop
tags: [smoke]
env:
  EMAIL: ${EMAIL}
---
- launchApp:
    clearState: true
- tapOn:
    id: 'email-field'
- inputText: ${EMAIL}
- tapOn: 'Continue'
- extendedWaitUntil:
    visible:
      id: 'home-screen'
    timeout: 15000
- assertVisible:
    id: 'cart-badge'
    text: '0'
```

- Every flow ends with an assertion on the outcome, not on a tap.
- Assert something that is not also on the previous screen.
- Reuse sign-in with `runFlow: common/login.yaml`. Use `runFlow` with `when:` for optional dialogs.
- Permissions: `launchApp` with `permissions: { notifications: deny }` to test the denied path deliberately.
- Offline: `setAirplaneMode: enabled`, assert the offline state, then disable it and assert recovery (Android emulators).
- Deep links: `openLink: shop://orders/123`.
- No `waitForAnimationToEnd` chains or repeated taps to "make it work": wait for the element that proves the screen is ready.

## Appium (WebdriverIO)
```ts
const checkout = await $('~checkout-button')
await checkout.waitForDisplayed({ timeout: 10000 })
await checkout.click()
await expect($('~order-confirmation')).toBeDisplayed()
await expect($('~order-total')).toHaveText('21.60')
```

- Capabilities live in the config: `platformName`, `appium:automationName` (`UiAutomator2` or `XCUITest`), `appium:deviceName`, `appium:platformVersion`, `appium:app`.
- Background and return: `await driver.background(5)`. Relaunch: `terminateApp` then `activateApp`.
- Permission dialogs: handle them explicitly in the test; use `appium:autoGrantPermissions` (Android) or `appium:autoAcceptAlerts` (iOS) only when the permission is not what the test is about.
- Hybrid apps: switch context to the webview before using web locators, and back afterwards.
- Gestures: `mobile: swipeGesture` / `mobile: scrollGesture` (Android) and `mobile: swipe` / `mobile: scroll` (iOS), or W3C actions on an element. Never raw screen coordinates.
- Choose `appium:noReset` and `appium:fullReset` deliberately and say which in the plan.

## Flaky patterns specific to mobile
| Signal | Cause | Fix |
| --- | --- | --- |
| Element not found right after navigation | Screen transition still running | Wait for an element of the new screen |
| Tap has no effect | Keyboard or an overlay covers the element | Hide the keyboard, wait for the overlay to go |
| Passes on one OS version only | Different system dialog or layout | State the matrix; handle the dialog per platform |
| First test of a run fails | App install or first launch is slow | Wait for the launch screen; treat a boot failure as environment |
| Stale element | View was redrawn | Look the element up again after the action |
| Fails after another test | State left from the previous test | Clear state at the start of each test |

## Evidence
Keep a screenshot at the point of failure and the device log when the setup provides it. Report the platform, device and OS version with every result: a pass on one is not a pass on the others.
