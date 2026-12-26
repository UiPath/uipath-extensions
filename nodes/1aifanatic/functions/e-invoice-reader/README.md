# E-Invoice Reader

Use `readEInvoice` to turn a structured e-invoice into fields a flow can use. It reads the two XML syntaxes of the European standard EN 16931:

- UBL 2.1 `Invoice` and `CreditNote`, as used by Peppol BIS Billing 3.0 and XRechnung UBL
- UN/CEFACT CII `CrossIndustryInvoice`, as used by XRechnung CII and the XML inside a Factur-X or ZUGFeRD PDF

It returns one flat shape for both, so a flow can route the invoice without knowing which syntax arrived. It also checks that the invoice's totals and VAT add up, so a flow can send an invoice that does not add up to a person instead of posting it.

This JavaScript function runs as a Maestro job. It makes no network requests of its own and calls no model. With `file`, it reads the attachment from Orchestrator.

## Example

Give the XML as text in `xml`, or give the attachment in `file`, for example the attachment of an incoming email.

```json
{
  "xml": "<?xml version=\"1.0\" encoding=\"UTF-8\"?><rsm:CrossIndustryInvoice ..."
}
```

The result for the XRechnung CII sample in [`fixtures/cii-invoice.json`](fixtures/cii-invoice.json), shortened:

```json
{
  "syntax": "CII",
  "documentType": "INVOICE",
  "customizationId": "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0",
  "invoiceNumber": "RE-2026-1187",
  "issueDate": "2026-12-05",
  "dueDate": "2027-01-04",
  "currency": "EUR",
  "buyerReference": "04011000-12345-34",
  "purchaseOrderReference": "BEST-2026-55",
  "seller": {
    "name": "Adatum Beratung GmbH",
    "vatId": "DE987654321",
    "legalId": "HRB 12345",
    "countryCode": "DE"
  },
  "paymentAccounts": [{ "accountId": "DE89370400440532013000", "bic": "" }],
  "lines": [
    {
      "id": "1",
      "name": "Consulting day",
      "quantity": 3,
      "unitCode": "DAY",
      "unitPrice": 200,
      "netAmount": 600,
      "vatCategory": "S",
      "vatRate": 19
    }
  ],
  "totals": {
    "lineTotal": 650,
    "taxExclusive": 660,
    "taxTotal": 119.4,
    "taxInclusive": 779.4,
    "prepaid": 100,
    "payable": 679.4
  },
  "checksPassed": true,
  "failedChecks": []
}
```

A typical accounts payable flow reads the invoice, matches `purchaseOrderReference` and `totals.payable` against the purchase order, and sends the invoice to a person when `checksPassed` is false.

## Inputs

Give exactly one of these two.

- `xml` is the invoice XML as text, up to 20,000,000 characters.
- `file` is a job attachment that holds the XML, up to 20 MiB. The file must be UTF-8, which Peppol and XRechnung require.

The reader also finds the invoice inside a Peppol Standard Business Document envelope.

## Outputs

Text fields are empty strings, and number fields are `null`, when the invoice leaves them out. Each field names its EN 16931 business term, such as BT-115 for the amount due, in its schema description.

- `syntax` is `UBL` or `CII`, and `documentType` is `INVOICE` or `CREDIT_NOTE`. A CII document is a credit note when its type code is 381 or 396.
- `customizationId` says which format the invoice claims to follow, such as Peppol BIS Billing 3.0 or XRechnung.
- `seller` and `buyer` hold the name, VAT ID, legal registration ID and country code. The name is the registered name, or the trading name when there is no registered name.
- `paymentAccounts` lists the accounts to pay into, usually IBANs, with the BIC when the invoice gives one.
- `lines` and `vatBreakdown` hold the invoice lines and the VAT totals by category and rate.
- `totals` holds the document totals, from the sum of line amounts to the amount due.
- `checksPassed` is true when every check below passed, and `failedChecks` lists the ones that failed.

Dates are `YYYY-MM-DD`. A CII date in a format other than 102 is returned as written.

## Checks

The reader runs these EN 16931 rules. It adds amounts as exact decimals, so a check never fails on floating-point rounding.

