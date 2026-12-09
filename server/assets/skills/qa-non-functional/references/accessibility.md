# Accessibility checks in a test suite

Target: WCAG 2.1 level AA for the pages and states the feature adds or changes.

## What automation can and cannot show
An automated scan finds roughly a third of accessibility problems (missing names, contrast, invalid ARIA, missing labels). It cannot judge whether a name makes sense, whether focus order is logical or whether a screen reader user can finish the task. Report scan results as "no automated violations", never as "accessible".

## Scan
- Use the tool already in the project. With Playwright that is usually `@axe-core/playwright`:

```ts
import AxeBuilder from '@axe-core/playwright'

const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()
expect(results.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))).toEqual([])
```

- Scan each meaningful state, not only the first load: with the dialog open, with validation errors shown, with the menu expanded.
- Do not disable a rule to get a pass. If a violation is accepted, it is a person's decision: list it as an open item.
- If the project has no scanning tool, propose one in the plan. Do not add the dependency unasked.

## Keyboard scenarios
| Check | Oracle |
| --- | --- |
| Complete the main flow with the keyboard only | The same end state as with the mouse |
| Focus order | The focused element after each Tab is the next one a sighted user would expect |
| Focus visibility | The focused element is the active element and is visible (not hidden, not off screen) |
| Dialog | Focus moves into it on open, stays inside on Tab, returns to the trigger on close; Escape closes it |
| Custom controls | Operable with Enter and Space, and arrow keys where the pattern requires them |

## Names, roles and states
- Every interactive element is found by role and accessible name. Assert the name, not only the presence.
- Form fields have a programmatic label. Required and invalid states are exposed (`aria-required`, `aria-invalid`).
- Error messages are associated with their field and announced (a live region or focus moved to the error summary).
- Images that carry meaning have a text alternative; decorative ones are hidden from assistive technology.
- Headings follow a logical order and each page has one main landmark.

## Mobile
- Elements have an accessibility label (`accessibilityLabel`, `contentDescription`); this is also the most stable selector.
- Touch targets are at least 44 by 44 points (iOS) or 48 by 48 dp (Android).
- The screen works with larger text settings and in both orientations where the app supports them.

## Reporting
For each violation: the rule id, the element, the page state, the impact and the WCAG criterion. Group repeated violations of one component into one finding.
