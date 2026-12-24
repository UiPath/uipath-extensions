import assert from "node:assert/strict";
import { test } from "node:test";
import readableTextFunction, { MAX_HTML_CHARS, readableText } from "../functions/readable-text.ts";

const textOf = (html: string): string => readableText(html).text;
const long = (topic: string): string =>
  `This paragraph about ${topic} is long enough to count, it has commas, and it reads like the body of an article.`;

const page = `<!doctype html><html><head><title>Site | How bees fly</title>
<meta property="og:title" content="How bees fly">
<style>p{color:red}</style><script>var x="<p>${long("scripts")}</p>"</script></head>
<body><header><a href="/">Home</a><nav><ul><li><a href="/a">News</a></li><li><a href="/b">Sport</a></li></ul></nav></header>
<div id="wrap"><div class="sidebar"><p>${long("the newsletter")}</p></div>
<article><header><h1>How bees fly</h1><p class="byline">By Ana Lima</p></header>
<p>Bees beat their wings about 230 times a second, which is much faster than their size suggests, and that speed keeps them in the air.</p>
<h2>Small wings, big effort</h2>
<p>The wing sweeps back and forth in a short arc.<br>Each sweep makes a small whirl of air, a <a href="/vortex">vortex</a>, that lifts the bee &amp; its load.</p>
<ul><li>Short strokes</li><li>Fast <b>beats</b></li></ul>
<pre><code>lift = 0.5 * rho * v^2
  * area</code></pre>
<table><tr><th>Insect</th><th>Beats</th></tr><tr><td>Bee</td><td>230</td></tr></table>
<div class="related"><ul><li><a href="/1">Why wasps sting</a></li><li><a href="/2">Ants at war</a></li></ul></div>
<div class="share-buttons"><button>Share</button></div>
</article></div>
<footer><p>${long("copyright")}</p></footer></body></html>`;

test("a page keeps its article and drops the furniture around it", () => {
  assert.deepEqual(readableText(page), {
    title: "How bees fly",
    text: [
      "How bees fly",
      "By Ana Lima",
      "Bees beat their wings about 230 times a second, which is much faster than their size suggests, and that speed keeps them in the air.",
      "Small wings, big effort",
      "The wing sweeps back and forth in a short arc.\nEach sweep makes a small whirl of air, a vortex, that lifts the bee & its load.",
      "- Short strokes\n- Fast beats",
      "lift = 0.5 * rho * v^2\n  * area",
      "Insect | Beats\nBee | 230",
    ].join("\n\n"),
    characterCount: 401,
  });
  assert.equal(readableText(page).text.length, 401);
});

test("the title comes from og:title, then the title tag, then the first h1", () => {
  assert.equal(readableText('<head><title>T</title><meta property="OG:Title" content=" Social  title "></head><h1>H</h1>').title, "Social title");
  assert.equal(readableText("<head><title> Page\n title </title></head><h1>H</h1>").title, "Page title");
  assert.equal(readableText("<body><h1>First <em>heading</em></h1><h1>Second</h1></body>").title, "First heading");
  assert.equal(readableText("<p>no title here</p>").title, "");
  assert.equal(readableText("<h1><h1></h1></h1><h1>Later <b>one</b></h1><h1>Last</h1>").title, "Later one");
  assert.equal(readableText(`<title>${"t".repeat(1000)}</title>`).title.length, 300);
  assert.equal(readableText("<body><svg><title>Icon</title></svg><nav><h1>Menu</h1></nav><h1>Real</h1></body>").title, "Real");
});

test("the element with the best paragraphs wins over a larger block of links", () => {
  const html = `<body>
    <div id="links">${'<a href="/x">A long link label, with a comma, that goes on</a> '.repeat(40)}</div>
    <div id="story"><p>${long("rivers")}</p><p>${long("lakes")}</p></div>
  </body>`;
  assert.equal(textOf(html), `${long("rivers")}\n\n${long("lakes")}`);
});

test("sections that share one parent are kept together", () => {
  const html = `<body><div class="menu"><p>${long("menus")}</p></div><div id="post">
    <section><h2>One</h2><p>${long("one")}</p></section>
    <section><h2>Two</h2><p>${long("two")}</p></section>
    <section><h2>Three</h2><p>${long("three")}</p></section>
  </div></body>`;
  assert.equal(textOf(html), ["One", long("one"), "Two", long("two"), "Three", long("three")].join("\n\n"));
});

