# Karate patterns for thorough API tests

Read the section you need. Follow what the repository already does when it differs.

## One schema per resource
Keep the schema in a JSON file and reuse it, so a contract change is made in one place:

```gherkin
Background:
  * url baseUrl
  * def userSchema = read('classpath:schemas/user.json')

Scenario: returns a user by id
  Given path 'users', userId
  When method get
  Then status 200
  And match response == userSchema

Scenario: lists users
  Given path 'users'
  When method get
  Then status 200
  And match each response.items == userSchema
```

Markers: `#string`, `#number`, `#boolean`, `#array`, `#object`, `#uuid`, `#null`, `#notnull`, `#present`, `#notpresent`, `#regex <pattern>`, `#[3]` (array of three), `#[] #string` (array of strings), `##string` (optional or null), `#? _ > 0` (predicate).

## Authentication
Get the token once per run and share it:

```gherkin
# auth.feature
@ignore
Feature: token
  Scenario:
    Given url authUrl
    And path 'oauth/token'
    And form field grant_type = 'client_credentials'
    And form field client_id = clientId
    And form field client_secret = clientSecret
    When method post
    Then status 200
    * def token = response.access_token
```

```javascript
// karate-config.js
var auth = karate.callSingle('classpath:helpers/auth.feature', config)
karate.configure('headers', { Authorization: 'Bearer ' + auth.token })
```

Secrets come from environment variables or system properties read in `karate-config.js`, never from a feature file.

## Data the test owns
Create what the scenario needs and remove it afterwards:

```gherkin
Scenario: deletes an order
  * def created = call read('classpath:helpers/create-order.feature') { sku: 'MUG-1' }
  Given path 'orders', created.response.id
  When method delete
  Then status 204
  Given path 'orders', created.response.id
  When method get
  Then status 404
```

Use unique values (`java.util.UUID.randomUUID() + ''`) for names and emails so parallel runs never collide. Clean up with `configure afterScenario` when a failed scenario would leave data behind.

## Data-driven negatives
```gherkin
Scenario Outline: rejects an invalid quantity: <quantity>
  Given path 'cart', 'items'
  And request { sku: 'MUG-1', quantity: <quantity> }
  When method post
  Then status 422
  And match response == { code: 'invalid_quantity', message: '#string' }

  Examples:
    | quantity |
    | 0        |
    | -1       |
    | 100      |
    | 'two'    |
```

## Negative and permission cases for every endpoint
- 401 without a token: `* configure headers = null` in that scenario, then assert the status and that the body carries no data.
- 403 or 404 for another user's record. Create both users in the test and assert the record did not change.
- 400 or 422 for missing and malformed fields; 404 for an unknown id; 409 for a conflict.
- Assert the error body shape, not only the status.

## Verifying a write
After `POST`, `PUT`, `PATCH` or `DELETE`, read the resource back with `GET` and match it. A 200 or 201 alone does not prove the change was stored.

## Eventually consistent endpoints
```gherkin
* configure retry = { count: 10, interval: 1000 }
Given path 'reports', reportId
And retry until response.status == 'ready'
When method get
Then status 200
```

Never use `java.lang.Thread.sleep`.

## Response time guard
`And assert responseTime < 2000` on critical endpoints, with a generous budget stated in the plan.

## Reading a failure
- The report shows the failing step and a path-by-path diff (`$.items[0].price | expected: 12.0, actual: 12`). Read the first mismatch.
- `match` is strict about types: `'12'` is not `12`. Decide which is right from the contract; do not change the marker to `#present` to get a pass.
- A failure in `Background` or `karate-config.js` fails every scenario: report it once as one cause.

## Tags and selection
`@smoke` for the few checks that prove the service is up, `@regression` for the rest, `@ignore` for helper features. The run command selects with `-Dkarate.options="--tags @smoke"` only when the policy allows that exact command.
