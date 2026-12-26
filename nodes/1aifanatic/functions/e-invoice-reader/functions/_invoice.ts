import { FunctionError } from "@uipath/coded-functions-js-sdk";
import {
  child,
  elements,
  parseXml,
  textContent,
  type XmlElement,
} from "./_xml.ts";

interface Party {
  name: string;
  vatId: string;
  legalId: string;
  countryCode: string;
}

interface Account {
  accountId: string;
  bic: string;
}

interface Line {
  id: string;
  name: string;
  quantity: string;
  unitCode: string;
  unitPrice: string;
  netAmount: string;
  vatCategory: string;
  vatRate: string;
}

interface Vat {
  category: string;
  rate: string;
  taxableAmount: string;
  taxAmount: string;
}

const TOTALS = {
  lineTotal: "BT-106",
  allowanceTotal: "BT-107",
  chargeTotal: "BT-108",
  taxExclusive: "BT-109",
  taxTotal: "BT-110",
  taxInclusive: "BT-112",
  prepaid: "BT-113",
  rounding: "BT-114",
  payable: "BT-115",
} as const;
type TotalKey = keyof typeof TOTALS;

interface Raw {
  syntax: "UBL" | "CII";
  documentType: "INVOICE" | "CREDIT_NOTE";
  customizationId: string;
  profileId: string;
  invoiceNumber: string;
  issueDate: string;
  dueDate: string;
  typeCode: string;
  currency: string;
  buyerReference: string;
  purchaseOrderReference: string;
  seller: Party;
  buyer: Party;
  paymentAccounts: Account[];
  lines: Line[];
  vat: Vat[];
  allowances: string[];
  charges: string[];
  totals: Record<TotalKey, string>;
}

const CII_CREDIT_NOTES = new Set(["381", "396"]);

function at(
  el: XmlElement | undefined,
  ...path: string[]
): XmlElement | undefined {
  let node = el;
  for (const name of path) node = child(node, name);
  return node;
}

function text(el: XmlElement | undefined, ...path: string[]): string {
  const node = at(el, ...path);
  return node ? textContent(node).trim() : "";
}

function ublParty(party: XmlElement | undefined): Party {
  const vat = elements(party, "cac:PartyTaxScheme").find(
    (scheme) => text(scheme, "cac:TaxScheme", "cbc:ID").toUpperCase() === "VAT",
  );
  return {
    name:
      text(party, "cac:PartyLegalEntity", "cbc:RegistrationName") ||
      text(party, "cac:PartyName", "cbc:Name"),
    vatId: text(vat, "cbc:CompanyID"),
    legalId: text(party, "cac:PartyLegalEntity", "cbc:CompanyID"),
    countryCode: text(
      party,
      "cac:PostalAddress",
      "cac:Country",
      "cbc:IdentificationCode",
    ),
  };
}

