import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { inputProblem, verify } from "../functions/_verify.ts";
import verifyCitation from "../functions/verifyCitation.ts";

type Route = [RegExp, () => Response | Promise<Response>];

const realFetch = globalThis.fetch;
let requested: string[] = [];

function stub(routes: Route[]): void {
  requested = [];
  globalThis.fetch = (async (url: string | URL) => {
    const href = String(url);
    requested.push(href);
    const route = routes.find(([pattern]) => pattern.test(href));
    if (!route) throw new Error(`unexpected request ${href}`);
    return route[1]();
  }) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

const json =
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
const missing = () => new Response("Resource not found.", { status: 404 });
const limited = () =>
  new Response("{}", { status: 429, headers: { "retry-after": "60" } });

const crossrefWork = (
  doi: string,
  title: string,
  authors: [string, string][],
  year: number,
  venue = "",
) => ({
  DOI: doi,
  title: [title],
  author: authors.map(([given, family]) => ({ given, family })),
  issued: { "date-parts": [[year]] },
  "container-title": venue ? [venue] : [],
});

const openAlexWork = (
  doi: string,
  title: string,
  authors: string[],
  year: number,
  venue = "",
) => ({
  doi: doi ? `https://doi.org/${doi}` : null,
  display_name: title,
  publication_year: year,
  authorships: authors.map((display_name) => ({ author: { display_name } })),
  primary_location: { source: venue ? { display_name: venue } : null },
});

const LECUN = crossrefWork(
  "10.1038/nature14539",
  "Deep learning",
  [
    ["Yann", "LeCun"],
    ["Yoshua", "Bengio"],
    ["Geoffrey", "Hinton"],
  ],
  2015,
  "Nature",
);
const DEEP_LEARNING = {
  title: "Deep learning",
  authors: ["Yann LeCun", "Yoshua Bengio"],
  year: 2015,
  venue: "Nature",
};
const codes = (output: { reasons: { code: string }[] }) =>
  output.reasons.map((reason) => reason.code);

describe("DOI path", () => {
  it("does not verify a coauthor omitted by a truncated DOI record", async () => {
    const doi = "10.1038/nature14539";
    stub([
      [/api\.crossref\.org\/works\/10\.1038\/nature14539/, missing],
      [
        /api\.openalex\.org\/works\/doi:/,
        json(openAlexWork(doi, "Deep learning", ["Yann LeCun", "et al."], 2015)),
      ],
    ]);
    const output = await verify({
      title: "Deep learning",
      doi,
      authors: ["Yann LeCun", "Fake Person"],
    });
    assert.equal(output.verdict, "unverifiable");
    assert.ok(codes(output).includes("authors_unknown"));
  });

  it("verifies from the DOI record without searching", async () => {
    stub([
      [
        /api\.crossref\.org\/works\/10\.1038\/nature14539/,
        json({ message: LECUN }),
      ],
      [
        /api\.openalex\.org\/works\/doi:/,
        json(
          openAlexWork(
            "10.1038/nature14539",
            "Deep learning",
            ["Yann LeCun", "Yoshua Bengio"],
            2015,
            "Nature",
          ),
        ),
      ],
    ]);
    const output = await verify({
      ...DEEP_LEARNING,
      doi: "https://doi.org/10.1038/NATURE14539",
    });
    assert.equal(output.verdict, "verified");
    assert.equal(output.matched, true);
    assert.equal(requested.length, 2);
    assert.deepEqual(
      output.fieldScores.map((item) => [item.field, item.status]),
      [
        ["title", "match"],
        ["authors", "match"],
        ["year", "match"],
        ["venue", "match"],
        ["doi", "match"],
      ],
    );
    assert.equal(output.candidates[0].doi, "10.1038/nature14539");
  });

  it("routes a DOI Crossref does not hold to OpenAlex", async () => {
    stub([
      [/api\.crossref\.org\/works\/10\.48550/, missing],
      [
        /api\.openalex\.org\/works\/doi:10\.48550\/arxiv\.1706\.03762/,
        json(
          openAlexWork(
            "10.48550/arxiv.1706.03762",
            "Attention Is All You Need",
            ["Ashish Vaswani", "Noam Shazeer"],
            2017,
            "arXiv (Cornell University)",
          ),
        ),
      ],
    ]);
    const output = await verify({
      title: "Attention is all you need",
      authors: ["A. Vaswani", "N. Shazeer"],
      year: 2017,
      doi: "10.48550/arXiv.1706.03762",
    });
    assert.equal(output.verdict, "verified");
    assert.deepEqual(
      output.sourcesChecked.map(({ source, status }) => [source, status]),
      [
        ["crossref", "not_found"],
        ["openalex", "ok"],
      ],
    );
  });

  it("fails a DOI that belongs to another work even when the title is real", async () => {
    stub([
      [
        /api\.crossref\.org\/works\/10\.1038\/nature16961/,
        json({
          message: crossrefWork(
            "10.1038/nature16961",
            "Mastering the game of Go with deep neural networks and tree search",
            [["David", "Silver"]],
            2016,
          ),
        }),
      ],
      [/api\.openalex\.org\/works\/doi:/, missing],
      [/api\.crossref\.org\/works\?/, json({ message: { items: [LECUN] } })],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    const output = await verify({
      ...DEEP_LEARNING,
      doi: "10.1038/nature16961",
    });
    assert.equal(output.verdict, "mismatch");
    assert.equal(output.matched, true);
    assert.ok(codes(output).includes("doi_other_work"));
    assert.deepEqual(output.fieldScores.at(-1), {
      field: "doi",
      status: "mismatch",
      score: 0,
      claimed: "10.1038/nature16961",
      found:
        "Mastering the game of Go with deep neural networks and tree search",
    });
  });

  it("does not verify a DOI found in neither source, even when the title matches", async () => {
    stub([
      [/works\/10\.1038\/nature99999|doi:10\.1038\/nature99999/, missing],
      [/api\.crossref\.org\/works\?/, json({ message: { items: [LECUN] } })],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    const output = await verify({
      ...DEEP_LEARNING,
      doi: "10.1038/nature99999",
    });
    assert.equal(output.verdict, "unverifiable");
    assert.ok(codes(output).includes("doi_not_found"));
    assert.equal(
      output.fieldScores.find((item) => item.field === "doi")?.status,
      "unknown",
    );
    assert.match(output.summary, /not found in Crossref or OpenAlex/);
  });

  it("calls a DOI found in neither source with an unknown title not_found", async () => {
    stub([
      [/works\/10\.1145\/3368089\.0000|doi:10\.1145/, missing],
      [/api\.crossref\.org\/works\?/, json({ message: { items: [LECUN] } })],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    const output = await verify({
      title: "Neural Program Repair at Scale with Retrieval",
      authors: ["Michele Tufano"],
      year: 2020,
      doi: "10.1145/3368089.0000",
    });
    assert.equal(output.verdict, "not_found");
    assert.ok(codes(output).includes("doi_not_found"));
    assert.ok(codes(output).includes("no_candidate"));
    assert.equal(
      requested.filter((url) => url.includes("raw_author_name.search")).length,
      1,
    );
  });

  it("reads a placeholder DOI as no DOI", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, json({ message: { items: [LECUN] } })],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    for (const doi of ["N/A", "none", " - "]) {
      const output = await verify({ ...DEEP_LEARNING, doi });
      assert.equal(output.verdict, "verified");
      assert.ok(!codes(output).includes("doi_invalid"));
    }
  });

  it("reports a malformed DOI", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, json({ message: { items: [LECUN] } })],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    const output = await verify({ ...DEEP_LEARNING, doi: "nature14539" });
    assert.equal(output.verdict, "mismatch");
    assert.ok(codes(output).includes("doi_invalid"));
  });
});

describe("search path", () => {
  it("picks the OpenAlex record over a Crossref repost with the wrong year", async () => {
    stub([
      [
        /api\.crossref\.org\/works\?/,
        json({
          message: {
            items: [
              crossrefWork(
                "10.65215/abc",
                "Attention Is All You Need",
                [["Ashish", "Vaswani"]],
                2025,
              ),
            ],
          },
        }),
      ],
      [
        /api\.openalex\.org\/works\?/,
        json({
          results: [
            openAlexWork(
              "10.48550/arxiv.1706.03762",
              "Attention Is All You Need",
              ["Ashish Vaswani"],
              2017,
            ),
          ],
        }),
      ],
    ]);
    const output = await verify({
      title: "Attention Is All You Need",
      authors: ["Ashish Vaswani"],
      year: 2017,
    });
    assert.equal(output.verdict, "verified");
    assert.equal(output.candidates[0].source, "openalex");
    assert.equal(output.candidates[1].year, 2025);
  });

  it("runs the author-anchored query when the title search misses", async () => {
    stub([
      [
        /api\.crossref\.org\/works\?/,
        json({
          message: {
            items: [
              crossrefWork(
                "10.1145/3422622",
                "Generative adversarial networks",
                [["Ian", "Goodfellow"]],
                2020,
              ),
            ],
          },
        }),
      ],
      [
        /raw_author_name\.search/,
        json({
          results: [
            openAlexWork(
              "",
              "Generative Adversarial Networks",
              ["Ian Goodfellow", "Jean Pouget-Abadie"],
              2014,
              "arXiv (Cornell University)",
            ),
          ],
        }),
      ],
      [/api\.openalex\.org\/works\?search=/, json({ results: [] })],
    ]);
    const output = await verify({
      title: "Generative Adversarial Nets",
      authors: ["Ian Goodfellow", "Jean Pouget-Abadie"],
      year: 2014,
    });
    assert.equal(output.verdict, "verified");
    assert.equal(output.candidates[0].year, 2014);
    assert.deepEqual(
      output.sourcesChecked.map((item) => item.call),
      ["search", "search", "author_search"],
    );
  });

  it("calls a matching title with wrong authors a mismatch", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, json({ message: { items: [LECUN] } })],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    const output = await verify({
      title: "Deep learning",
      authors: ["Andrew Ng", "Fei-Fei Li"],
      year: 2015,
    });
    assert.equal(output.verdict, "mismatch");
    assert.ok(codes(output).includes("authors_mismatch"));
  });

  it("calls a year two off a mismatch and one off verified", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, json({ message: { items: [LECUN] } })],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    assert.equal(
      (await verify({ ...DEEP_LEARNING, year: 2017 })).verdict,
      "mismatch",
    );
    const close = await verify({ ...DEEP_LEARNING, year: 2016 });
    assert.equal(close.verdict, "verified");
    assert.ok(codes(close).includes("year_partial"));
  });

  it("calls a close title by the same authors a mismatch", async () => {
    stub([
      [
        /api\.crossref\.org\/works\?/,
        json({
          message: {
            items: [
              crossrefWork(
                "10.1109/CVPR.2016.90",
                "Deep Residual Learning for Image Recognition",
                [
                  ["Kaiming", "He"],
                  ["Xiangyu", "Zhang"],
                ],
                2016,
              ),
            ],
          },
        }),
      ],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    const output = await verify({
      title: "Deep Residual Learning for Video Recognition",
      authors: ["Kaiming He", "Xiangyu Zhang"],
      year: 2016,
    });
    assert.equal(output.verdict, "mismatch");
    assert.equal(output.matched, false);
  });

  it("verifies with a title only and reports unknown fields", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, json({ message: { items: [LECUN] } })],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    const output = await verify({ title: "Deep learning" });
    assert.equal(output.verdict, "verified");
    assert.ok(codes(output).includes("authors_unknown"));
    assert.ok(codes(output).includes("year_unknown"));
  });
});