test("a page without paragraphs falls back to the article, the main element or the body", () => {
  assert.equal(textOf("<body><nav>Menu</nav><article>Short one</article><article>The longer article text</article></body>"), "The longer article text");
  assert.equal(textOf('<body><div>Side</div><div role="main">Main text</div></body>'), "Main text");
  assert.equal(textOf("<body><div>Side</div><main>Main text</main></body>"), "Main text");
  assert.equal(textOf("<body><div>One</div><div>Two</div></body>"), "One\n\nTwo");
  assert.equal(textOf("just text, no tags"), "just text, no tags");
  assert.equal(textOf("<p>short</p>"), "short");
});

test("hidden parts and page furniture are dropped", () => {
  const keep = `<p>${long("the kept part")}</p>`;
  const drops = [
    "<script>alert('x, y, z')</script>",
    "<style>.a{b:c}</style>",
    "<noscript><p>Turn on JavaScript, please, to see this page as it was meant to be seen.</p></noscript>",
    "<template><p>template text</p></template>",
    "<nav><p>nav text</p></nav>",
    "<aside><p>aside text</p></aside>",
    "<footer><p>footer text</p></footer>",
    "<form><p>form text</p><input value='typed'><textarea>area</textarea><select><option>opt</option></select></form>",
    "<button>Click</button>",
    "<svg><text>svg text</text></svg>",
    "<iframe>frame text</iframe>",
    "<p hidden>hidden text</p>",
    '<div aria-hidden="true">aria hidden</div>',
    '<div role="navigation">role nav</div>',
    '<div role="Banner">role banner</div>',
    '<div class="cookie-banner">We use cookies</div>',
    '<div id="sidebar">Side</div>',
    '<div class="post__share">Share this</div>',
    '<div class="story-related">More stories</div>',
    "<title>Tab title</title>",
    '<div class="ad">Buy now</div>',
    '<div class="comments">First!</div>',
    '<ul class="breadcrumb"><li>Home</li></ul>',
  ];
  for (const drop of drops) {
    assert.equal(textOf(`<body><div>${keep}${drop}</div></body>`), long("the kept part"), drop);
    assert.equal(textOf(`<body><div>${drop}${keep}</div></body>`), long("the kept part"), drop);
  }
});

test("a class name that only contains a furniture word, or also names content, is kept", () => {
  for (const name of ["shadow", "address", "headline", "broadband", "upload", "article-footer-content", "main-nav-content"]) {
    assert.equal(textOf(`<body><div class="${name}">kept</div></body>`), "kept", name);
  }
  assert.equal(textOf('<body class="sidebar"><main class="menu"><article id="comments">kept</article></main></body>'), "kept");
});

test("a header is kept inside an article and dropped outside one", () => {
  assert.equal(textOf("<body><header>Site name</header><article><header><h1>Title</h1></header><p>Body</p></article></body>"), "Title\n\nBody");
  assert.equal(textOf("<body><header>Site name</header><main><header>Kept</header></main></body>"), "Kept");
});

test("a block that is mostly links is dropped from the main text, and a few links are kept", () => {
  const body = `<p>${long("links")}</p>`;
  const related = '<ul><li><a href="/1">More, one</a></li><li><a href="/2">More, two</a></li><li><a href="/3">More, three</a></li></ul>';
  assert.equal(textOf(`<article>${body}${related}</article>`), long("links"));
  assert.equal(textOf(`<article>${body}<ul><li><a href="/1">One</a> is first</li><li><a href="/2">Two</a></li></ul></article>`), `${long("links")}\n\n- One is first\n- Two`);
  assert.equal(textOf(`<article>${body}<p>See <a href="/a">this</a>, <a href="/b">that</a> and <a href="/c">those</a> for more detail on it.</p></article>`), `${long("links")}\n\nSee this, that and those for more detail on it.`);
});

test("text is spaced by its blocks", () => {
  assert.equal(textOf("<div>one<div>two</div>three</div>"), "one\n\ntwo\n\nthree");
  assert.equal(textOf("<p>a <b>b</b><i>c</i> <span> d </span>e</p>"), "a bc d e");
  assert.equal(textOf("<p>  lots \n\t of   space  </p>"), "lots of space");
  assert.equal(textOf("<p>one<br>two<br/><br>three</p>"), "one\ntwo\n\nthree");
  assert.equal(textOf("<h1>Head</h1><p>Body</p>"), "Head\n\nBody");
  assert.equal(textOf("<ul><li>a</li><li></li><li>b<ul><li>c</li></ul></li></ul><p>after</p>"), "- a\n- b\n- c\n\nafter");
  assert.equal(textOf("<ol><li><p>para one</p><p>para two</p></li></ol>"), "- para one\n\npara two");
  assert.equal(textOf("<table><tr><td>a</td><td></td><td>c</td></tr><tr><td><p>x</p></td><td>y</td></tr></table>"), "a | | c\n\nx\n\ny");
  assert.equal(textOf("<table><tr><td></td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table><p>after</p>"), "| b\nc | d\n\nafter");
  assert.equal(textOf("<ul><li>a</li></ul><table><tr><td>b</td></tr></table>"), "- a\n\nb");
  assert.equal(textOf('<p>pic <img alt="alt text" src="x.png"> end</p>'), "pic end");
  assert.equal(textOf("<blockquote>quoted</blockquote><hr><p>next</p>"), "quoted\n\nnext");
});