function readUbl(doc: XmlElement, credit: boolean): Raw {
  const currency = text(doc, "cbc:DocumentCurrencyCode");
  const taxTotals = elements(doc, "cac:TaxTotal");
  const taxTotal =
    taxTotals.find(
      (total) => at(total, "cbc:TaxAmount")?.attrs.currencyID === currency,
    ) ?? taxTotals[0];
  const sums = at(doc, "cac:LegalMonetaryTotal");
  const adjustments = elements(doc, "cac:AllowanceCharge");
  const isCharge = (el: XmlElement) =>
    text(el, "cbc:ChargeIndicator").toLowerCase() === "true";
  const means = elements(doc, "cac:PaymentMeans");
  return {
    syntax: "UBL",
    documentType: credit ? "CREDIT_NOTE" : "INVOICE",
    customizationId: text(doc, "cbc:CustomizationID"),
    profileId: text(doc, "cbc:ProfileID"),
    invoiceNumber: text(doc, "cbc:ID"),
    issueDate: text(doc, "cbc:IssueDate"),
    dueDate:
      text(doc, "cbc:DueDate") ||
      means.map((m) => text(m, "cbc:PaymentDueDate")).find(Boolean) ||
      "",
    typeCode: text(
      doc,
      credit ? "cbc:CreditNoteTypeCode" : "cbc:InvoiceTypeCode",
    ),
    currency,
    buyerReference: text(doc, "cbc:BuyerReference"),
    purchaseOrderReference: text(doc, "cac:OrderReference", "cbc:ID"),
    seller: ublParty(at(doc, "cac:AccountingSupplierParty", "cac:Party")),
    buyer: ublParty(at(doc, "cac:AccountingCustomerParty", "cac:Party")),
    paymentAccounts: means.flatMap((m) => {
      const account = at(m, "cac:PayeeFinancialAccount");
      return account
        ? [
            {
              accountId: text(account, "cbc:ID"),
              bic: text(account, "cac:FinancialInstitutionBranch", "cbc:ID"),
            },
          ]
        : [];
    }),
    lines: elements(doc, credit ? "cac:CreditNoteLine" : "cac:InvoiceLine").map(
      (line) => {
        const quantity = at(
          line,
          credit ? "cbc:CreditedQuantity" : "cbc:InvoicedQuantity",
        );
        const category = at(line, "cac:Item", "cac:ClassifiedTaxCategory");
        return {
          id: text(line, "cbc:ID"),
          name: text(line, "cac:Item", "cbc:Name"),
          quantity: quantity ? textContent(quantity).trim() : "",
          unitCode: quantity?.attrs.unitCode ?? "",
          unitPrice: text(line, "cac:Price", "cbc:PriceAmount"),
          netAmount: text(line, "cbc:LineExtensionAmount"),
          vatCategory: text(category, "cbc:ID"),
          vatRate: text(category, "cbc:Percent"),
        };
      },
    ),
    vat: elements(taxTotal, "cac:TaxSubtotal").map((sub) => ({
      category: text(sub, "cac:TaxCategory", "cbc:ID"),
      rate: text(sub, "cac:TaxCategory", "cbc:Percent"),
      taxableAmount: text(sub, "cbc:TaxableAmount"),
      taxAmount: text(sub, "cbc:TaxAmount"),
    })),
    allowances: adjustments
      .filter((el) => !isCharge(el))
      .map((el) => text(el, "cbc:Amount")),
    charges: adjustments.filter(isCharge).map((el) => text(el, "cbc:Amount")),
    totals: {
      lineTotal: text(sums, "cbc:LineExtensionAmount"),
      allowanceTotal: text(sums, "cbc:AllowanceTotalAmount"),
      chargeTotal: text(sums, "cbc:ChargeTotalAmount"),
      taxExclusive: text(sums, "cbc:TaxExclusiveAmount"),
      taxTotal: text(taxTotal, "cbc:TaxAmount"),
      taxInclusive: text(sums, "cbc:TaxInclusiveAmount"),
      prepaid: text(sums, "cbc:PrepaidAmount"),
      rounding: text(sums, "cbc:PayableRoundingAmount"),
      payable: text(sums, "cbc:PayableAmount"),
    },
  };
}