describe("failures are unverifiable, never not_found", () => {
  it("maps 429 on search to unverifiable", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, limited],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    const output = await verify({
      title: "An invented paper on nothing",
      authors: ["A. Person"],
      year: 2020,
    });
    assert.equal(output.verdict, "unverifiable");
    assert.ok(
      output.reasons.some(
        (reason) =>
          reason.code === "source_error" &&
          reason.message.includes("HTTP 429, retry after 60 s"),
      ),
    );
  });

  it("maps network errors and 5xx on the DOI to unverifiable", async () => {
    stub([
      [
        /api\.crossref\.org/,
        () => Promise.reject(new TypeError("fetch failed")),
      ],
      [/api\.openalex\.org/, () => new Response("", { status: 503 })],
    ]);
    const output = await verify({
      ...DEEP_LEARNING,
      doi: "10.1038/nature14539",
    });
    assert.equal(output.verdict, "unverifiable");
    assert.ok(codes(output).includes("doi_unchecked"));
  });

  it("keeps a title match unverifiable when its DOI cannot be checked", async () => {
    stub([
      [
        /api\.crossref\.org\/works\/10/,
        () => new Response("", { status: 500 }),
      ],
      [
        /api\.openalex\.org\/works\/doi:/,
        () => new Response("", { status: 500 }),
      ],
      [
        /api\.crossref\.org\/works\?/,
        json({
          message: {
            items: [
              crossrefWork(
                "10.1038/other",
                "Deep learning",
                [
                  ["Yann", "LeCun"],
                  ["Yoshua", "Bengio"],
                ],
                2015,
              ),
            ],
          },
        }),
      ],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    const output = await verify({
      ...DEEP_LEARNING,
      doi: "10.1038/nature14539",
    });
    assert.equal(output.verdict, "unverifiable");
  });

  it("keeps a title match unverifiable when the record lacks the supplied authors", async () => {
    stub([
      [
        /api\.crossref\.org\/works\?/,
        json({
          message: {
            items: [crossrefWork("10.1038/nature14539", "Deep learning", [], 2015, "Nature")],
          },
        }),
      ],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    const output = await verify(DEEP_LEARNING);
    assert.equal(output.verdict, "unverifiable");
    assert.ok(codes(output).includes("authors_unknown"));
  });

  it("skips calls once the time budget is spent", async () => {
    stub([[/./, json({ results: [] })]]);
    let clock = 0;
    const output = await verify(
      { title: "Anything at all" },
      () => (clock += 20_000),
    );
    assert.equal(output.verdict, "unverifiable");
    assert.equal(requested.length, 0);
  });
});

describe("OpenAlex budget", () => {
  it("stops calling OpenAlex once its budget is spent and names the key", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, json({ message: { items: [] } })],
      [
        /api\.openalex\.org\/works\?search=/,
        () =>
          new Response("{}", {
            status: 429,
            headers: { "x-ratelimit-remaining-usd": "0.0004" },
          }),
      ],
    ]);
    const output = await verify({
      title: "Some paper",
      authors: ["A. Person"],
    });
    assert.equal(output.verdict, "unverifiable");
    assert.match(
      output.summary,
      /OpenAlex daily budget ran out\. Pass openAlexApiKey/,
    );
    assert.deepEqual(
      output.sourcesChecked.map((item) => [item.call, item.detail]),
      [
        ["search", "HTTP 200"],
        [
          "search",
          "HTTP 429, OpenAlex daily budget spent; pass openAlexApiKey or retry after midnight UTC",
        ],
        [
          "author_search",
          "skipped: OpenAlex daily budget spent; pass openAlexApiKey or retry after midnight UTC",
        ],
      ],
    );
    assert.equal(requested.length, 2);
  });

  it("reports the remaining budget on success", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, json({ message: { items: [] } })],
      [
        /api\.openalex\.org\/works\?/,
        () =>
          new Response(JSON.stringify({ results: [] }), {
            headers: { "x-ratelimit-remaining-usd": "0.0419" },
          }),
      ],
    ]);
    const output = await verify({
      title: "Some paper",
      authors: ["A. Person"],
    });
    assert.equal(
      output.sourcesChecked[1].detail,
      "HTTP 200, $0.0419 of daily budget left",
    );
  });

  it("keeps a DOI that 404s everywhere unverifiable when a search hits the budget", async () => {
    stub([
      [/works\/10\.1038\/nature99999|doi:10\.1038\/nature99999/, missing],
      [/api\.crossref\.org\/works\?/, json({ message: { items: [] } })],
      [
        /api\.openalex\.org\/works\?/,
        () =>
          new Response("{}", {
            status: 429,
            headers: { "x-ratelimit-remaining-usd": "0" },
          }),
      ],
    ]);
    const output = await verify({
      ...DEEP_LEARNING,
      doi: "10.1038/nature99999",
    });
    assert.equal(output.verdict, "unverifiable");
    assert.ok(codes(output).includes("doi_not_found"));
    assert.match(output.summary, /daily budget/);
  });

  it("does not treat a 429 with budget left as budget exhaustion", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, json({ message: { items: [] } })],
      [
        /api\.openalex\.org\/works\?/,
        () =>
          new Response("{}", {
            status: 429,
            headers: {
              "x-ratelimit-remaining-usd": "0.05",
              "retry-after": "1",
            },
          }),
      ],
    ]);
    const output = await verify({
      title: "Some paper",
      authors: ["A. Person"],
    });
    assert.match(output.summary, /a source failed/);
  });
});

