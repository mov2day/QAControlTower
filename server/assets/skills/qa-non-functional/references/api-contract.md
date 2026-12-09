# API contract checks

A contract check proves the shape of a request and response, so that a consumer and a provider cannot drift apart unnoticed.

## Where the contract comes from
In order of preference: an OpenAPI or JSON Schema file in the repository, the provider's published documentation, existing passing tests. If none exists, the plan must say the expectations are inferred from current behaviour and need a person to confirm them.

## What to assert for each endpoint
| Aspect | Check |
| --- | --- |
| Status | The exact code for success and for each defined error |
| Required fields | Present, with the right type |
| Formats | Ids, dates (ISO 8601 with zone), money (decimal places, currency), emails, enums |
| Optional fields | Absent or null as documented; never a different type |
| Arrays | Shape of every element; behaviour when empty |
| Headers | `Content-Type`, caching, pagination and rate-limit headers the client relies on |
| Errors | One consistent body shape with a machine-readable code and a human message |
| Unknown fields | New undocumented fields are reported; they are a finding even when clients tolerate them |

## Cases beyond the happy path
- Pagination: first page, last page, beyond the last page, page size limits.
- Filtering and sorting: an unknown filter, an invalid value, a stable order for equal keys.
- Idempotency: repeating a `PUT` or `DELETE`, or a `POST` with the same idempotency key, has no second effect.
- Concurrency: an update with a stale version or ETag returns 409 or 412.
- Content negotiation: an unsupported `Content-Type` or `Accept` returns 415 or 406.
- Backward compatibility: fields a known consumer uses are still present with the same type.

## Examples
Karate, with one schema reused across scenarios:

```gherkin
* def userSchema = { id: '#uuid', email: '#regex .+@.+', role: '#? _ == "admin" || _ == "member"', createdAt: '#string', nickname: '##string' }
Given path 'users', id
When method get
Then status 200
And match response == userSchema
```

Playwright API test with a schema validator the project already uses:

```ts
const response = await request.get(`/api/users/${id}`)
expect(response.status()).toBe(200)
expect(validateUser(await response.json())).toBe(true)
```

## Mocks and stubs
When a UI or consumer test stubs an API, the stubbed body must satisfy the same schema as the real one. Keep the stub data next to the schema and validate it in a test, so a provider change breaks a test instead of production.

## Reporting
State which contract source was used, which endpoints and status codes are covered, and which are not.
