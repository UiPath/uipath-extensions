import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";
import { executeHttp } from "@uipath/uipath-typescript/connections";
import { UiPath } from "@uipath/uipath-typescript/core";

const TIMEOUT_MS = 90_000;

export interface ScrapeInput {
  connection: string;
  url: string;
  onlyMainContent?: boolean;
  includeLinks?: boolean;
  includeTags?: string;
  excludeTags?: string;
  waitFor?: number;
}

export interface FirecrawlResponse {
  success?: boolean;
  error?: unknown;
  data?: {
    markdown?: unknown;
    links?: unknown;
    metadata?: {
      title?: unknown;
      description?: unknown;
      url?: unknown;
      sourceURL?: unknown;
      statusCode?: unknown;
    };
  };
}

export interface ScrapeOutput {
  markdown: string;
  title: string;
  description: string;
  url: string;
  statusCode: number;
  links?: string[];
}

const tagList = (value: string | undefined): string[] | undefined => {
  const tags = value
    ?.split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag !== "");
  return tags && tags.length > 0 ? tags : undefined;
};

const text = (value: unknown): string =>
  Array.isArray(value) ? value.map(String).join(", ") : String(value ?? "");

export function buildRequest(input: ScrapeInput): Record<string, unknown> {
  return {
    url: input.url.trim(),
    formats: input.includeLinks ? ["markdown", "links"] : ["markdown"],
    onlyMainContent: input.onlyMainContent ?? true,
    includeTags: tagList(input.includeTags),
    excludeTags: tagList(input.excludeTags),
    waitFor: input.waitFor,
  };
}

function errorText(body: unknown): string {
  const record =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>)
      : {};
  const detail =
    typeof record.error === "string"
      ? record.error
      : typeof body === "string"
        ? body
        : "";
  return detail.trim().slice(0, 300);
}

export function toOutput(
  response: FirecrawlResponse | null | undefined,
  includeLinks = false,
): ScrapeOutput {
  const data = response?.data;
  if (!response?.success || !data) {
    const detail = errorText(response);
    throw new FunctionError(
      detail
        ? `Firecrawl returned no page data: ${detail}`
        : "Firecrawl returned no page data.",
      { errorCode: "NO_DATA" },
    );
  }
  const metadata = data.metadata ?? {};
  if (typeof data.markdown !== "string") {
    throw new FunctionError("Firecrawl did not return Markdown for the page.", { errorCode: "NO_DATA" });
  }
  const status = Number(metadata.statusCode ?? 0);
  const output: ScrapeOutput = {
    markdown: data.markdown,
    title: text(metadata.title),
    description: text(metadata.description),
    url: text(metadata.url ?? metadata.sourceURL),
    statusCode: Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0,
  };
  if (includeLinks) {
    output.links = Array.isArray(data.links) ? data.links.map(String) : [];
  }
  return output;
}

export function vendorMessage(status: number, body: unknown): string {
  return `${errorText(body) || "Firecrawl error"} (${status})`;
}

export default defineFunction({
  name: "scrape",
  description: "Scrape a web page with Firecrawl and return it as markdown.",
  input: {
    type: "object",
    definitions: {
      "is-connection": {
        type: "string",
        "x-uipath-resource-kind": "Connection",
      },
    },
    properties: {
      connection: {
        $ref: "#/definitions/is-connection",
        description:
          "Integration Service HTTP connection to https://api.firecrawl.dev. Use API Key auth with parameter name Authorization sent as a header, and the value Bearer followed by a space and your fc- API key.",
        "x-uipath-connector-key": "uipath-uipath-http",
      },
      url: {
        type: "string",
        pattern: "^\\s*https?://\\S+\\s*$",
        maxLength: 2048,
        description: "Address of the page to scrape, starting with http:// or https://.",
      },
      onlyMainContent: {
        type: "boolean",
        default: true,
        description:
          "Return only the main content and drop headers, navigation and footers. Default true.",
      },
      includeLinks: {
        type: "boolean",
        default: false,
        description: "Also return the links found on the page. Default false.",
      },
      includeTags: {
        type: "string",
        description:
          "HTML tags, classes or ids to keep, comma-separated, for example article, .content.",
      },
      excludeTags: {
        type: "string",
        description:
          "HTML tags, classes or ids to drop, comma-separated, for example nav, #ads.",
      },
      waitFor: {
        type: "integer",
        minimum: 0,
        maximum: 30000,
        description:
          "Milliseconds to wait for the page to load before scraping, 0 to 30000.",
      },
    },
    required: ["connection", "url"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      markdown: { type: "string", description: "Page content as markdown." },
      title: { type: "string", description: "Page title." },
      description: { type: "string", description: "Page meta description." },
      url: { type: "string", description: "Final address after redirects." },
      statusCode: {
        type: "integer",
        description: "HTTP status the page returned to Firecrawl, or 0 if unavailable.",
      },
      links: {
        type: "array",
        items: { type: "string" },
        description: "Links on the page, present when includeLinks was set.",
      },
    },
    required: ["markdown", "title", "description", "url", "statusCode"],
    additionalProperties: false,
  },
  handler: async (input, ctx) => {
    const result = await executeHttp(
      new UiPath(ctx),
      input.connection,
      "/v2/scrape",
      "POST",
      { body: buildRequest(input), signal: AbortSignal.timeout(TIMEOUT_MS) },
    );
    if (!result.ok) {
      if (result.isVendorError) {
        throw new FunctionError(vendorMessage(result.status, result.body), {
          errorCode: `FIRECRAWL_${result.status}`,
        });
      }
      throw new Error(
        `Integration Service rejected the call (${result.status})`,
      );
    }
    return toOutput(result.body as FirecrawlResponse, input.includeLinks);
  },
});
