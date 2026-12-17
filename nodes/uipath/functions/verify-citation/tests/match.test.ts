import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AUTHOR_MATCH,
  TITLE_CLOSE,
  TITLE_MATCH,
  disagreements,
  isDoi,
  normalize,
  normalizeDoi,
  rank,
  scoreRecord,
  surname,
  titleSimilarity,
  venueSimilarity,
  type WorkRecord,
} from "../functions/_match.ts";
import {
  authorAnchoredFilter,
  bibliographic,
  fromCrossref,
  fromOpenAlex,
  keywords,
} from "../functions/_sources.ts";

const work = (overrides: Partial<WorkRecord>): WorkRecord => ({
  source: "crossref",
  doi: "",
  title: "",
  altTitles: [],
  authors: [],
  year: 0,
  venue: "",
  ...overrides,
});

describe("normalize", () => {
  it("folds case, accents, markup and punctuation", () => {
    assert.equal(
      normalize("  Über <i>Deep</i>-Learning: A Review!  "),
      "uber deep learning a review",
    );
  });

  it("reads DOIs in every cited form", () => {
    assert.equal(
      normalizeDoi("https://doi.org/10.1038/NATURE14539"),
      "10.1038/nature14539",
    );
    assert.equal(
      normalizeDoi("doi: 10.1162/neco.1997.9.8.1735 "),
      "10.1162/neco.1997.9.8.1735",
    );
    assert.equal(
      normalizeDoi("http://dx.doi.org/10.48550/arXiv.1706.03762"),
      "10.48550/arxiv.1706.03762",
    );
    assert.equal(normalizeDoi("10.1038/nature14539."), "10.1038/nature14539");
    assert.equal(normalizeDoi("(10.1038/nature14539);"), "10.1038/nature14539");
    assert.equal(
      normalizeDoi("10.1016/S0140-6736(16)31872-4)."),
      "10.1016/s0140-6736(16)31872-4",
    );
    assert.equal(
      normalizeDoi("10.1016/0005-2736(84)"),
      "10.1016/0005-2736(84)",
    );
    assert.equal(
      normalizeDoi("https://doi.org/10.1007%2F978-3-319-24574-4_28"),
      "10.1007/978-3-319-24574-4_28",
    );
    assert.equal(normalizeDoi("10.1000/%E0%A4%A"), "10.1000/%e0%a4%a");
    assert.equal(isDoi("10.1038/nature14539"), true);
    assert.equal(isDoi("n/a"), false);
    assert.equal(isDoi("10.1038/../nature14539"), false);
    assert.equal(isDoi("10.1038/./nature14539"), false);
    assert.equal(isDoi("10.1038/nature14539/.."), false);
    assert.equal(isDoi("10.1038/a.b..c"), true);
  });
});

describe("titleSimilarity", () => {
  it("accepts an abbreviated word of the same title", () => {
    assert.ok(
      titleSimilarity("Generative Adversarial Nets", [
        "Generative Adversarial Networks",
      ]) >= 0.9,
    );
  });

  it("rejects a famous title with one content word swapped", () => {
    assert.ok(
      titleSimilarity("Deep Residual Learning for Video Recognition", [
        "Deep Residual Learning for Image Recognition",
      ]) < 0.9,
    );
  });

  it("lets a claimed title without the record's subtitle match", () => {
    assert.ok(
      titleSimilarity("Prospect Theory", [
        "Prospect Theory: An Analysis of Decision under Risk",
      ]) >= 0.9,
    );
    assert.ok(
      titleSimilarity("Array programming with NumPy", [
        "Array programming with NumPy: a review of the library",
      ]) >= 0.9,
    );
    assert.ok(
      titleSimilarity("U-Net", [
        "U-Net: Convolutional Networks for Biomedical Image Segmentation",
      ]) < 0.8,
    );
  });

  it("keeps a claimed title that adds a subtitle the record lacks partial", () => {
    const score = titleSimilarity(
      "Prospect Theory: A Field Study of Insurance Choices",
      ["Prospect Theory"],
    );
    assert.ok(score >= 0.8 && score < 0.9, String(score));
    const scored = scoreRecord(
      { title: "Array programming with NumPy: lessons from ten years" },
      work({ title: "Array programming with NumPy" }),
    );
    assert.equal(scored.fields[0].status, "partial");
  });

  it("needs four letters for a prefix match unless the abbreviation is known", () => {
    assert.ok(
      titleSimilarity("Generative Adversarial Nets", [
        "Generative Adversarial Networks",
      ]) >= 0.9,
    );
    assert.ok(
      titleSimilarity("Car Detection", ["Cartography Detection"]) < 0.9,
    );
    assert.ok(
      titleSimilarity("Optimization Methods", ["Optim Methods"]) >= 0.9,
    );
  });

  it("keeps CJK and Cyrillic titles", () => {
    assert.equal(normalize("深度学习：综述"), "深度学习 综述");
    assert.equal(normalize("Глубокое обучение!"), "глубокое обучение");
    assert.equal(titleSimilarity("深度学习综述", ["深度学习综述"]), 1);
    assert.ok(titleSimilarity("深度学习综述", ["量子计算导论"]) < 0.5);
    assert.equal(normalize("?!…"), "");
  });

  it("uses alternate titles", () => {
    assert.equal(
      titleSimilarity("Long Short-Term Memory", [
        "LSTM",
        "Long short-term memory",
      ]),
      1,
    );
  });
});