describe("a disagreeing record while a search failed", () => {
  it("is unverifiable, because the failed search may hold the right record", async () => {
    stub([
      [
        /api\.crossref\.org\/works\?/,
        json({
          message: {
            items: [
              crossrefWork(
                "10.1145/3422622",
                "Generative adversarial networks",
                [["Ian", "Goodfellow"]],
                2020,
              ),
            ],
          },
        }),
      ],
      [
        /api\.openalex\.org\/works\?/,
        () =>
          new Response("{}", {
            status: 429,
            headers: { "x-ratelimit-remaining-usd": "0" },
          }),
      ],
    ]);
    const output = await verify({
      title: "Generative Adversarial Nets",
      authors: ["Ian Goodfellow"],
      year: 2014,
    });
    assert.equal(output.verdict, "unverifiable");
    assert.ok(codes(output).includes("year_mismatch"));
  });
});

describe("budget wording when a record disagrees", () => {
  it("names openAlexApiKey when the failed search was budget exhaustion", async () => {
    stub([
      [
        /api\.crossref\.org\/works\?/,
        json({
          message: {
            items: [
              crossrefWork(
                "10.1145/3422622",
                "Generative adversarial networks",
                [["Ian", "Goodfellow"]],
                2020,
              ),
            ],
          },
        }),
      ],
      [
        /api\.openalex\.org\/works\?/,
        () =>
          new Response("{}", {
            status: 429,
            headers: { "x-ratelimit-remaining-usd": "0" },
          }),
      ],
    ]);
    const output = await verify({
      title: "Generative Adversarial Nets",
      authors: ["Ian Goodfellow"],
      year: 2014,
    });
    assert.equal(output.verdict, "unverifiable");
    assert.match(
      output.summary,
      /OpenAlex daily budget ran out.*Pass openAlexApiKey/,
    );
  });
});

