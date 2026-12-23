# JWT Verify

Checks that a JSON Web Token is genuine and still valid, and returns its claims.

## Operation

`jwtVerify` checks the signature, then `exp`, `nbf`, and, when you pass them, `iss` and `aud`.

| Input | Meaning |
| --- | --- |
| `token` | The JWT, without a `Bearer ` prefix. |
| `algorithm` | The one algorithm you accept: HS, RS, PS or ES with 256, 384 or 512. |
| `key` | Shared secret for HS, or a PEM public key or certificate for RS, PS and ES. |
| `issuer`, `audience` | Optional. Empty means not checked. |
| `clockToleranceSeconds` | Optional, 0 to 600. Default 0. |

A bad token does not fail the job. It returns `valid: false`, a `reason`, and no claims. The reasons are `malformed`, `algorithm_mismatch`, `bad_signature`, `expired`, `not_yet_valid`, `wrong_issuer` and `wrong_audience`.

A wrong key setup fails the job with `INVALID_KEY`.

A token without `exp` never expires. Set `issuer` and `audience` when you use the result to allow access.

## Credentials

The node calls no outside host. An HS `key` is a secret and is passed as a plain input, so it can appear in job details. Prefer an RS, PS or ES token, where the key is public.

## License

Apache-2.0. See [LICENSE](LICENSE).