describe("authors", () => {
  it("reads the surname from either name order", () => {
    assert.equal(surname("LeCun, Y."), "lecun");
    assert.equal(surname("Yann LeCun"), "lecun");
    assert.equal(surname("Martin Luther King Jr."), "king");
    assert.equal(surname("J. D. Watson"), "watson");
    assert.equal(surname("Smith JA"), "smith");
    assert.equal(surname("van der Walt SJ"), "van der walt".split(" ").pop());
    assert.equal(surname("Smith J.A."), "smith");
    assert.equal(surname("Kaiming He"), "he");
    assert.equal(surname("Иванов ИИ"), "иванов");
    assert.equal(surname("Wei HE"), "wei");
    assert.equal(surname("Jun-Yan ZHU"), "zhu");
    assert.equal(surname("ZHU JY"), "jy");
    assert.equal(surname("Basu PK"), "basu");
  });

  it("scores the share of claimed authors found on the record", () => {
    const record = work({
      title: "Array programming with NumPy",
      authors: [
        "Charles R. Harris",
        "Stéfan J. van der Walt",
        "K. Jarrod Millman",
      ],
    });
    const full = scoreRecord(
      {
        title: "Array programming with NumPy",
        authors: ["Harris, C. R.", "Stefan van der Walt"],
      },
      record,
    );
    assert.deepEqual(
      full.fields.find((item) => item.field === "authors"),
      {
        field: "authors",
        status: "match",
        score: 1,
        claimed: "Harris, C. R.; Stefan van der Walt",
        found: record.authors.join("; "),
      },
    );
    const half = scoreRecord(
      {
        title: "Array programming with NumPy",
        authors: ["C. Harris", "A. Nobody"],
      },
      record,
    );
    assert.equal(
      half.fields.find((item) => item.field === "authors")?.status,
      "partial",
    );
    const none = scoreRecord(
      {
        title: "Array programming with NumPy",
        authors: ["A. Nobody", "B. Someone", "C. Harris"],
      },
      record,
    );
    assert.equal(
      none.fields.find((item) => item.field === "authors")?.status,
      "mismatch",
    );
  });

  it("keeps unchecked authors unknown when the record ends in et al.", () => {
    const record = work({
      title: "ImageNet classification",
      authors: ["Krizhevsky", "et al."],
    });
    const claimed = {
      title: record.title,
      authors: ["Alex Krizhevsky", "Fake Person"],
    };
    const incomplete = scoreRecord(claimed, record);
    assert.equal(
      incomplete.fields.find((item) => item.field === "authors")?.status,
      "unknown",
    );
    const complete = scoreRecord(
      { title: record.title, authors: ["Alex Krizhevsky", "et al."] },
      record,
    );
    assert.equal(
      complete.fields.find((item) => item.field === "authors")?.status,
      "match",
    );
  });

  it("does not let one common surname on a short record match the wrong authors", () => {
    const record = work({
      title: "Deep Learning: What's Next",
      authors: ["Wei Li"],
    });
    const scored = scoreRecord(
      { title: "Deep learning", authors: ["Andrew Ng", "Fei-Fei Li"] },
      record,
    );
    assert.equal(
      scored.fields.find((item) => item.field === "authors")?.status,
      "mismatch",
    );
    const swapped = scoreRecord(
      {
        title: "Deep learning",
        authors: ["Andrew Ng", "Fei-Fei Li", "Yann LeCun"],
      },
      record,
    );
    assert.equal(
      swapped.fields.find((item) => item.field === "authors")?.status,
      "mismatch",
    );
  });

  it("matches an all-caps family name after a given name either way", () => {
    const record = work({
      title: "Some paper",
      authors: ["Wei He", "Jun-Yan Zhu", "Prabir K. Basu"],
    });
    const scored = scoreRecord(
      { title: "Some paper", authors: ["Wei HE", "Jun-Yan ZHU", "Basu PK"] },
      record,
    );
    assert.equal(scored.fields[1].status, "match");
    const wrong = scoreRecord(
      { title: "Some paper", authors: ["Basu PK", "Smith JA"] },
      work({ title: "Some paper", authors: ["Prabir K. Basu", "Ja Kim"] }),
    );
    assert.equal(wrong.fields[1].status, "partial");
  });

  it("needs the given name to agree before reading a caps token as the surname", () => {
    const status = (claimed: string[], found: string[]) =>
      scoreRecord(
        { title: "Some paper", authors: claimed },
        work({ title: "Some paper", authors: found }),
      ).fields[1].status;
    assert.equal(status(["Smith MA"], ["Wei Ma"]), "mismatch");
    assert.equal(status(["Brown LI"], ["Xiao Li"]), "mismatch");
    assert.equal(status(["Jones YU"], ["Kai Yu"]), "mismatch");
    assert.equal(status(["Miller WU"], ["Yi Wu"]), "mismatch");
    assert.equal(
      status(["Smith MA", "Jones KL"], ["Wei Ma", "Karen Jones"]),
      "mismatch",
    );
    assert.equal(status(["Wei HE"], ["Kaiming He"]), "mismatch");
    assert.equal(status(["Wei HE"], ["Wei He"]), "match");
    assert.equal(status(["Smith MA"], ["S. Ma"]), "mismatch");
    assert.equal(status(["MA Smith"], ["S. Ma"]), "mismatch");
    assert.equal(status(["J.A. Smith"], ["S. Ja"]), "mismatch");
    assert.equal(status(["J.A. Smith"], ["Jane A. Smith"]), "match");
    assert.equal(status(["Smith MA"], ["Mary A. Smith"]), "match");
    assert.equal(status(["Jun-Yan ZHU"], ["Jun-Yan Zhu"]), "match");
  });

  it("reads an all-caps first token as the family name", () => {
    const status = (claimed: string[], found: string[]) =>
      scoreRecord(
        { title: "Some paper", authors: claimed },
        work({ title: "Some paper", authors: found }),
      ).fields[1].status;
    assert.equal(surname("ZHANG Wei"), "zhang");
    assert.equal(status(["ZHANG Wei"], ["Wei Zhang"]), "match");
    assert.equal(status(["ZHANG Wei"], ["Wei Liu"]), "mismatch");
    assert.equal(status(["LI Wei"], ["Wei Li"]), "match");
    assert.equal(status(["LI Wei"], ["Xiao Li"]), "mismatch");
  });

  it("needs every claimed author on a complete record", () => {
    const shannon = scoreRecord(
      {
        title: "A Mathematical Theory of Communication",
        authors: ["C. E. Shannon", "John Fakeman", "Mary Inventa"],
        year: 1948,
      },
      work({
        title: "A Mathematical Theory of Communication",
        authors: ["Claude E. Shannon"],
        year: 1948,
      }),
    );
    assert.notEqual(shannon.fields[1].status, "match");
    assert.ok(disagreements(shannon).some((item) => item.field === "authors"));
    const lecun = scoreRecord(
      {
        title: "Deep learning",
        authors: ["Yann LeCun", "John Fakeman"],
        year: 2015,
      },
      work({
        title: "Deep learning",
        authors: [
          "Yann LeCun",
          "Yoshua Bengio",
          "Geoffrey Hinton",
          "Xiao Ying",
        ],
        year: 2015,
      }),
    );
    assert.ok(disagreements(lecun).some((item) => item.field === "authors"));
  });

  it("compares given names when both sides have one", () => {
    const status = (claimed: string[], found: string[]) =>
      scoreRecord(
        { title: "Some paper", authors: claimed },
        work({ title: "Some paper", authors: found }),
      ).fields[1].status;
    assert.equal(status(["Andrew LeCun"], ["Yann LeCun"]), "mismatch");
    assert.equal(status(["Wei He"], ["Kaiming He"]), "mismatch");
    assert.equal(status(["Y. LeCun"], ["Yann LeCun"]), "match");
    assert.equal(status(["LeCun"], ["Yann LeCun"]), "match");
    assert.equal(status(["Jarrod Millman"], ["K. Jarrod Millman"]), "match");
    assert.equal(status(["Lukasz Kaiser"], ["Łukasz Kaiser"]), "match");
    assert.equal(status(["Alex Smith"], ["Alexander Smith"]), "match");
  });

  it("treats missing authors and years as unknown, not mismatch", () => {
    const scored = scoreRecord(
      { title: "Deep learning" },
      work({ title: "Deep learning", authors: ["Yann LeCun"], year: 2015 }),
    );
    assert.deepEqual(
      scored.fields.map((item) => [item.field, item.status]),
      [
        ["title", "match"],
        ["authors", "unknown"],
        ["year", "unknown"],
        ["venue", "unknown"],
      ],
    );
  });
});

