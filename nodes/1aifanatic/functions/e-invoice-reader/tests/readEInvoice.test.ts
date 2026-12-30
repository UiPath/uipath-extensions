import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import operation from "../functions/readEInvoice.ts";
import { readAttachment } from "../maestro/connection.ts";

vi.mock("../maestro/connection.ts", () => ({ readAttachment: vi.fn() }));

const ctx = {
  user: null,
  robot: null,
  platform: null,
  params: {},
  headers: {},
};
const fixtures = join(import.meta.dirname, "..", "fixtures");
const sample = (name: string): string =>
  JSON.parse(readFileSync(join(fixtures, `${name}.json`), "utf8")).input.xml;
const ubl = sample("ubl-invoice");
const cii = sample("cii-invoice");

interface Result {
  syntax: string;
  documentType: string;
  invoiceNumber: string;
  seller: { name: string; vatId: string };
  issueDate: string;
  lines: unknown[];
  totals: Record<string, number | null>;
  checksPassed: boolean;
  failedChecks: { rule: string; message: string }[];
}
const run = async (input: Record<string, unknown>) =>
  (await operation.handler(input as never, ctx)) as Result;
const read = (xml: string) => run({ xml });
const swap = (xml: string, from: string, to: string) => {
  expect(xml).toContain(from);
  return xml.replace(from, to);
};
const errorCode = async (input: Record<string, unknown>) => {
  try {
    await run(input);
  } catch (error) {
    return (error as { errorCode?: string }).errorCode;
  }
  return "no error";
};
const rules = async (xml: string) =>
  (await read(xml)).failedChecks.map((check) => check.rule);

for (const name of readdirSync(fixtures).filter(
  (n) => !n.endsWith(".fault.json"),
)) {
  it(`fixture ${name}`, async () => {
    const fixture = JSON.parse(readFileSync(join(fixtures, name), "utf8"));
    expect(operation.name).toBe(fixture.operation);
    expect(await run(fixture.input)).toEqual(fixture.output);
  });
}

describe("arithmetic checks", () => {
  it("fails BR-CO-16 when the amount due does not add up", async () => {
    const result = await read(
      swap(
        ubl,
        '<cbc:PayableAmount currencyID="EUR">975.00',
        '<cbc:PayableAmount currencyID="EUR">957.00',
      ),
    );
    expect(result.checksPassed).toBe(false);
    expect(result.failedChecks).toEqual([
      {
        rule: "BR-CO-16",
        message: "BT-115 amount due is 957.00, but the parts add up to 975.00.",
      },
    ]);
  });

  it("fails BR-CO-10 when a line amount changes", async () => {
    expect(
      await rules(
        swap(
          ubl,
          '<cbc:LineExtensionAmount currencyID="EUR">250.00',
          '<cbc:LineExtensionAmount currencyID="EUR">260.00',
        ),
      ),
    ).toEqual(["BR-CO-10"]);
  });

  it("fails BR-CO-11 and BR-CO-13 when the allowance total is left out", async () => {
    expect(
      await rules(
        swap(
          ubl,
          '<cbc:AllowanceTotalAmount currencyID="EUR">50.00</cbc:AllowanceTotalAmount>',
          "",
        ),
      ),
    ).toEqual(["BR-CO-11", "BR-CO-13"]);
  });

  it("fails BR-CO-12 when a charge is not in the charge total", async () => {
    expect(
      await rules(
        swap(cii, "<ram:ActualAmount>10.00", "<ram:ActualAmount>12.00"),
      ),
    ).toEqual(["BR-CO-12"]);
  });

  it("fails BR-CO-14 and BR-CO-17 when a VAT amount is wrong", async () => {
    const result = await read(
      swap(cii, "<ram:CalculatedAmount>3.50", "<ram:CalculatedAmount>3.60"),
    );
    expect(result.failedChecks).toEqual([
      {
        rule: "BR-CO-14",
        message: "BT-110 total VAT is 119.40, but the parts add up to 119.50.",
      },
      {
        rule: "BR-CO-17",
        message:
          "VAT category S at 7.00%: BT-117 is 3.60, but 50.00 × 7.00% is 3.50.",
      },
    ]);
  });

  it("accepts any rounding of the VAT amount to cents", async () => {
    const odd = (tax: string) =>
      swap(
        swap(cii, "<ram:CalculatedAmount>3.50", `<ram:CalculatedAmount>${tax}`),
        "<ram:BasisAmount>50.00",
        "<ram:BasisAmount>33.33",
      );
    expect(await rules(odd("2.33"))).not.toContain("BR-CO-17");
    expect(await rules(odd("2.34"))).toContain("BR-CO-17");
  });

  it("adds amounts exactly", async () => {
    const xml = swap(
      swap(
        swap(
          ubl,
          '<cbc:TaxExclusiveAmount currencyID="EUR">800.00',
          '<cbc:TaxExclusiveAmount currencyID="EUR">800.1',
        ),
        '<cbc:TaxInclusiveAmount currencyID="EUR">975.00',
        '<cbc:TaxInclusiveAmount currencyID="EUR">975.3',
      ),
      '<cbc:TaxAmount currencyID="EUR">175.00</cbc:TaxAmount>\n    <cac:TaxSubtotal>',
      '<cbc:TaxAmount currencyID="EUR">175.2</cbc:TaxAmount>\n    <cac:TaxSubtotal>',
    );
    expect(await rules(xml)).toEqual(["BR-CO-13", "BR-CO-14", "BR-CO-16"]);
  });
});

