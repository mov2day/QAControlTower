# Hard-to-automate widgets

| Widget | Approach |
| --- | --- |
| Server-side data grid (sort, filter, page) | Assert the request (`waitForRequest` with the query string) and the first row's content, not only that rows exist. Wait for the grid's loading state to clear. |
| Filter builder | Build the filter through its own UI once in a component object, then assert the result count against the API for the same filter. |
| Drag and drop | `source.dragTo(target)`; if the library needs pointer steps use `hover`, `mouse.down`, `mouse.move(x, y, { steps: 10 })`, `mouse.up`. Assert the persisted order after reload. |
| File upload / CSV import | `locator.setInputFiles({ name, mimeType, buffer })` with a generated file; assert the import summary and the rows it created, including a bad-row case. |
| File download | `const [download] = await Promise.all([page.waitForEvent('download'), click])`; assert name and content. |
| Async jobs (reports, exports) | `await expect.poll(async () => (await request.get(statusUrl)).json().then(j => j.status), { timeout: 30_000 }).toBe('done')`. |
| Live updates (SSE, WebSocket, map) | Seed the change through the API, then assert the UI reflects it with a web-first assertion; use `page.routeWebSocket` or `route` to feed a known event when the source is external. |
| Timers, expiry, relative dates | `await page.clock.install({ time })` then `page.clock.fastForward('30:00')`. |
| Conflict or concurrent edit | Two contexts: edit in both, save in one, then assert the other shows the conflict dialog and no data was lost. |
| Slow or failing backend | `page.route('**/api/**', route => route.fulfill({ status: 500 }))` or delay with `await new Promise(r => setTimeout(r, 2000))` before `route.continue()`; assert the error and retry states. |
| Canvas or chart | Assert the data behind it (API or accessible table), not pixels; use `toHaveScreenshot` only with a fixed viewport and a committed baseline. |

Accessibility: scan each state, not only first load, with a shared fixture using `@axe-core/playwright` when it is a dependency, and keyboard-only paths with `page.keyboard.press`. Snapshot structure with `toMatchAriaSnapshot` for stable regions.