describe("a rejected OpenAlex key", () => {
  it("says OpenAlex rejected openAlexApiKey instead of a generic failure", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, json({ message: { items: [] } })],
      [
        /api\.openalex\.org\/works\?/,
        () => new Response("{}", { status: 401 }),
      ],
    ]);
    const output = await verify({
      title: "Listening broadband physical model for microphones: a first step",
      authors: ["Millot LP"],
      year: 2024,
      openAlexApiKey: "wrong-key",
    });
    assert.equal(output.verdict, "unverifiable");
    assert.match(
      output.summary,
      /OpenAlex rejected openAlexApiKey\. Check the key/,
    );
    assert.ok(codes(output).includes("openalex_key_rejected"));
    assert.ok(!codes(output).includes("source_error"));
    assert.ok(!JSON.stringify(output).includes("wrong-key"));
  });

  it("treats a 403 without a key as an ordinary source failure", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, json({ message: { items: [] } })],
      [
        /api\.openalex\.org\/works\?/,
        () => new Response("{}", { status: 403 }),
      ],
    ]);
    const output = await verify({
      title: "Some paper",
      authors: ["A. Person"],
    });
    assert.match(output.summary, /a source failed/);
    assert.ok(!codes(output).includes("openalex_key_rejected"));
  });
});