function ciiDate(el: XmlElement | undefined): string {
  const value = at(el, "udt:DateTimeString");
  if (!value) return "";
  const raw = textContent(value).trim();
  return value.attrs.format === "102" && /^\d{8}$/.test(raw)
    ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6)}`
    : raw;
}

function ciiParty(party: XmlElement | undefined): Party {
  const vat = elements(party, "ram:SpecifiedTaxRegistration")
    .map((reg) => at(reg, "ram:ID"))
    .find((id) => id?.attrs.schemeID === "VA");
  return {
    name: text(party, "ram:Name"),
    vatId: vat ? textContent(vat).trim() : "",
    legalId: text(party, "ram:SpecifiedLegalOrganization", "ram:ID"),
    countryCode: text(party, "ram:PostalTradeAddress", "ram:CountryID"),
  };
}

function readCii(doc: XmlElement): Raw {
  const context = at(doc, "rsm:ExchangedDocumentContext");
  const header = at(doc, "rsm:ExchangedDocument");
  const trade = at(doc, "rsm:SupplyChainTradeTransaction");
  const agreement = at(trade, "ram:ApplicableHeaderTradeAgreement");
  const settlement = at(trade, "ram:ApplicableHeaderTradeSettlement");
  const sums = at(
    settlement,
    "ram:SpecifiedTradeSettlementHeaderMonetarySummation",
  );
  const currency = text(settlement, "ram:InvoiceCurrencyCode");
  const taxTotals = elements(sums, "ram:TaxTotalAmount");
  const taxTotal =
    taxTotals.find((total) => total.attrs.currencyID === currency) ??
    taxTotals[0];
  const typeCode = text(header, "ram:TypeCode");
  const adjustments = elements(settlement, "ram:SpecifiedTradeAllowanceCharge");
  const isCharge = (el: XmlElement) =>
    text(el, "ram:ChargeIndicator", "udt:Indicator").toLowerCase() === "true";
  return {
    syntax: "CII",
    documentType: CII_CREDIT_NOTES.has(typeCode) ? "CREDIT_NOTE" : "INVOICE",
    customizationId: text(
      context,
      "ram:GuidelineSpecifiedDocumentContextParameter",
      "ram:ID",
    ),
    profileId: text(
      context,
      "ram:BusinessProcessSpecifiedDocumentContextParameter",
      "ram:ID",
    ),
    invoiceNumber: text(header, "ram:ID"),
    issueDate: ciiDate(at(header, "ram:IssueDateTime")),
    dueDate:
      elements(settlement, "ram:SpecifiedTradePaymentTerms")
        .map((terms) => ciiDate(at(terms, "ram:DueDateDateTime")))
        .find(Boolean) ?? "",
    typeCode,
    currency,
    buyerReference: text(agreement, "ram:BuyerReference"),
    purchaseOrderReference: text(
      agreement,
      "ram:BuyerOrderReferencedDocument",
      "ram:IssuerAssignedID",
    ),
    seller: ciiParty(at(agreement, "ram:SellerTradeParty")),
    buyer: ciiParty(at(agreement, "ram:BuyerTradeParty")),
    paymentAccounts: elements(
      settlement,
      "ram:SpecifiedTradeSettlementPaymentMeans",
    ).flatMap((means) => {
      const account = at(means, "ram:PayeePartyCreditorFinancialAccount");
      return account
        ? [
            {
              accountId:
                text(account, "ram:IBANID") ||
                text(account, "ram:ProprietaryID"),
              bic: text(
                means,
                "ram:PayeeSpecifiedCreditorFinancialInstitution",
                "ram:BICID",
              ),
            },
          ]
        : [];
    }),
    lines: elements(trade, "ram:IncludedSupplyChainTradeLineItem").map(
      (line) => {
        const quantity = at(
          line,
          "ram:SpecifiedLineTradeDelivery",
          "ram:BilledQuantity",
        );
        const lineSettlement = at(line, "ram:SpecifiedLineTradeSettlement");
        const tax = at(lineSettlement, "ram:ApplicableTradeTax");
        return {
          id: text(line, "ram:AssociatedDocumentLineDocument", "ram:LineID"),
          name: text(line, "ram:SpecifiedTradeProduct", "ram:Name"),
          quantity: quantity ? textContent(quantity).trim() : "",
          unitCode: quantity?.attrs.unitCode ?? "",
          unitPrice: text(
            line,
            "ram:SpecifiedLineTradeAgreement",
            "ram:NetPriceProductTradePrice",
            "ram:ChargeAmount",
          ),
          netAmount: text(
            lineSettlement,
            "ram:SpecifiedTradeSettlementLineMonetarySummation",
            "ram:LineTotalAmount",
          ),
          vatCategory: text(tax, "ram:CategoryCode"),
          vatRate: text(tax, "ram:RateApplicablePercent"),
        };
      },
    ),
    vat: elements(settlement, "ram:ApplicableTradeTax").map((tax) => ({
      category: text(tax, "ram:CategoryCode"),
      rate: text(tax, "ram:RateApplicablePercent"),
      taxableAmount: text(tax, "ram:BasisAmount"),
      taxAmount: text(tax, "ram:CalculatedAmount"),
    })),
    allowances: adjustments
      .filter((el) => !isCharge(el))
      .map((el) => text(el, "ram:ActualAmount")),
    charges: adjustments
      .filter(isCharge)
      .map((el) => text(el, "ram:ActualAmount")),
    totals: {
      lineTotal: text(sums, "ram:LineTotalAmount"),
      allowanceTotal: text(sums, "ram:AllowanceTotalAmount"),
      chargeTotal: text(sums, "ram:ChargeTotalAmount"),
      taxExclusive: text(sums, "ram:TaxBasisTotalAmount"),
      taxTotal: taxTotal ? textContent(taxTotal).trim() : "",
      taxInclusive: text(sums, "ram:GrandTotalAmount"),
      prepaid: text(sums, "ram:TotalPrepaidAmount"),
      rounding: text(sums, "ram:RoundingAmount"),
      payable: text(sums, "ram:DuePayableAmount"),
    },
  };
}

// Amounts are integers in units of 10^-10, so sums and comparisons are exact.
const SCALE = 10_000_000_000n;
const DECIMAL = /^([+-]?)(\d*)(?:\.(\d*))?$/;

function amount(raw: string, term: string): bigint | undefined {
  if (raw === "") return undefined;
  const m = DECIMAL.exec(raw);
  const whole = m?.[2] ?? "";
  const fraction = m?.[3] ?? "";
  if (!m || whole + fraction === "" || fraction.length > 10) {
    throw new FunctionError(`${term} is not a number: "${raw.slice(0, 40)}".`, {
      errorCode: "INVALID_NUMBER",
    });
  }
  const value = BigInt((whole || "0") + fraction.padEnd(10, "0"));
  return m[1] === "-" ? -value : value;
}

function show(value: bigint): string {
  const sign = value < 0n ? "-" : "";
  const abs = value < 0n ? -value : value;
  const fraction = (abs % SCALE)
    .toString()
    .padStart(10, "0")
    .replace(/0+$/, "")
    .padEnd(2, "0");
  return `${sign}${abs / SCALE}.${fraction}`;
}

const toNumber = (value: bigint | undefined) =>
  value === undefined ? null : Number(show(value));

const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);

interface Failure {
  rule: string;
  message: string;
}

function finish(raw: Raw) {
  const failed: Failure[] = [];
  const required: [string, string, string][] = [
    ["BR-01", raw.customizationId, "BT-24 specification identifier"],
    ["BR-02", raw.invoiceNumber, "BT-1 invoice number"],
    ["BR-03", raw.issueDate, "BT-2 issue date"],
    ["BR-04", raw.typeCode, "BT-3 invoice type code"],
    ["BR-05", raw.currency, "BT-5 currency code"],
    ["BR-06", raw.seller.name, "BT-27 seller name"],
    ["BR-07", raw.buyer.name, "BT-44 buyer name"],
    ["BR-09", raw.seller.countryCode, "BT-40 seller country code"],
    ["BR-11", raw.buyer.countryCode, "BT-55 buyer country code"],
    ["BR-12", raw.totals.lineTotal, "BT-106 sum of line net amounts"],
    ["BR-13", raw.totals.taxExclusive, "BT-109 total without VAT"],
    ["BR-14", raw.totals.taxInclusive, "BT-112 total with VAT"],
    ["BR-15", raw.totals.payable, "BT-115 amount due"],
  ];
  for (const [rule, value, term] of required) {
    if (value === "") failed.push({ rule, message: `${term} is missing.` });
  }
  if (raw.lines.length === 0) {
    failed.push({ rule: "BR-16", message: "The invoice has no lines." });
  }

  const totals = Object.fromEntries(
    Object.entries(TOTALS).map(([key, term]) => [
      key,
      amount(raw.totals[key as TotalKey], term),
    ]),
  ) as Record<TotalKey, bigint | undefined>;
  const lines = raw.lines.map((line, i) => {
    const label = `line ${line.id || i + 1}`;
    return {
      id: line.id,
      name: line.name,
      quantity: amount(line.quantity, `BT-129 of ${label}`),
      unitCode: line.unitCode,
      unitPrice: amount(line.unitPrice, `BT-146 of ${label}`),
      netAmount: amount(line.netAmount, `BT-131 of ${label}`),
      vatCategory: line.vatCategory,
      vatRate: amount(line.vatRate, `BT-152 of ${label}`),
    };
  });
  const vat = raw.vat.map((row) => {
    const label = `VAT category ${row.category || "?"}`;
    return {
      category: row.category,
      rate: amount(row.rate, `BT-119 of ${label}`),
      taxableAmount: amount(row.taxableAmount, `BT-116 of ${label}`),
      taxAmount: amount(row.taxAmount, `BT-117 of ${label}`),
    };
  });
  const allowances = raw.allowances.map(
    (value) => amount(value, "BT-92 document allowance") ?? 0n,
  );
  const charges = raw.charges.map(
    (value) => amount(value, "BT-99 document charge") ?? 0n,
  );

  const compare = (
    rule: string,
    stated: bigint | undefined,
    expected: bigint | undefined,
    what: string,
  ) => {
    if (stated === undefined || expected === undefined || stated === expected)
      return;
    failed.push({
      rule,
      message: `${what} is ${show(stated)}, but the parts add up to ${show(expected)}.`,
    });
  };
  const missingNet = lines.find((line) => line.netAmount === undefined);
  if (missingNet) {
    failed.push({
      rule: "BR-CO-10",
      message: `Line ${missingNet.id || "?"} has no BT-131 net amount.`,
    });
  } else {
    compare(
      "BR-CO-10",
      totals.lineTotal,
      sum(lines.map((line) => line.netAmount ?? 0n)),
      "BT-106 sum of line net amounts",
    );
  }
  compare(
    "BR-CO-11",
    totals.allowanceTotal ?? 0n,
    sum(allowances),
    "BT-107 sum of document allowances",
  );
  compare(
    "BR-CO-12",
    totals.chargeTotal ?? 0n,
    sum(charges),
    "BT-108 sum of document charges",
  );
  compare(
    "BR-CO-13",
    totals.taxExclusive,
    totals.lineTotal === undefined
      ? undefined
      : totals.lineTotal -
          (totals.allowanceTotal ?? 0n) +
          (totals.chargeTotal ?? 0n),
    "BT-109 total without VAT",
  );
  if (totals.taxTotal !== undefined) {
    compare(
      "BR-CO-14",
      totals.taxTotal,
      sum(vat.map((row) => row.taxAmount ?? 0n)),
      "BT-110 total VAT",
    );
  }
  compare(
    "BR-CO-15",
    totals.taxInclusive,
    totals.taxExclusive === undefined
      ? undefined
      : totals.taxExclusive + (totals.taxTotal ?? 0n),
    "BT-112 total with VAT",
  );
  compare(
    "BR-CO-16",
    totals.payable,
    totals.taxInclusive === undefined
      ? undefined
      : totals.taxInclusive - (totals.prepaid ?? 0n) + (totals.rounding ?? 0n),
    "BT-115 amount due",
  );
  for (const row of vat) {
    const { taxableAmount, rate, taxAmount } = row;
    if (taxableAmount === undefined || rate === undefined) continue;
    if (taxAmount === undefined) continue;
    // |tax - taxable * rate / 100| <= 0.005, so any rounding to cents passes.
    const gap = 200n * taxAmount * SCALE - 2n * taxableAmount * rate;
    if ((gap < 0n ? -gap : gap) > SCALE * SCALE) {
      failed.push({
        rule: "BR-CO-17",
        message: `VAT category ${row.category || "?"} at ${show(rate)}%: BT-117 is ${show(taxAmount)}, but ${show(taxableAmount)} × ${show(rate)}% is ${show((taxableAmount * rate) / (100n * SCALE))}.`,
      });
    }
  }

  return {
    syntax: raw.syntax,
    documentType: raw.documentType,
    customizationId: raw.customizationId,
    profileId: raw.profileId,
    invoiceNumber: raw.invoiceNumber,
    issueDate: raw.issueDate,
    dueDate: raw.dueDate,
    typeCode: raw.typeCode,
    currency: raw.currency,
    buyerReference: raw.buyerReference,
    purchaseOrderReference: raw.purchaseOrderReference,
    seller: raw.seller,
    buyer: raw.buyer,
    paymentAccounts: raw.paymentAccounts,
    lines: lines.map((line) => ({
      ...line,
      quantity: toNumber(line.quantity),
      unitPrice: toNumber(line.unitPrice),
      netAmount: toNumber(line.netAmount),
      vatRate: toNumber(line.vatRate),
    })),
    vatBreakdown: vat.map((row) => ({
      category: row.category,
      rate: toNumber(row.rate),
      taxableAmount: toNumber(row.taxableAmount),
      taxAmount: toNumber(row.taxAmount),
    })),
    totals: Object.fromEntries(
      Object.entries(totals).map(([key, value]) => [key, toNumber(value)]),
    ) as Record<TotalKey, number | null>,
    checksPassed: failed.length === 0,
    failedChecks: failed,
  };
}

export function readInvoice(xml: string) {
  const root = parseXml(xml);
  for (const el of [root, ...elements(root)]) {
    if (el.name === "inv:Invoice") return finish(readUbl(el, false));
    if (el.name === "cn:CreditNote") return finish(readUbl(el, true));
    if (el.name === "rsm:CrossIndustryInvoice") return finish(readCii(el));
  }
  throw new FunctionError(
    "The XML is not a UBL Invoice, a UBL CreditNote or a CII CrossIndustryInvoice.",
    { errorCode: "NOT_AN_INVOICE" },
  );
}