describe("required fields", () => {
  it("names each missing field", async () => {
    const result = await read(
      swap(
        swap(ubl, "<cbc:ID>INV-2026-0042</cbc:ID>", ""),
        "<cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>",
        "",
      ),
    );
    expect(result.failedChecks).toEqual([
      { rule: "BR-02", message: "BT-1 invoice number is missing." },
      { rule: "BR-05", message: "BT-5 currency code is missing." },
    ]);
  });

  it("fails BR-16 for an invoice with no lines", async () => {
    const empty = ubl.replace(
      /<cac:InvoiceLine>[\s\S]*<\/cac:InvoiceLine>/,
      "",
    );
    expect(await rules(empty)).toEqual(["BR-16", "BR-CO-10"]);
  });

  it("refuses an amount that is not a number", async () => {
    expect(
      await errorCode({
        xml: swap(
          ubl,
          '<cbc:PayableAmount currencyID="EUR">975.00',
          '<cbc:PayableAmount currencyID="EUR">975,00',
        ),
      }),
    ).toBe("INVALID_NUMBER");
  });
});

describe("XML handling", () => {
  it("refuses a DOCTYPE, so no entity can expand or reach a file", async () => {
    const xxe = ubl.replace(
      "<Invoice ",
      '<!DOCTYPE Invoice [<!ENTITY x SYSTEM "file:///etc/passwd">]>\n<Invoice ',
    );
    expect(await errorCode({ xml: xxe })).toBe("INVALID_XML");
  });

  it("refuses an undefined entity", async () => {
    expect(await errorCode({ xml: swap(ubl, "Office chair", "&chair;") })).toBe(
      "INVALID_XML",
    );
  });

  it("refuses XML nested too deep", async () => {
    const deep = `<a>${"<b>".repeat(300)}${"</b>".repeat(300)}</a>`;
    expect(await errorCode({ xml: deep })).toBe("XML_TOO_LARGE");
  });

  it("refuses XML that is not an invoice", async () => {
    expect(await errorCode({ xml: "<Order><ID>1</ID></Order>" })).toBe(
      "NOT_AN_INVOICE",
    );
  });

  it("reads elements by namespace, not by prefix", async () => {
    const renamed = ubl
      .replaceAll("cbc:", "b:")
      .replace("xmlns:cbc=", "xmlns:b=");
    expect((await read(renamed)).invoiceNumber).toBe("INV-2026-0042");
    const spoofed = ubl.replace(
      'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"',
      'xmlns:cbc="urn:example:not-ubl"',
    );
    expect((await read(spoofed)).invoiceNumber).toBe("");
  });

  it("finds the invoice inside a Peppol business document envelope", async () => {
    const body = ubl.replace(/^<\?xml[^>]*>\s*/, "");
    const wrapped = `<StandardBusinessDocument xmlns="http://www.unece.org/cefact/namespaces/StandardBusinessDocumentHeader"><StandardBusinessDocumentHeader/>${body}</StandardBusinessDocument>`;
    const result = await read(wrapped);
    expect(result.invoiceNumber).toBe("INV-2026-0042");
    expect(result.checksPassed).toBe(true);
  });

  it("keeps a CII date that is not in format 102 as written", async () => {
    const xml = swap(
      cii,
      '<udt:DateTimeString format="102">20261205',
      '<udt:DateTimeString format="610">202612',
    );
    expect((await read(xml)).issueDate).toBe("202612");
  });
});

describe("inputs", () => {
  const readMock = vi.mocked(readAttachment);
  const file = { ID: "1f0e6c4e-3d55-4c39-9f2b-8f5b9a1d2c3e" };
  const bytes = (text: string) => new TextEncoder().encode(text);
  beforeEach(() => {
    readMock.mockReset();
  });

  it("reads the invoice from a job attachment", async () => {
    readMock.mockResolvedValue({ name: "invoice.xml", bytes: bytes(ubl) });
    expect(await run({ file })).toEqual(await read(ubl));
    expect(readMock).toHaveBeenCalledWith(
      { ...ctx, params: {}, headers: {} },
      file,
    );
  });

  it.each([
    [{}, "INVALID_INPUT"],
    [{ xml: "" }, "INVALID_INPUT"],
    [{ xml: ubl, file }, "INVALID_INPUT"],
  ])("refuses %j", async (input, code) => {
    expect(await errorCode(input)).toBe(code);
  });

  it("reports a file it cannot read", async () => {
    readMock.mockImplementation(async () => {
      throw new Error("attachment not found");
    });
    expect(await errorCode({ file })).toBe("FILE_READ_FAILED");
  });

  it.each([
    ["UTF-16", Uint8Array.of(0xff, 0xfe, 0x3c, 0x00)],
    ["bytes that are not UTF-8", Uint8Array.of(0x3c, 0xc3, 0x28)],
    [
      "a declared Latin-1 encoding",
      bytes('<?xml version="1.0" encoding="ISO-8859-1"?><Invoice/>'),
    ],
  ])("refuses a file in %s", async (_label, content) => {
    readMock.mockResolvedValue({ name: "invoice.xml", bytes: content });
    expect(await errorCode({ file })).toBe("NOT_UTF8");
  });

  it("refuses a file over 20 MiB", async () => {
    readMock.mockResolvedValue({
      name: "invoice.xml",
      bytes: new Uint8Array(20 * 1024 * 1024 + 1),
    });
    expect(await errorCode({ file })).toBe("FILE_TOO_LARGE");
  });
});