describe("year band", () => {
  it("passes one year off and fails two", () => {
    const record = work({ title: "Deep learning", year: 2015 });
    assert.equal(
      scoreRecord({ title: "Deep learning", year: 2016 }, record).fields[2]
        .status,
      "partial",
    );
    assert.equal(
      scoreRecord({ title: "Deep learning", year: 2017 }, record).fields[2]
        .status,
      "mismatch",
    );
  });
});

describe("venue", () => {
  it("accepts acronyms and containment", () => {
    assert.equal(
      venueSimilarity("JMLR", "Journal of Machine Learning Research"),
      1,
    );
    assert.equal(venueSimilarity("Nature", "Nature"), 1);
    assert.equal(
      venueSimilarity(
        "Proceedings of the National Academy of Sciences",
        "Proceedings of the National Academy of Sciences of the United States of America",
      ),
      1,
    );
    assert.ok(venueSimilarity("Econometrica", "The Lancet") < 0.5);
  });
});

describe("rank", () => {
  it("prefers the record whose year agrees over a repost", () => {
    const reference = {
      title: "Attention Is All You Need",
      authors: ["Ashish Vaswani"],
      year: 2017,
    };
    const ranked = rank(reference, [
      work({
        doi: "10.65215/repost",
        title: "Attention Is All You Need",
        authors: ["Ashish Vaswani"],
        year: 2025,
      }),
      work({
        source: "openalex",
        doi: "10.48550/arxiv.1706.03762",
        title: "Attention Is All You Need",
        authors: ["Ashish Vaswani"],
        year: 2017,
      }),
    ]);
    assert.equal(ranked[0].record.doi, "10.48550/arxiv.1706.03762");
  });
});

