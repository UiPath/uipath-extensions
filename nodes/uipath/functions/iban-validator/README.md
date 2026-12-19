# IBAN Validator

A Maestro community node that checks an International Bank Account Number (IBAN).

The node does these checks offline:

- The format: two letters, two digits, then 11 to 30 letters or digits.
- The length for the country, from the SWIFT IBAN registry.
- The mod-97 check digits (ISO 13616).

The node does not check that the bank account exists.

## Input

| Name | Type | Description |
| --- | --- | --- |
| `iban` | string | The IBAN to check. Spaces and lowercase letters are accepted. |

## Output

| Name | Type | Description |
| --- | --- | --- |
| `valid` | boolean | True when all the checks pass. |
| `iban` | string | The IBAN in uppercase with no spaces. |
| `formatted` | string | The IBAN in groups of four characters. |
| `countryCode` | string | The first two characters of the IBAN. |
| `reason` | string | `format`, `length` or `checksum` when the IBAN is not valid. Empty when valid. |

## Test

```bash
npm install
npm test
```