describe("unusable DOI records", () => {
  it("treats a 200 with no usable record as unchecked, not as absence", async () => {
    stub([
      [
        /api\.crossref\.org\/works\/10\.1234/,
        json({ message: { DOI: "10.1234/x" } }),
      ],
      [
        /api\.openalex\.org\/works\/doi:/,
        json({ doi: "https://doi.org/10.1234/x" }),
      ],
      [/api\.crossref\.org\/works\?/, json({ message: { items: [] } })],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    const output = await verify({
      title: "Some real paper",
      authors: ["A Person"],
      doi: "10.1234/x",
    });
    assert.equal(output.verdict, "unverifiable");
    assert.ok(codes(output).includes("doi_unchecked"));
    assert.ok(!codes(output).includes("doi_not_found"));
    assert.equal(output.sourcesChecked[0].detail, "HTTP 200, record unusable");
  });

  it("keeps an empty search list as not_found", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, json({ message: { items: [] } })],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    const output = await verify({
      title: "An invented paper",
      authors: ["A Person"],
    });
    assert.equal(output.verdict, "not_found");
    assert.equal(output.sourcesChecked[0].status, "not_found");
  });
});

describe("time budget", () => {
  const clockAt = (elapsed: number) => {
    let calls = 0;
    return () => (calls++ === 0 ? 0 : elapsed);
  };

  it("still sends calls 11 s in", async () => {
    stub([[/./, json({ message: { items: [] }, results: [] })]]);
    await verify({ title: "Anything at all" }, clockAt(11_000));
    assert.ok(requested.length > 0);
  });

  it("sends nothing once 14 s have passed", async () => {
    stub([[/./, json({ message: { items: [] }, results: [] })]]);
    const output = await verify({ title: "Anything at all" }, clockAt(14_000));
    assert.equal(requested.length, 0);
    assert.equal(output.verdict, "unverifiable");
  });
});