test("pre keeps its lines and spaces", () => {
  assert.equal(textOf("<pre>\n  a\n    b\n\n  c  \n</pre>"), "  a\n    b\n\n  c");
  assert.equal(textOf("<pre><code>if (a &lt; b) {<br>  go();\n}</code></pre>"), "if (a < b) {\n  go();\n}");
  assert.equal(textOf("<p>x</p><pre>  </pre><p>y</p>"), "x\n\ny");
  assert.equal(textOf("<pre>a<script>b</script>c</pre>"), "ac");
});

test("entities are decoded and markup in text stays text", () => {
  assert.equal(textOf("<p>a &lt;b&gt; &amp; &quot;c&quot; &#233; &#x1F600; &nbsp;d</p>"), 'a <b> & "c" é 😀 d');
  assert.equal(textOf("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>"), "<script>alert(1)</script>");
  assert.equal(textOf("<p>5 < 6 and 7 > 3</p>"), "5 < 6 and 7 > 3");
});

test("broken HTML still gives its text", () => {
  assert.equal(textOf("<div><p>one<p>two</div>"), "one\n\ntwo");
  assert.equal(textOf("<div><b>bold <i>both</b> italic</i></div>"), "bold both italic");
  assert.equal(textOf("<ul><li>a<li>b<li>c</ul>"), "- a\n- b\n- c");
  assert.equal(textOf("</div></p>text</span>"), "text");
  assert.equal(textOf("<div>unclosed <span>deep"), "unclosed deep");
  assert.equal(textOf("<!-- a comment --><p>shown</p><!-- unclosed"), "shown");
  assert.equal(textOf(""), "");
  assert.equal(textOf("   \n  "), "");
  assert.equal(textOf("<script>never closed"), "");
});

test("names that look like object properties are plain tags and attributes", () => {
  assert.equal(textOf("<constructor>a</constructor><valueOf>b</valueOf><toString class='__proto__' id='constructor'>c</toString>"), "a\n\nb\n\nc");
});

test("large and hostile pages finish quickly", () => {
  const cases: Record<string, string> = {
    "unclosed nested divs": `${"<div>".repeat(150_000)}<p>${long("depth")}</p>`,
    "closed nested divs": `${"<div>".repeat(80_000)}x${"</div>".repeat(80_000)}`,
    "unclosed table sections": "<thead>x".repeat(120_000),
    "stray closing tags": "<div></x>".repeat(110_000),
    "many paragraphs": "<p>a, b</p>".repeat(90_000),
    "many list items": "<li>x".repeat(190_000),
    "many line breaks": `${"<div>".repeat(500)}${"a<br>".repeat(190_000)}`,
    "many attributes": `<p ${"a=1 ".repeat(240_000)}>x</p>`,
    "many classes": `<p class="${"ad ".repeat(300_000)}">x</p>`,
    "open brackets": "<".repeat(MAX_HTML_CHARS),
    "open comments": "<!--".repeat(250_000),
    "nested links": '<a href="x">'.repeat(80_000),
    "nested empty headings": "<h1><b>".repeat(140_000),
    "spaces inside pre": `<pre>${" ".repeat(900_000)}x</pre>`,
    "spaces inside text": `<p>a${" ".repeat(450_000)}b${"\n ".repeat(200_000)}c</p>`,
  };
  for (const [name, html] of Object.entries(cases)) {
    assert.ok(html.length <= MAX_HTML_CHARS, name);
    const start = performance.now();
    const output = readableText(html);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 5000, `${name} took ${Math.round(elapsed)} ms`);
    assert.equal(output.characterCount, output.text.length, name);
  }
  assert.equal(textOf(cases["unclosed nested divs"] as string), long("depth"));
});

test("the input is capped", () => {
  const at = `<p>${"x".repeat(MAX_HTML_CHARS - 7)}</p>`;
  assert.equal(readableText(at).characterCount, MAX_HTML_CHARS - 7);
  assert.throws(() => readableText(`${at} `), { errorCode: "INPUT_TOO_LARGE" });
});

test("the handler returns the title, the text and its length", async () => {
  const output = await readableTextFunction.handler({ html: "<title>T</title><p>Hello <b>there</b></p>" }, {} as never);
  assert.deepEqual(output, { title: "T", text: "Hello there", characterCount: 11 });
});