describe("rank keeps records without a DOI apart", () => {
  it("does not merge two DOI-less records with the same title", () => {
    const reference = {
      title: "ImageNet Classification with Deep Convolutional Neural Networks",
      authors: ["Alex Krizhevsky", "Ilya Sutskever", "Geoffrey Hinton"],
      year: 2012,
    };
    const ranked = rank(reference, [
      work({
        source: "crossref",
        doi: "10.1145/3065386",
        title: reference.title,
        authors: ["Alex Krizhevsky", "Ilya Sutskever", "Geoffrey E. Hinton"],
        year: 2017,
      }),
      work({
        source: "openalex",
        title: reference.title,
        authors: ["Unrelated Person"],
        year: 2012,
      }),
      work({
        source: "openalex",
        title: reference.title,
        authors: ["Alex Krizhevsky", "Ilya Sutskever", "Geoffrey E. Hinton"],
        year: 2012,
      }),
    ]);
    assert.equal(ranked.length, 3);
    assert.deepEqual(
      [ranked[0].record.source, ranked[0].record.year],
      ["openalex", 2012],
    );
  });
});

describe("record parsing", () => {
  it("reads a Crossref work", () => {
    const record = fromCrossref({
      DOI: "10.1038/NATURE14539",
      title: ["Deep learning"],
      subtitle: ["A review"],
      author: [{ given: "Yann", family: "LeCun" }, { name: "Consortium" }],
      issued: { "date-parts": [[2015, 5, 27]] },
      "container-title": ["Nature"],
    });
    assert.deepEqual(record, {
      source: "crossref",
      doi: "10.1038/nature14539",
      title: "Deep learning",
      altTitles: ["Deep learning: A review"],
      authors: ["Yann LeCun", "Consortium"],
      year: 2015,
      venue: "Nature",
    });
    assert.equal(fromCrossref({ DOI: "10.1/x" }), undefined);
  });

  it("reads an OpenAlex work", () => {
    const record = fromOpenAlex({
      doi: "https://doi.org/10.48550/arxiv.1706.03762",
      display_name: "Attention Is All You Need",
      publication_year: 2017,
      authorships: [
        { author: { display_name: "Ashish Vaswani" } },
        { raw_author_name: "Noam Shazeer", author: {} },
      ],
      primary_location: {
        source: { display_name: "arXiv (Cornell University)" },
      },
    });
    assert.deepEqual(record, {
      source: "openalex",
      doi: "10.48550/arxiv.1706.03762",
      title: "Attention Is All You Need",
      altTitles: [],
      authors: ["Ashish Vaswani", "Noam Shazeer"],
      year: 2017,
      venue: "arXiv (Cornell University)",
    });
  });
});