describe("search order", () => {
  it("skips OpenAlex when Crossref already has a clean match", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, json({ message: { items: [LECUN] } })],
    ]);
    const output = await verify(DEEP_LEARNING);
    assert.equal(output.verdict, "verified");
    assert.deepEqual(
      requested.map((url) => new URL(url).host),
      ["api.crossref.org"],
    );
  });

  it("returns unverifiable and calls nothing when the title has no letters or digits", async () => {
    stub([]);
    const output = await verify({ title: "?!…" });
    assert.equal(output.verdict, "unverifiable");
    assert.deepEqual(codes(output), ["title_empty"]);
    assert.equal(requested.length, 0);
  });

  it("verifies a Vancouver-style author list", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, json({ message: { items: [LECUN] } })],
    ]);
    const output = await verify({
      ...DEEP_LEARNING,
      authors: ["LeCun Y", "Bengio Y", "Hinton G"],
    });
    assert.equal(output.verdict, "verified");
    assert.match(requested[0], /lecun\+bengio\+hinton/);
  });

  it("verifies a DOI cited with trailing punctuation", async () => {
    stub([
      [
        /api\.crossref\.org\/works\/10\.1038\/nature14539\?/,
        json({ message: LECUN }),
      ],
      [/api\.openalex\.org\/works\/doi:10\.1038\/nature14539\?/, missing],
    ]);
    const output = await verify({
      ...DEEP_LEARNING,
      doi: "doi:10.1038/nature14539.",
    });
    assert.equal(output.verdict, "verified");
  });
});

describe("requests", () => {
  it("only calls the two hosts and forwards the optional contact and key", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, json({ message: { items: [] } })],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    await verify({
      title: "Deep learning",
      contactEmail: "team@example.org",
      openAlexApiKey: "k123",
    });
    assert.ok(
      requested.every(
        (url) =>
          url.startsWith("https://api.crossref.org/") ||
          url.startsWith("https://api.openalex.org/"),
      ),
    );
    assert.ok(
      requested.some(
        (url) =>
          url.startsWith("https://api.crossref.org/") &&
          url.includes("mailto=team%40example.org"),
      ),
    );
    assert.ok(
      requested.some(
        (url) =>
          url.startsWith("https://api.openalex.org/") &&
          url.includes("api_key=k123"),
      ),
    );
  });

  it("never sends the key to Crossref or puts it in the output", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, limited],
      [/api\.openalex\.org\/works\?/, limited],
    ]);
    const output = await verify({
      title: "Deep learning",
      openAlexApiKey: "secret-key",
    });
    assert.ok(
      !requested.some(
        (url) =>
          url.startsWith("https://api.crossref.org/") &&
          url.includes("secret-key"),
      ),
    );
    assert.ok(!JSON.stringify(output).includes("secret-key"));
  });
});

