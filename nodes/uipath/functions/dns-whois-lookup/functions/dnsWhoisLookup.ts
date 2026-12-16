import { defineFunction } from "@uipath/coded-functions-js-sdk";
import { lookupDns, lookupRegistration, normalizeDomain, resolveRecordTypes } from "./_lookup.ts";
import { lookupInput, lookupOutput, type RecordType } from "./_schema.ts";

interface LookupInput {
  domain: string;
  recordTypes?: RecordType[];
}

export default defineFunction({
  name: "dnsWhoisLookup",
  description:
    "Look up the DNS records and the registration data (registrar, creation and expiry dates) of a domain.",
  input: lookupInput,
  output: lookupOutput,
  handler: async (input: LookupInput) => {
    const domain = normalizeDomain(input.domain);
    const types = resolveRecordTypes(input.recordTypes);
    const [dns, registration] = await Promise.all([
      lookupDns(domain, types),
      lookupRegistration(domain),
    ]);
    return { domain, ...dns, registration };
  },
});
