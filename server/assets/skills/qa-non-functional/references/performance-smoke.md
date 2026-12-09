# Performance smoke assertions

A smoke assertion catches a large regression on a critical action. It is not a load test and says nothing about capacity.

## Choosing what to measure
- Only the actions where slowness costs users or money: sign-in, search, add to cart, checkout, the main API calls behind them.
- Measure the application: the response time of the request, or the time from the action to the visible result. Do not measure test setup, navigation to the starting point or the runner.

## Setting the budget
- Take it from a stated requirement or service level when one exists, and cite it.
- Otherwise use a generous multiple of what the test environment normally shows (for example three times the usual value) and say that it is a regression guard, not a target.
- A budget so tight that it fails on a busy shared environment creates a flaky test. Prefer too loose to too tight.

## Examples
Playwright, timing one API response:

```ts
const [response] = await Promise.all([
  page.waitForResponse((r) => r.url().includes('/api/search') && r.request().method() === 'GET'),
  page.getByRole('button', { name: 'Search' }).click(),
])
const timing = response.request().timing()
expect(timing.responseEnd - timing.requestStart).toBeLessThan(2000)
```

Karate:

```gherkin
When method get
Then status 200
And assert responseTime < 2000
```

## Rules
- One measurement per action per run. Do not loop to build an average, and do not send parallel requests to create load.
- If the budget fails, report the measured value and the budget. Do not retry until it passes.
- A single slow result on a shared environment is evidence, not proof: classify it as unclassified unless it repeats or the cause is visible.
- Payload size, number of requests and obvious waste (the same call made five times for one page) are worth reporting as findings alongside the timing.

## Out of scope
Load, stress, soak and capacity testing, and profiling. When the risk calls for them, record that as a recommendation.