| Rule     | Check                                                                                                                         |
| -------- | ----------------------------------------------------------------------------------------------------------------------------- |
| BR-01    | The specification identifier (BT-24) is present.                                                                              |
| BR-02    | The invoice number (BT-1) is present.                                                                                         |
| BR-03    | The issue date (BT-2) is present.                                                                                             |
| BR-04    | The invoice type code (BT-3) is present.                                                                                      |
| BR-05    | The currency code (BT-5) is present.                                                                                          |
| BR-06    | The seller name (BT-27) is present.                                                                                           |
| BR-07    | The buyer name (BT-44) is present.                                                                                            |
| BR-09    | The seller country code (BT-40) is present.                                                                                   |
| BR-11    | The buyer country code (BT-55) is present.                                                                                    |
| BR-12    | The sum of line net amounts (BT-106) is present.                                                                              |
| BR-13    | The total without VAT (BT-109) is present.                                                                                    |
| BR-14    | The total with VAT (BT-112) is present.                                                                                       |
| BR-15    | The amount due (BT-115) is present.                                                                                           |
| BR-16    | The invoice has at least one line.                                                                                            |
| BR-CO-10 | BT-106 equals the sum of the line net amounts.                                                                                |
| BR-CO-11 | The document allowance total (BT-107) equals the sum of the document allowances.                                              |
| BR-CO-12 | The document charge total (BT-108) equals the sum of the document charges.                                                    |
| BR-CO-13 | BT-109 equals BT-106 minus BT-107 plus BT-108.                                                                                |
| BR-CO-14 | The total VAT (BT-110), when present, equals the sum of the VAT category amounts.                                             |
| BR-CO-15 | BT-112 equals BT-109 plus BT-110.                                                                                             |
| BR-CO-16 | BT-115 equals BT-112 minus the paid amount (BT-113) plus the rounding amount (BT-114).                                        |
| BR-CO-17 | Each VAT category amount equals its taxable amount times its rate, rounded to cents. Any rounding to the nearest cent passes. |

A missing allowance total, charge total, paid amount or rounding amount counts as zero.

These checks are a subset of EN 16931. They do not check code lists, VAT category rules, Peppol or XRechnung rules, or the XML schema. Where you need a full validation, run an official validator as well. `checksPassed` true means the invoice adds up, not that it is compliant.

## Limits and safety

- The XML reader refuses a DOCTYPE and any entity it does not know, so an invoice cannot expand entities or point at a local file.
- It refuses XML nested deeper than 256 levels or with more than 3,000,000 elements.
- It reads elements by namespace, not by prefix, so an invoice that declares `cbc` as some other namespace does not pass as UBL.
- It does not read a PDF. For Factur-X and ZUGFeRD, extract the embedded XML first.
- It does not decode embedded attachments, such as a PDF copy of the invoice in a UBL `AdditionalDocumentReference`.

## Errors

| Code               | Cause                                                                                                            |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `INVALID_INPUT`    | Neither or both of `xml` and `file` were given.                                                                  |
| `FILE_READ_FAILED` | The attachment could not be read from Orchestrator.                                                              |
| `FILE_TOO_LARGE`   | The attachment is larger than 20 MiB.                                                                            |
| `NOT_UTF8`         | The attachment is UTF-16, is not valid UTF-8, or declares another encoding.                                      |
| `INVALID_XML`      | The XML is malformed, has a DOCTYPE, or uses an entity that XML does not define.                                 |
| `XML_TOO_LARGE`    | The XML nests deeper than 256 levels, has more than 3,000,000 elements, or declares more than 10,000 namespaces. |
| `NOT_AN_INVOICE`   | The XML is not a UBL Invoice, a UBL CreditNote or a CII CrossIndustryInvoice.                                    |
| `INVALID_NUMBER`   | An amount, quantity or rate is not a decimal number, such as `975,00`.                                           |

## License

[Apache License 2.0](LICENSE). The XML reader in `functions/_xml.ts` is adapted from the `uipath/docx-to-markdown` node in this repository, which uses the same license.
