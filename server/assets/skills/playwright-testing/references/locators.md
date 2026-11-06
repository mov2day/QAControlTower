# Playwright locator choice

| Target | Prefer | Example |
| --- | --- | --- |
| Button, link, heading, checkbox | `getByRole` + name | `page.getByRole('button', { name: 'Remove' })` |
| Form field with a label | `getByLabel` | `page.getByLabel('Email')` |
| Field without a label | `getByPlaceholder` | `page.getByPlaceholder('Search')` |
| Static text | `getByText` (exact when short) | `page.getByText('Order confirmed')` |
| Repeated or unlabeled widget | `getByTestId` (`data-testid`) | `page.getByTestId('cart-row')` |
| Inside a list row | chain from the row | `row.getByRole('button', { name: 'Remove' })` |

Scope with `locator.filter({ hasText })` instead of indexing (`.nth(2)`). Use `.first()` only when order is genuinely irrelevant.

Reporter config that the Tower ingests:

```ts
reporter: [['list'], ['json', { outputFile: 'test-results/results.json' }]],
```
