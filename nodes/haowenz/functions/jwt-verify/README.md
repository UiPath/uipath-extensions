# JWT Verify

Checks that a JSON Web Token is genuine and still valid, and returns its claims.

## Operation

`jwtVerify` checks the signature, then `exp`, `nbf`, and, when you pass them, `iss` and `aud`.

| Input | Meaning |
| --- | --- |
| `token` | The JWT, without a `Bearer ` prefix. |
| `algorithm` | The one algorithm you accept: RS, PS or ES with 256, 384 or 512. |
| `key` | PEM public key or certificate of the issuer. An RSA key needs 2048 bits or more. |
| `issuer`, `audience` | Optional. Empty means not checked. |
| `clockToleranceSeconds` | Optional, 0 to 600. Default 0. |

A bad token does not fail the job. It returns `valid: false`, a `reason`, and no claims. The reasons are `malformed`, `algorithm_mismatch`, `bad_signature`, `expired`, `not_yet_valid`, `wrong_issuer` and `wrong_audience`.

A valid token returns `header` and `claims` as objects, so a flow can read `claims.sub`. `claimsText` holds the claims exactly as signed. Use it for whole numbers above 9007199254740991, which the object rounds.

A wrong key setup fails the job with `INVALID_KEY`.

A token without `exp` never expires. Set `issuer` and `audience` when you use the result to allow access.

## Credentials

The node needs no credential and calls no outside host. The key is a public key, so it is safe in the job input.

HS256, HS384 and HS512 are not supported. Their key is a shared secret, and anyone who can read the job would see it.

## License

Apache-2.0. See [LICENSE](LICENSE).
