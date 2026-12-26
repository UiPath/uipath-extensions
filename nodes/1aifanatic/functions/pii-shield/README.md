# PII Shield

Use `shieldText` to keep personal data away from an agent, a model or a log. The `mask` operation replaces each value with a token such as `[CARD_1]`. The flow keeps the token map, sends only the masked text on, and later calls `restore` to put the values back where people need them.

This JavaScript function runs as a Maestro job. It follows fixed rules, calls no model and makes no network requests, so the same text always gives the same result.

## Example

Mask a customer message before an agent reads it.

```json
{
  "operation": "mask",
  "text": "My card 4111 1111 1111 1111 was charged twice. Call me on +1 415 555 0100."
}
```

The agent gets only the masked text. Keep `tokens` in a flow variable.

```json
{
  "operation": "mask",
  "text": "My card [CARD_1] was charged twice. Call me on [PHONE_1].",
  "findings": [
    { "type": "CARD", "start": 8, "end": 27, "replacement": "[CARD_1]" },
    { "type": "PHONE", "start": 58, "end": 73, "replacement": "[PHONE_1]" }
  ],
  "tokens": {
    "[CARD_1]": "4111 1111 1111 1111",
    "[PHONE_1]": "+1 415 555 0100"
  },
  "unknownTokens": []
}
```

Restore the agent's case note for the bank's staff.

```json
{
  "operation": "restore",
  "text": "Refund the duplicate charge on [CARD_1] and call [PHONE_1].",
  "tokens": {
    "[CARD_1]": "4111 1111 1111 1111",
    "[PHONE_1]": "+1 415 555 0100"
  }
}
```

The result has `text` set to `Refund the duplicate charge on 4111 1111 1111 1111 and call +1 415 555 0100.` A token that the map does not hold, such as one the agent made up, stays in the text and is listed in `unknownTokens`.

## What it finds

| Type             | Rule                                                                                                                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `EMAIL`          | An address with a local part, `@` and a domain that ends in a top-level domain.                                                                                                                                    |
| `IBAN`           | Capital letters and digits, in one piece or in groups of four, 15 to 34 characters, that pass the ISO 13616 mod 97 check.                                                                                          |
| `CARD`           | 13 to 19 digits, in one group or in groups split by single spaces or hyphens, with a Visa, Mastercard, American Express, Diners Club, Discover, JCB or UnionPay prefix, that pass the Luhn check.                  |
| `US_SSN`         | `123-45-6789` or `123 45 6789`, or nine digits after a label such as `SSN`, `SSN is` or `social security number`. Numbers the SSA never issues are skipped: area 000, 666 or 900 to 999, group 00 and serial 0000. |
| `ACCOUNT_NUMBER` | 6 to 17 digits after a label such as `account`, `acct`, `a/c` or `account is`. 4 to 17 digits after `account number`, `account no.`, `account #` or `account ending in`.                                           |
| `PHONE`          | A number that [libphonenumber-js](https://www.npmjs.com/package/libphonenumber-js) reads as valid. A number without `+` and a country code is read for `defaultCountry`, which is `US` when left empty.            |

Where two findings overlap, the type higher in the table wins. An email address that holds digits stays one email, not a phone number.

## Inputs

- `operation` is `mask` or `restore`.
- `text` holds up to 100,000 characters.
- `mode`, for mask only, is `token` (the default) or `mask`. `token` replaces each value with a token and returns the `tokens` map. The same text gets the same token every time it appears. A value written two ways, such as `123-45-6789` and `123 45 6789`, gets two tokens, so restore puts each back as it was written. `mask` hides each value in place, and it cannot be restored:
  - A number of eight digits or more keeps its last four digits, as in `**** **** **** 1111` and `***-**-6789`. A shorter number is hidden completely.
  - An IBAN keeps its country code and its last four characters.
  - An email address keeps its first character and its domain, as in `j*******@example.com`.
- `types`, for mask only, lists the types to find. Leave it empty to find all of them.
- `defaultCountry`, for mask only, is a two-letter country code such as `GB`, used for phone numbers.
- `tokens`, for restore only, is the map that mask returned.

Every optional input also accepts `null`, which counts as not set.

When the input text already holds something shaped like a token, such as `[CARD_1]`, mask numbers its own tokens past it and lists it in `tokens` with itself as the value. Restore then leaves it as it was and does not report it in `unknownTokens`. If that token came from an earlier mask, restore with the newer map first and then with the older one.

## Keep the token map private

The `tokens` map holds the original values. Store it in a flow variable. Do not pass it to the agent, write it to a log or put it in a ticket. `findings` holds only types, positions and replacements, so it is safe to log.

## What it does not catch

The shield is a set of rules, so it misses what its rules do not describe. Some examples:

- names and street addresses
- numbers written in words, or split across lines
- IBANs in lowercase
- card numbers broken by other characters, such as dots
- national ID numbers other than the US SSN
- account numbers without a label in front of them, or with four or five digits after `account` alone

Add a person or a second check, such as `uipath/guard-text`, where a miss matters. Running the shield first means guard-text's model never sees the values that the shield found.

## Errors

| Code                | Cause                                                                              |
| ------------------- | ---------------------------------------------------------------------------------- |
| `INVALID_OPERATION` | `operation` is not `mask` or `restore`.                                            |
| `INVALID_TEXT`      | `text` is not a string or is longer than 100,000 characters.                       |
| `INVALID_MODE`      | `mode` is not `token` or `mask`.                                                   |
| `INVALID_TYPES`     | `types` is not a list of the types in the table above.                             |
| `INVALID_COUNTRY`   | `defaultCountry` is not a supported two-letter country code.                       |
| `INVALID_TOKENS`    | `tokens` is missing for restore, or is not an object of up to 100,000 text values. |

## License

[Apache License 2.0](LICENSE). It depends on libphonenumber-js, which is MIT licensed.