describe("East Asian names", () => {
  it("writes a Crossref CJK name family first and matches it", () => {
    const record = fromCrossref({
      DOI: "10.36012/pmr.v2i5.2760",
      title: ["我国医学科学评价领域研究结构现状分析"],
      author: [
        { given: "克宇", family: "姚" },
        { given: "曼", family: "高" },
      ],
      issued: { "date-parts": [[2020]] },
    });
    assert.deepEqual(record?.authors, ["姚克宇", "高曼"]);
    const scored = scoreRecord(
      {
        title: "我国医学科学评价领域研究结构现状分析",
        authors: ["姚克宇", "高曼"],
        year: 2020,
      },
      record as WorkRecord,
    );
    assert.equal(scored.fields[1].status, "match");
  });
});

describe("East Asian name strings", () => {
  it("matches a CJK author inside a record that packs several names into one field", () => {
    const record = work({
      title: "疼痛门诊患者的护理安全隐患分析及应对对策分析研究",
      authors: ["洪正霞，许兰许颖"],
    });
    const scored = scoreRecord(
      { title: record.title, authors: ["洪正霞"] },
      record,
    );
    assert.equal(scored.fields[1].status, "match");
    const other = scoreRecord(
      { title: record.title, authors: ["王小明"] },
      record,
    );
    assert.equal(other.fields[1].status, "mismatch");
  });
});

describe("queries", () => {
  it("builds the bibliographic query from title, three surnames and year", () => {
    assert.equal(
      bibliographic({
        title: "Deep learning",
        authors: ["Yann LeCun", "Yoshua Bengio", "Geoffrey Hinton", "X Y"],
        year: 2015,
      }),
      "Deep learning lecun bengio hinton 2015",
    );
  });

  it("anchors the fallback on the first author, a year band and two key words", () => {
    assert.deepEqual(keywords("Generative Adversarial Nets"), [
      "adversarial",
      "generative",
    ]);
    assert.equal(
      authorAnchoredFilter({
        title: "Generative Adversarial Nets",
        authors: ["Ian Goodfellow"],
        year: 2014,
      }),
      "raw_author_name.search:goodfellow,publication_year:2013-2015,title.search:adversarial generative",
    );
    assert.equal(
      authorAnchoredFilter({ title: "Generative Adversarial Nets" }),
      undefined,
    );
  });
});

describe("threshold edges", () => {
  const title = (claimed: string, found: string) =>
    scoreRecord({ title: claimed }, work({ title: found })).fields[0];

  it("calls a title at exactly TITLE_CLOSE partial and just under it a mismatch", () => {
    assert.equal(titleSimilarity("abcdefghij", ["abcdefgxyj"]), TITLE_CLOSE);
    assert.equal(title("abcdefghij", "abcdefgxyj").status, "partial");
    assert.ok(titleSimilarity("abcdefghij", ["abcdefgxyz"]) < TITLE_CLOSE);
    assert.equal(title("abcdefghij", "abcdefgxyz").status, "mismatch");
  });

  it("caps a subtitle-only match just under TITLE_MATCH so it stays partial", () => {
    const score = titleSimilarity(
      "Prospect Theory: A Field Study of Insurance Choices",
      ["Prospect Theory"],
    );
    assert.equal(score, Math.round((TITLE_MATCH - 0.001) * 1000) / 1000);
    assert.equal(
      title(
        "Prospect Theory: A Field Study of Insurance Choices",
        "Prospect Theory",
      ).status,
      "partial",
    );
  });

  it("needs half of the claimed authors and the first one to call authors partial", () => {
    const record = work({
      title: "Array programming with NumPy",
      authors: ["Charles R. Harris", "K. Jarrod Millman"],
    });
    const status = (authors: string[]) =>
      scoreRecord({ title: "Array programming with NumPy", authors }, record)
        .fields[1].status;
    assert.equal(AUTHOR_MATCH, 0.5);
    assert.equal(status(["C. Harris", "A. Nobody"]), "partial");
    assert.equal(status(["A. Nobody", "C. Harris"]), "mismatch");
    assert.equal(status(["C. Harris", "A. Nobody", "B. Someone"]), "mismatch");
  });
});
