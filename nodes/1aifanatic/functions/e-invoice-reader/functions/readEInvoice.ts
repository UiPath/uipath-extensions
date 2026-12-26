import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";
import { readAttachment } from "../maestro/connection.ts";
import { readInvoice } from "./_invoice.ts";

const MAX_BYTES = 20 * 1024 * 1024;

function fail(message: string, errorCode: string): never {
  throw new FunctionError(message, { errorCode });
}

function decodeFile(bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_BYTES) {
    fail("The file is larger than 20 MiB.", "FILE_TOO_LARGE");
  }
  if (
    (bytes[0] === 0xff && bytes[1] === 0xfe) ||
    (bytes[0] === 0xfe && bytes[1] === 0xff)
  ) {
    fail("The file is UTF-16. Send it as UTF-8.", "NOT_UTF8");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail("The file is not UTF-8 text.", "NOT_UTF8");
  }
  const declared = /^\s*<\?xml[^>]*\bencoding\s*=\s*["']([^"']*)["']/.exec(
    text,
  )?.[1];
  if (declared && !/^utf-?8$/i.test(declared)) {
    fail(
      `The file declares the encoding ${declared.slice(0, 40)}. Send it as UTF-8.`,
      "NOT_UTF8",
    );
  }
  return text;
}

export default defineFunction({
  name: "readEInvoice",
  description:
    "Read a UBL or CII e-invoice or credit note (Peppol BIS, XRechnung, Factur-X XML and other EN 16931 formats) into one flat shape, and check that its totals add up.",
  input: {
    type: "object",
    properties: {
      xml: {
        type: "string",
        maxLength: 20000000,
        description:
          "The invoice XML as text. Give xml or file, not both. Leave empty when you give file.",
      },
      file: {
        type: "object",
        "x-uipath-resource-kind": "JobAttachment",
        properties: {
          ID: { type: "string", description: "ID of the uploaded job file." },
          FullName: { type: "string", description: "File display name." },
          MimeType: {
            type: "string",
            description: "Media type of the attached file.",
          },
        },
        required: ["ID"],
        additionalProperties: false,
        description:
          "The invoice XML as a job attachment, such as an email attachment, up to 20 MiB of UTF-8. Give xml or file, not both.",
      },
    },
    required: [],
    anyOf: [{ required: ["xml"] }, { required: ["file"] }],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      syntax: {
        type: "string",
        enum: ["UBL", "CII"],
        description: "The XML syntax of the invoice.",
      },
      documentType: {
        type: "string",
        enum: ["INVOICE", "CREDIT_NOTE"],
        description:
          "CREDIT_NOTE for a UBL CreditNote or a CII document with type code 381 or 396. INVOICE otherwise.",
      },
      customizationId: {
        type: "string",
        description:
          "BT-24 specification identifier, which names the format, such as Peppol BIS Billing 3.0 or XRechnung.",
      },
      profileId: {
        type: "string",
        description: "BT-23 business process. Empty when missing.",
      },
      invoiceNumber: { type: "string", description: "BT-1 invoice number." },
      issueDate: {
        type: "string",
        description: "BT-2 issue date, as YYYY-MM-DD.",
      },
      dueDate: {
        type: "string",
        description:
          "BT-9 payment due date, as YYYY-MM-DD. Empty when missing.",
      },
      typeCode: {
        type: "string",
        description:
          "BT-3 type code from UNTDID 1001, such as 380 for an invoice or 381 for a credit note.",
      },
      currency: { type: "string", description: "BT-5 currency code." },
      buyerReference: {
        type: "string",
        description:
          "BT-10 buyer reference, often the buyer's cost center or a Leitweg-ID. Empty when missing.",
      },
      purchaseOrderReference: {
        type: "string",
        description: "BT-13 purchase order number. Empty when missing.",
      },
      seller: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description:
              "Registered name, or the trading name when there is none. Empty when missing.",
          },
          vatId: {
            type: "string",
            description: "VAT identifier. Empty when missing.",
          },
          legalId: {
            type: "string",
            description: "Legal registration identifier. Empty when missing.",
          },
          countryCode: {
            type: "string",
            description:
              "Country code of the postal address. Empty when missing.",
          },
        },
        required: ["name", "vatId", "legalId", "countryCode"],
        additionalProperties: false,
        description: "The seller (BG-4).",
      },
      buyer: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description:
              "Registered name, or the trading name when there is none. Empty when missing.",
          },
          vatId: {
            type: "string",
            description: "VAT identifier. Empty when missing.",
          },
          legalId: {
            type: "string",
            description: "Legal registration identifier. Empty when missing.",
          },
          countryCode: {
            type: "string",
            description:
              "Country code of the postal address. Empty when missing.",
          },
        },
        required: ["name", "vatId", "legalId", "countryCode"],
        additionalProperties: false,
        description: "The buyer (BG-7).",
      },
      paymentAccounts: {
        type: "array",
        description: "Accounts to pay into (BG-17), in document order.",
        items: {
          type: "object",
          properties: {
            accountId: {
              type: "string",
              description: "BT-84 account identifier, usually an IBAN.",
            },
            bic: {
              type: "string",
              description: "BT-86 BIC of the bank. Empty when missing.",
            },
          },
          required: ["accountId", "bic"],
          additionalProperties: false,
        },
      },
      lines: {
        type: "array",
        description: "Invoice lines (BG-25), in document order.",
        items: {
          type: "object",
          properties: {
            id: { type: "string", description: "BT-126 line identifier." },
            name: { type: "string", description: "BT-153 item name." },
            quantity: {
              anyOf: [{ type: "number" }, { type: "null" }],
              description: "BT-129 quantity.",
            },
            unitCode: {
              type: "string",
              description: "BT-130 unit of measure code, such as C62 or HUR.",
            },
            unitPrice: {
              anyOf: [{ type: "number" }, { type: "null" }],
              description: "BT-146 net price of one unit.",
            },
            netAmount: {
              anyOf: [{ type: "number" }, { type: "null" }],
              description: "BT-131 line net amount.",
            },
            vatCategory: {
              type: "string",
              description: "BT-151 VAT category code, such as S, Z, E or AE.",
            },
            vatRate: {
              anyOf: [{ type: "number" }, { type: "null" }],
              description: "BT-152 VAT rate in percent.",
            },
          },
          required: [
            "id",
            "name",
            "quantity",
            "unitCode",
            "unitPrice",
            "netAmount",
            "vatCategory",
            "vatRate",
          ],
          additionalProperties: false,
        },
      },
      vatBreakdown: {
        type: "array",
        description: "VAT breakdown by category and rate (BG-23).",
        items: {
          type: "object",
          properties: {
            category: { type: "string", description: "BT-118 category code." },
            rate: {
              anyOf: [{ type: "number" }, { type: "null" }],
              description: "BT-119 rate in percent.",
            },
            taxableAmount: {
              anyOf: [{ type: "number" }, { type: "null" }],
              description: "BT-116 taxable amount.",
            },
            taxAmount: {
              anyOf: [{ type: "number" }, { type: "null" }],
              description: "BT-117 tax amount.",
            },
          },
          required: ["category", "rate", "taxableAmount", "taxAmount"],
          additionalProperties: false,
        },
      },
      totals: {
        type: "object",
        description:
          "Document totals (BG-22). Each is null when the invoice leaves it out.",
        properties: {
          lineTotal: {
            anyOf: [{ type: "number" }, { type: "null" }],
            description: "BT-106 sum of line net amounts.",
          },
          allowanceTotal: {
            anyOf: [{ type: "number" }, { type: "null" }],
            description: "BT-107 sum of document allowances.",
          },
          chargeTotal: {
            anyOf: [{ type: "number" }, { type: "null" }],
            description: "BT-108 sum of document charges.",
          },
          taxExclusive: {
            anyOf: [{ type: "number" }, { type: "null" }],
            description: "BT-109 total without VAT.",
          },
          taxTotal: {
            anyOf: [{ type: "number" }, { type: "null" }],
            description: "BT-110 total VAT in the invoice currency.",
          },
          taxInclusive: {
            anyOf: [{ type: "number" }, { type: "null" }],
            description: "BT-112 total with VAT.",
          },
          prepaid: {
            anyOf: [{ type: "number" }, { type: "null" }],
            description: "BT-113 amount already paid.",
          },
          rounding: {
            anyOf: [{ type: "number" }, { type: "null" }],
            description: "BT-114 rounding amount.",
          },
          payable: {
            anyOf: [{ type: "number" }, { type: "null" }],
            description: "BT-115 amount due for payment.",
          },
        },
        required: [
          "lineTotal",
          "allowanceTotal",
          "chargeTotal",
          "taxExclusive",
          "taxTotal",
          "taxInclusive",
          "prepaid",
          "rounding",
          "payable",
        ],
        additionalProperties: false,
      },
      checksPassed: {
        type: "boolean",
        description:
          "True when every check passed. These are the EN 16931 required-field and arithmetic rules listed in the README, not a full validation.",
      },
      failedChecks: {
        type: "array",
        description: "The checks that failed. Empty when checksPassed is true.",
        items: {
          type: "object",
          properties: {
            rule: {
              type: "string",
              description: "EN 16931 rule identifier, such as BR-CO-15.",
            },
            message: {
              type: "string",
              description: "What is wrong, with the numbers involved.",
            },
          },
          required: ["rule", "message"],
          additionalProperties: false,
        },
      },
    },
    required: [
      "syntax",
      "documentType",
      "customizationId",
      "profileId",
      "invoiceNumber",
      "issueDate",
      "dueDate",
      "typeCode",
      "currency",
      "buyerReference",
      "purchaseOrderReference",
      "seller",
      "buyer",
      "paymentAccounts",
      "lines",
      "vatBreakdown",
      "totals",
      "checksPassed",
      "failedChecks",
    ],
    additionalProperties: false,
  },
  handler: async (input, ctx) => {
    const xml =
      typeof input.xml === "string" && input.xml !== "" ? input.xml : undefined;
    if (xml !== undefined && input.file) {
      fail("Give xml or file, not both.", "INVALID_INPUT");
    }
    if (xml !== undefined) return readInvoice(xml);
    if (!input.file) fail("Give xml or file.", "INVALID_INPUT");
    let bytes: Uint8Array;
    try {
      bytes = (
        await readAttachment({ ...ctx, params: {}, headers: {} }, input.file)
      ).bytes;
    } catch (error) {
      fail(
        `Could not read the file: ${(error as Error).message}`,
        "FILE_READ_FAILED",
      );
    }
    return readInvoice(decodeFile(bytes));
  },
});
