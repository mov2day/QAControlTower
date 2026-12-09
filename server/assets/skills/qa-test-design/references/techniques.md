# Test design techniques: worked examples

## Equivalence classes
Rule: a discount code is 6 to 10 letters or digits, not expired.

| Class | Example | Expected |
| --- | --- | --- |
| Valid | `SAVE2024` | Discount applied |
| Too short | `AB1` | Rejected, format message |
| Too long | `ABCDEFGHIJK` | Rejected, format message |
| Illegal characters | `SAVE-20!` | Rejected, format message |
| Well formed but unknown | `ZZZZZZ` | Rejected, not found message |
| Well formed but expired | `OLD2020` | Rejected, expired message |

One test per class is enough. Two tests from the same class find the same defect.

## Boundary values
Rule: quantity must be 1 to 99.

Test 0, 1, 2 and 98, 99, 100. Defects cluster at the limits (`<` written for `<=`), so the middle of the range needs one value at most. For each limit decide and assert which side is valid.

Also apply to: text length, list size (0, 1, many, page size, page size + 1), dates (last day of month, 29 February), money (0.00, 0.01, rounding at half a cent).

## Decision table
Rule: free shipping when the order is over 50 and the customer is a member, or when a free-shipping coupon is used.

| | R1 | R2 | R3 | R4 |
| --- | --- | --- | --- | --- |
| Order over 50 | Y | Y | N | - |
| Member | Y | N | - | - |
| Coupon | N | N | N | Y |
| **Free shipping** | Y | N | N | Y |

One scenario per rule. A dash means the condition does not matter for that rule. Check that the rules cover every combination and that no two rules conflict; a gap in the table is usually a gap in the requirement, so raise it as a question.

## State transitions
Order: `created -> paid -> shipped -> delivered`, with `cancelled` reachable from `created` and `paid`.

- Cover every valid transition once.
- Cover the invalid transitions that would hurt: cancel after shipped, pay twice, ship an unpaid order. Assert the rejection and that the state did not change.
- Cover what must be true in each state (a paid order has a payment record).

## Pairwise
Browser (3) x role (3) x locale (4) x payment method (3) is 108 combinations. Most defects need only two factors to interact, so a pairwise set of about 12 covers every pair. Use it for configuration and compatibility, not for business rules that depend on a specific combination: those belong in a decision table.

## Error guessing
After the systematic techniques, add the cases experience suggests: double submit, expired session in the middle of a flow, the back button after payment, pasted text with spaces, a second tab, a slow or failing dependency. Tie each to a risk, or leave it out.