describe("source failures on the search path", () => {
  it("maps a 503 on the Crossref search to unverifiable, not not_found", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, () => new Response("", { status: 503 })],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    const output = await verify({ title: "An invented paper on nothing" });
    assert.equal(output.verdict, "unverifiable");
    assert.ok(
      output.sourcesChecked.some(
        (call) =>
          call.source === "crossref" &&
          call.call === "search" &&
          call.status === "error" &&
          call.detail.includes("HTTP 503"),
      ),
    );
  });

  it("maps a 200 that is not JSON to unverifiable", async () => {
    stub([
      [
        /api\.crossref\.org\/works\?/,
        () => new Response("<html>maintenance</html>", { status: 200 }),
      ],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    const output = await verify({ title: "An invented paper on nothing" });
    assert.equal(output.verdict, "unverifiable");
    assert.ok(
      output.sourcesChecked.some((call) => call.detail === "response was not JSON"),
    );
    assert.ok(codes(output).includes("source_error"));
  });

  it("maps a timeout to unverifiable and reports it as timed out", async () => {
    stub([
      [
        /api\.crossref\.org\/works\?/,
        () => Promise.reject(new DOMException("signal timed out", "TimeoutError")),
      ],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    const output = await verify({ title: "An invented paper on nothing" });
    assert.equal(output.verdict, "unverifiable");
    assert.ok(output.sourcesChecked.some((call) => call.detail === "timed out"));
  });
});

describe("DOI path segments", () => {
  it("rejects a DOI with dot segments without a DOI lookup", async () => {
    stub([
      [/api\.crossref\.org\/works\?/, json({ message: { items: [] } })],
      [/api\.openalex\.org\/works\?/, json({ results: [] })],
    ]);
    const output = await verify({
      ...DEEP_LEARNING,
      doi: "10.1038/../../works",
    });
    assert.ok(codes(output).includes("doi_invalid"));
    assert.ok(!output.sourcesChecked.some((call) => call.call === "doi"));
    assert.ok(!requested.some((url) => /works\/10\.|works\/doi:/.test(url)));
    assert.notEqual(output.verdict, "verified");
  });
});

describe("input checks", () => {
  it("rejects a year that is not an integer", () => {
    assert.equal(
      inputProblem({ title: "x", year: "2015" as unknown as number }),
      "year must be an integer.",
    );
    assert.equal(inputProblem({ title: "x", year: 2015.5 }), "year must be an integer.");
    assert.equal(inputProblem({ title: "x", year: 2015 }), undefined);
    assert.equal(inputProblem({ title: "x" }), undefined);
  });

  it("rejects a contact email with a line break or no domain", () => {
    assert.equal(
      inputProblem({ title: "x", contactEmail: "a@b.org\r\nX-Evil: 1" }),
      "contactEmail must be a single email address.",
    );
    assert.equal(
      inputProblem({ title: "x", contactEmail: "not-an-email" }),
      "contactEmail must be a single email address.",
    );
    assert.equal(
      inputProblem({ title: "x", contactEmail: "team@example.org" }),
      undefined,
    );
    assert.equal(inputProblem({ title: "x", contactEmail: "" }), undefined);
  });
});

describe("handler", () => {
  it("rejects a blank title", async () => {
    await assert.rejects(
      async () =>
        verifyCitation.handler(
          { title: "   " },
          {} as Parameters<typeof verifyCitation.handler>[1],
        ),
      /title must not be blank/,
    );
  });
});

describe("fault fixtures", () => {
  const dir = new URL("../fixtures/", import.meta.url);
  const faults = readdirSync(dir).filter((name) => name.endsWith(".fault.json"));

  it("finds the fault fixtures", () => {
    assert.ok(faults.length >= 3);
  });

  for (const name of faults) {
    it(`${name} fails with the error the handler throws`, async () => {
      const fixture = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
      await assert.rejects(
        async () =>
          verifyCitation.handler(
            fixture.input,
            {} as Parameters<typeof verifyCitation.handler>[1],
          ),
        (error: Error) => error.message === fixture.error,
      );
    });
  }
});
