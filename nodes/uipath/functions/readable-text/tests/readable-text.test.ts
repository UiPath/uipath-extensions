import assert from "node:assert/strict";
import { test } from "node:test";
import readableTextFunction, { countCharacters, MAX_HTML_CHARS, readableText } from "../functions/readable-text.ts";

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
  assert.deepEqual(readableText("<h1>Visible<span hidden>Internal</span></h1>"), { title: "Visible", text: "Visible", characterCount: 7 });
  assert.equal(readableText('<h1>Shown <i aria-hidden="true">x</i><b class="ad">y</b><button>z</button> part</h1>').title, "Shown part");
  assert.equal(readableText("<head><title>Tab <b>title</b></title></head>").title, "Tab title");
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

test("a section that scores less than its sibling is kept with it, under their heading", () => {
  const plain = "One more paragraph, with a comma, that is long enough to count";
  const install = `<div id="install"><p>${long("installing")}</p><p>${long("upgrading")}</p></div>`;
  const html = `<body><div id="doc"><h1>Guide</h1>${install}<div id="configure"><p>${plain}</p></div></div></body>`;
  assert.equal(textOf(html), ["Guide", long("installing"), long("upgrading"), plain].join("\n\n"));
  // The same one level up, and a sibling without a paragraph that scores changes nothing.
  assert.equal(textOf(`<body><div><div>${install}</div><div id="configure"><p>${plain}</p></div></div></body>`), [long("installing"), long("upgrading"), plain].join("\n\n"));
  assert.equal(textOf(`<body><div>${install}<div><p>Too short.</p></div><div>Not a paragraph, though it is long enough to be one.</div></div></body>`), [long("installing"), long("upgrading")].join("\n\n"));
  // A heading or a plain paragraph beside the best block is part of the same text.
  const quote = `<blockquote><p>${long("the first quote")}</p><p>${long("the second quote")}</p></blockquote>`;
  assert.equal(
    textOf(`<div class="post"><h1>T</h1><p>A short intro line that is long enough.</p>${quote}<p>A short outro line that is long enough.</p></div>`),
    ["T", "A short intro line that is long enough.", long("the first quote"), long("the second quote"), "A short outro line that is long enough."].join("\n\n"),
  );
  assert.equal(textOf(`<div><h2>Quote of the day</h2>${quote}</div>`), ["Quote of the day", long("the first quote"), long("the second quote")].join("\n\n"));
  assert.equal(textOf(`<div><p>Short.</p><h2> </h2>${quote}</div>`), [long("the first quote"), long("the second quote")].join("\n\n"));
  // A paragraph of 25 characters or more beside the best block counts, with no heading there.
  assert.equal(
    textOf(`<div class="post"><p>Here is what she told us last week.</p>${quote}<p>We will follow up with more soon.</p></div>`),
    ["Here is what she told us last week.", long("the first quote"), long("the second quote"), "We will follow up with more soon."].join("\n\n"),
  );
  // A line that scores under a fifth of the text is not pulled in.
  const story = `<div id="story">${[1, 2, 3, 4, 5].map((n) => `<p>${long(`part ${n}`)}</p>`).join("")}</div>`;
  assert.equal(textOf(`<body>${story}<div id="promo"><p>${plain}</p></div></body>`), [1, 2, 3, 4, 5].map((n) => long(`part ${n}`)).join("\n\n"));
});

test("sections that share one parent are kept together", () => {
  const html = `<body><div class="menu"><p>${long("menus")}</p></div><div id="post">
    <section><h2>One</h2><p>${long("one")}</p></section>
    <section><h2>Two</h2><p>${long("two")}</p></section>
    <section><h2>Three</h2><p>${long("three")}</p></section>
  </div></body>`;
  assert.equal(textOf(html), ["One", long("one"), "Two", long("two"), "Three", long("three")].join("\n\n"));
});

test("a list or a table is kept whole when one item or cell holds the best paragraph", () => {
  const long = "This text is long enough to be a paragraph";
  assert.equal(textOf(`<main><ol><li><p>${long}</p></li><li>short</li></ol></main>`), `- ${long}\n- short`);
  assert.equal(textOf(`<main><ul><li>first</li><li><p>${long}</p><p>${long}</p></li><li>last</li></ul></main>`), `- first\n- ${long}\n\n${long}\n\n- last`);
  assert.equal(textOf(`<dl><dt>Term</dt><dd><p>${long}</p></dd><dt>Other</dt><dd>short</dd></dl>`), `Term\n\n${long}\n\nOther\n\nshort`);
  assert.equal(textOf(`<table><tr><td>a</td><td><p>${long}</p></td></tr><tr><td>b</td><td>c</td></tr></table>`), `a | ${long}\nb | c`);
  assert.equal(textOf(`<div><ul><li><ul><li><p>${long}</p></li><li>inner</li></ul></li><li>outer</li></ul></div>`), `- ${long}\n- inner\n- outer`);
  assert.equal(textOf(`<table><tr><td><ul><li><p>${long}</p></li><li>two</li></ul></td><td>cell</td></tr><tr><td>next</td></tr></table>`), `${long} two | cell\nnext`);
  // A cell with a heading or several paragraphs lays out the page, as in an HTML email. It is
  // the text, and the menu cell beside it is not joined to it.
  assert.equal(textOf(`<table><tr><td><a>Home</a></td><td><h1>T</h1><p>${long}</p><p>${long}</p></td></tr></table>`), `T\n\n${long}\n\n${long}`);
  assert.equal(
    textOf(`<table><tr><td><table><tr><td>logo</td></tr><tr><td><p>${long}</p><p>${long}</p><table><tr><td>Item</td><td>Price</td></tr></table></td></tr></table></td></tr></table>`),
    `${long}\n\n${long}\n\nItem | Price`,
  );
  assert.equal(textOf(`<body><table><tr><td>Menu</td><td><h2>News</h2><p>Plain text.</p></td></tr><tr><td>a</td><td>b</td></tr></table></body>`), "Menu\n\nNews\n\nPlain text.\n\na | b");
  // A heading alone is the title of a column, in a th or a td, so the row stays one line.
  const plans = `<tr><td>Basic</td><td><p>${long}</p></td></tr>`;
  assert.equal(textOf(`<table><tr><th><h3>Plan</h3></th><th><h3>Price</h3></th></tr>${plans}</table>`), `Plan | Price\nBasic | ${long}`);
  assert.equal(textOf(`<table><tr><td><h3>Plan</h3></td><td><h3>Price</h3></td></tr>${plans}</table>`), `Plan | Price\nBasic | ${long}`);
  assert.equal(textOf(`<table><tr><th><h3>Plan</h3><p>One</p><p>Two</p></th><th>Price</th></tr>${plans}</table>`), `Plan One Two | Price\nBasic | ${long}`);
  // A cell that wraps a table, or is alone in its row with a line break or a block, is layout too.
  assert.equal(textOf("<table><tr><td><table><tr><td>Hello Ana,<br><br>Your order has shipped.</td></tr></table></td></tr></table>"), "Hello Ana,\n\nYour order has shipped.");
  assert.equal(
    textOf("<table><tr><td><table><tr><td>Order</td><td>Total</td></tr><tr><td>A-1</td><td>12.50</td></tr></table></td></tr><tr><td><p>Thank you.</p></td></tr><tr><td>Acme Ltd</td></tr></table>"),
    "Order | Total\nA-1 | 12.50\n\nThank you.\n\nAcme Ltd",
  );
  // Empty spacer cells beside the text are not cells of a row.
  const gutter = '<td width="20">&nbsp;</td>';
  assert.equal(textOf(`<table><tr>${gutter}<td>Hello Ana,<br><br>Your order has shipped.</td>${gutter}</tr></table>`), "Hello Ana,\n\nYour order has shipped.");
  assert.equal(textOf(`<table><tr><td>&#160;</td><td><p>${long}</p></td><td> &#xA0; </td></tr></table>`), long);
  // In a table of data, a cell beside an empty cell is still a value of its row.
  assert.equal(
    textOf(`<table><tr><td>Name</td><td>Note</td></tr><tr><td>&nbsp;</td><td><p>${long}</p></td></tr><tr><td>Bob</td><td>ok</td></tr></table>`),
    `Name | Note\n| ${long}\nBob | ok`,
  );
  assert.equal(
    textOf("<table><tr><td><p>Name</p></td><td><p>Note</p></td></tr><tr><td><p>Alice</p></td><td><p>&nbsp;</p></td></tr></table>"),
    "Name | Note\nAlice |",
  );
  // A wrapper between the item or the cell and its paragraph changes nothing.
  assert.equal(textOf(`<body><ol><li><div><p>${long}</p></div></li><li>short</li></ol></body>`), `- ${long}\n- short`);
  assert.equal(textOf(`<table><tr><td><div><p>${long}</p></div></td><td>Pass</td></tr></table>`), `${long} | Pass`);
  assert.equal(textOf(`<ul><li><section><div><p>${long}</p></div></section><ul><li>inner</li></ul></li><li>outer</li></ul>`), `- ${long}\n- inner\n- outer`);
  assert.equal(textOf(`<ul><li>menu</li><li><article><div><p>${long}</p></div></article></li></ul>`), long);
});

test("a page wrapped in one form keeps its text", () => {
  const html = '<body><form id="aspnetForm"><div id="content"><h1>Office notice</h1><p>The office is closed on Friday, the 12th, for maintenance work.</p></div></form></body>';
  assert.deepEqual(readableText(html), {
    title: "Office notice",
    text: "Office notice\n\nThe office is closed on Friday, the 12th, for maintenance work.",
    characterCount: 78,
  });
  // The controls of a form stay out, and a search form is dropped by its role.
  assert.equal(textOf('<form><p>Your name</p><input value="typed"><select><option>one</option></select><textarea>draft</textarea><button>Send</button></form>'), "Your name");
  assert.equal(textOf('<body><form role="search"><p>Search this site</p></form><p>Body text</p></body>'), "Body text");
});

test("input that is not text, or is empty, is refused with an error code", () => {
  for (const html of [undefined, null, 5, ["<p>x</p>"], { html: "x" }]) {
    assert.throws(() => readableText(html as never), { errorCode: "INVALID_INPUT", message: "html must be text." });
    assert.throws(() => readableTextFunction.handler({ html } as never, {} as never), { errorCode: "INVALID_INPUT" });
  }
  assert.throws(() => readableTextFunction.handler({} as never, {} as never), { errorCode: "INVALID_INPUT", message: "html must be text." });
  for (const html of ["", "   ", "\n\t "]) {
    assert.throws(() => readableText(html), { errorCode: "INVALID_INPUT", message: "html is empty." });
  }
});

test("characters are counted as a reader counts them, for the limit, the count and the title", () => {
  assert.deepEqual(readableText("<p>😀</p>"), { title: "", text: "😀", characterCount: 1 });
  assert.equal(countCharacters("a😀b\u{10000}"), 4);
  assert.equal(countCharacters("\ud800x\udc00"), 3);
  // 500,000 emoji are 1,000,000 UTF-16 units and 500,000 characters, as the schema counts them.
  // With the tags the page is over the limit in UTF-16 units and under it in characters.
  const emoji = `<p>${"😀".repeat(500_000)}</p>`;
  assert.ok(emoji.length > MAX_HTML_CHARS);
  assert.equal(readableText(emoji).characterCount, 500_000);
  assert.equal(readableText(`<p>${"😀".repeat(MAX_HTML_CHARS - 7)}</p>`).characterCount, MAX_HTML_CHARS - 7);
  assert.throws(() => readableText(`<p>${"😀".repeat(MAX_HTML_CHARS - 6)}</p>`), { errorCode: "INPUT_TOO_LARGE" });
  assert.throws(() => readableText(`<p>${"😀".repeat(MAX_HTML_CHARS)}</p>`), { errorCode: "INPUT_TOO_LARGE" });
  const title = readableText(`<title>${"a".repeat(299)}😀 tail</title>`).title;
  assert.equal(title, `${"a".repeat(299)}😀`);
  assert.doesNotMatch(title, /[\ud800-\udbff](?![\udc00-\udfff])/);
});

test("the article around the best section is kept, and an article beats a short note outside it", () => {
  const body = "This section text is long enough to score, it has commas, and it reads like part of an article.";
  const nested = `<body><article><h1>The headline</h1><section><p>${body}</p><p>${body}</p></section><p>Short closing line.</p></article></body>`;
  assert.equal(textOf(nested), ["The headline", body, body, "Short closing line."].join("\n\n"));
  const roleMain = `<body><div role="main"><header><h1>How bees fly</h1></header><div><p>${body}</p></div></div></body>`;
  assert.deepEqual(readableText(roleMain), { title: "How bees fly", text: `How bees fly\n\n${body}`, characterCount: 14 + body.length });
  assert.equal(textOf(`<body><DIV ROLE="Main"><header>Kept header</header><p>${body}</p></DIV></body>`), `Kept header\n\n${body}`);
  const noParagraphs = `<body><article><h1>How bees fly</h1><div>${body} ${body}</div></article><div class="note"><p>Try our premium plan, today, for half the price.</p></div></body>`;
  assert.equal(textOf(noParagraphs), `How bees fly\n\n${body} ${body}`);
  // Several small articles under one parent: the parent with all of them still wins.
  const listing = `<body><div id="feed">${[1, 2, 3].map((n) => `<article><p>Teaser ${n}: ${body}</p></article>`).join("")}</div></body>`;
  assert.equal(textOf(listing).split("\n\n").length, 3);
  assert.equal(textOf("<article><section><header>Keep heading</header><p>hello</p></section></article>"), "Keep heading\n\nhello");
});

test("inline tags stay in their sentence", () => {
  assert.equal(textOf("<p>Was <del>$10</del>, now <ins>$8</ins> for <big>members</big> <tt>only</tt>, <nobr>today</nobr>.</p>"), "Was $10, now $8 for members only, today.");
  assert.equal(textOf("<p>漢<ruby>字<rp>(</rp><rt>じ</rt><rp>)</rp></ruby>x</p>"), "漢字(じ)x");
});

test("a heading split over lines or blocks keeps its words apart in the title", () => {
  assert.deepEqual(readableText("<body><h1>How bees<br>fly</h1></body>"), { title: "How bees fly", text: "How bees\nfly", characterCount: 12 });
  assert.equal(readableText("<h1><div>Part one</div><div>Part two</div></h1>").title, "Part one Part two");
  assert.equal(readableText("<h1>In<b>line</b> stays</h1>").title, "Inline stays");
});

test("two lists or two tables in a row stay apart, and a nested list stays with its list", () => {
  assert.equal(textOf("<table><tr><td>a</td><td>b</td></tr></table><table><tr><td>x</td><td>y</td></tr></table>"), "a | b\n\nx | y");
  assert.equal(textOf("<ul><li>a</li></ul><ol><li>b</li></ol>"), "- a\n\n- b");
  assert.equal(textOf("<ul><li>a</li><li>b<ul><li>c</li><li>d</li></ul></li><li>e</li></ul><ul><li>f</li></ul>"), "- a\n- b\n- c\n- d\n- e\n\n- f");
  assert.equal(textOf("<table><tr><td>a</td></tr><tr><td>b</td></tr></table><p>between</p><table><tr><td>c</td></tr></table>"), "a\nb\n\nbetween\n\nc");
});

test("link text in a paragraph is kept, and list marks follow the first text of an item", () => {
  const link = "A long link label that runs on for quite a while, well past the other text";
  assert.equal(textOf(`<article><p><a href="/x">${link}</a> <span>and</span> <span>more</span></p></article>`), `${link} and more`);
  assert.equal(textOf("<ul><li><div></div><p></p>first</li><li><br>second</li><li><span> </span></li></ul>"), "- first\n- second");
  assert.equal(readableText('<head><meta content="No property"><meta property="og:title"><meta property="og:title" content="  "><title>Tab</title></head>').title, "Tab");
  assert.equal(readableText('<head><meta property="og:title" content="Card"><title>Tab</title></head>').title, "Card");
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
    "<form><input value='typed'><textarea>area</textarea><select><option>opt</option></select><button>Send</button></form>",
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

test("a furniture name on a wrapper of the page does not empty the page", () => {
  const notice = "The office is closed on Friday, the 12th, for maintenance work.";
  assert.deepEqual(readableText(`<body><div class="page has-sidebar"><h1>Office notice</h1><p>${notice}</p></div></body>`), {
    title: "Office notice",
    text: `Office notice\n\n${notice}`,
    characterCount: 15 + notice.length,
  });
  for (const wrapper of ['class="layout with-sidebar"', 'class="nav-open"', 'id="ad-wrapper"']) {
    // Furniture inside the wrapper is still dropped.
    const html = `<body><div ${wrapper}><div class="sidebar"><p>${long("the newsletter")}</p></div><div><p>${notice}</p><p>${long("the notice")}</p></div></div></body>`;
    assert.equal(textOf(html), `${notice}\n\n${long("the notice")}`, wrapper);
    assert.equal(textOf(`<body><div ${wrapper}><article><h1>T</h1><div>Text in a div, not in a paragraph.</div></article></div></body>`), "T\n\nText in a div, not in a paragraph.", wrapper);
  }
  // Wrappers inside wrappers, by name or by the aria-hidden that a modal library puts on the app root.
  const inner = `<h1>Notice</h1><p>${notice}</p>`;
  const kept = { title: "Notice", text: `Notice\n\n${notice}`, characterCount: 8 + notice.length };
  assert.deepEqual(readableText(`<body><div class="page has-sidebar"><div class="nav-open">${inner}</div></div></body>`), kept);
  assert.deepEqual(readableText(`<body><div id="root" aria-hidden="true"><main>${inner}</main></div><div role="dialog">We use cookies</div></body>`), kept);
  assert.deepEqual(readableText(`<body><div id="root" aria-hidden="true">${inner}</div><div class="ReactModal">We use cookies</div></body>`), kept);
  assert.equal(textOf(`<body>${'<div class="nav-open">'.repeat(8)}<p>${notice}</p></body>`), notice);
  assert.equal(textOf(`<body>${'<div class="nav-open">'.repeat(9)}<p>${notice}</p></body>`), "");
  assert.deepEqual(readableText(`<body><div id="root" aria-hidden="true">${inner}</div><div role="alertdialog"><p>Are you sure you want to leave this page now?</p></div></body>`), kept);
  // An inline tag is never the wrapper of a page, so a hidden icon text stays hidden on a short page.
  assert.equal(textOf('<p>Hi <span aria-hidden="true">Decorative icon</span></p>'), "Hi");
  assert.equal(textOf('<body><a class="social" href="/x">Follow us on every network, today</a> ok</body>'), "ok");
  assert.equal(textOf('<body><app-root aria-hidden="true"><p>Hello there</p></app-root></body>'), "Hello there");
  // Only the wrapper is opened. A comments block inside it stays out, though its paragraphs score higher.
  const replies = `<div class="comments"><p>${long("one")}</p><p>${long("two")}</p></div>`;
  assert.equal(textOf(`<body><div class="page has-sidebar"><h1>Post</h1><div class="post"><p>One paragraph without a comma in it at all.</p></div>${replies}</div></body>`), "Post\n\nOne paragraph without a comma in it at all.");
  // WordPress puts the topics of a post on its wrapper. They name no furniture.
  const post = `<h1>Oat cookies</h1>${[1, 2, 3, 4].map((n) => `<p>${long(`step ${n}`)}</p>`).join("")}`;
  const bio = '<div id="secondary"><p>Ana writes about baking, travel, and coffee.</p></div>';
  const steps = ["Oat cookies", ...[1, 2, 3, 4].map((n) => long(`step ${n}`))].join("\n\n");
  assert.equal(textOf(`<body><div id="primary"><div class="post-12 post type-post category-cookies tag-social-media tag-promo">${post}</div></div>${bio}</body>`), steps);
  assert.equal(textOf(`<body><div class="tag-cloud widget_tag_cloud cookies">${post}</div><p>${notice}</p></body>`), notice);
  assert.equal(textOf(`<body><div class="product type-product product_cat-cookies product_tag-promo">${post}</div>${bio}</body>`), steps);
  assert.equal(textOf(`<body><div class="page has-sidebar"><article><h1>Post</h1><p>Short.</p></article>${replies}</div></body>`), "Post\n\nShort.");
  // Text outside wins while there is an article, a main element or a paragraph out there.
  assert.equal(textOf(`<body><article><p>${notice}</p></article><div class="comments"><div><p>${long("one")}</p><p>${long("two")}</p></div></div></body>`), notice);
  assert.equal(textOf(`<body><p>${notice}</p><div class="sidebar"><div><p>${long("one")}</p><p>${long("two")}</p></div></div></body>`), notice);
  // With no such element outside, the side with more text wins.
  assert.equal(textOf(`<body>${long("the page")} ${long("itself")}<div class="sidebar"><p>${notice}</p></div></body>`), `${long("the page")} ${long("itself")}`);
  assert.equal(textOf(`<body><a href="#top">Top</a><div class="page has-sidebar"><p>${notice}</p></div></body>`), notice);
});

test("toolbar and widget in a class name drop nothing", () => {
  const notice = "The office is closed on Friday, the 12th, for maintenance work.";
  const prism = `<div class="code-toolbar"><pre>npm ci</pre><div class="toolbar"><div class="toolbar-item"><button>Copy</button></div></div></div>`;
  assert.equal(textOf(`<body><div><h1>Docs</h1><p>${notice}</p>${prism}</div></body>`), `Docs\n\n${notice}\n\nnpm ci`);
  const widget = (kind: string, inner: string): string => `<div class="elementor-element elementor-widget elementor-widget-${kind}"><div class="elementor-widget-container">${inner}</div></div>`;
  const html = `<body><div class="elementor"><div class="elementor-column">${widget("heading", "<h1>Hello</h1>")}${widget("text-editor", `<p>${notice}</p><p>${long("the page")}</p>`)}${widget("text-editor", `<p>${long("more")}</p>`)}</div></div></body>`;
  assert.deepEqual(readableText(html), { title: "Hello", text: ["Hello", notice, long("the page"), long("more")].join("\n\n"), characterCount: 5 + notice.length + long("the page").length + long("more").length + 6 });
});

test("a button that is the title of a section is kept, and other buttons are dropped", () => {
  const faq = `<body><div>
    <h2><button>How do I reset my password?</button></h2><div><p>Open Settings, choose Security, and press Reset.</p></div>
    <h2 class="accordion-header"> <button class="accordion-button" aria-expanded="false" aria-controls="a2">How do I sign out?</button> </h2><div id="a2"><p>Open the menu, then choose Sign out, at the bottom.</p></div>
    <div><button aria-expanded="true">What does it cost?</button><div><p>Nothing at all, for teams of five people or fewer.</p></div></div>
    <h2>Contact <button>Edit</button></h2><p>Write to the help desk, any day, at any hour.</p><button>Send</button>
  </div></body>`;
  assert.equal(
    textOf(faq),
    [
      "How do I reset my password?",
      "Open Settings, choose Security, and press Reset.",
      "How do I sign out?",
      "Open the menu, then choose Sign out, at the bottom.",
      "What does it cost?",
      "Nothing at all, for teams of five people or fewer.",
      "Contact",
      "Write to the help desk, any day, at any hour.",
    ].join("\n\n"),
  );
  assert.equal(readableText("<h1><button>Opening hours</button></h1>").title, "Opening hours");
  // A title button that is hidden, or has a role of furniture, stays out. The checks come first.
  for (const hidden of ["hidden", 'aria-hidden="true"', 'role="menu"', 'aria-expanded="false" hidden', 'aria-controls="x" role="dialog"']) {
    assert.deepEqual(readableText(`<body><h1><button ${hidden}>Old title</button></h1><h1>New title</h1></body>`), { title: "New title", text: "New title", characterCount: 9 }, hidden);
  }
});

test("a header is kept inside an article and dropped outside one", () => {
  assert.equal(textOf("<body><header>Site name</header><article><header><h1>Title</h1></header><p>Body</p></article></body>"), "Title\n\nBody");
  // Outside an article, a header with a headline and no menu is the top of the text.
  const body = `<p>${long("bees")}</p>`;
  assert.deepEqual(readableText(`<body><div class="post"><header><h1>How bees fly</h1></header>${body}</div></body>`), {
    title: "How bees fly",
    text: `How bees fly\n\n${long("bees")}`,
    characterCount: 14 + long("bees").length,
  });
  const site = '<header><h1>Site name</h1><nav><a href="/">Home</a></nav></header>';
  assert.deepEqual(readableText(`<body>${site}<div class="post"><h1>Post title</h1>${body}</div></body>`), {
    title: "Post title",
    text: `Post title\n\n${long("bees")}`,
    characterCount: 12 + long("bees").length,
  });
  assert.equal(textOf(`<body><div class="post"><header><div role="navigation">Menu</div><h2>Site</h2></header>${body}</div></body>`), long("bees"));
  // A breadcrumb in the header of a post is not the menu of the site.
  for (const crumbs of ['<nav aria-label="Breadcrumb">', '<nav class="breadcrumbs">', '<div role="navigation" id="breadcrumb">']) {
    const html = `<body><div class="post"><header>${crumbs}<a href="/">Home</a> / <a href="/blog">Blog</a></${crumbs.slice(1, 4)}><h1>How bees fly</h1></header>${body}</div></body>`;
    assert.deepEqual(readableText(html), { title: "How bees fly", text: `How bees fly\n\n${long("bees")}`, characterCount: 14 + long("bees").length }, crumbs);
  }
  // A site header that stays dropped is not opened again when the page has little other text.
  assert.deepEqual(readableText(`<body>${site}<div>Shipped</div></body>`), { title: "", text: "Shipped", characterCount: 7 });
  assert.equal(textOf(`<body><div class="post"><header class="banner"><h2>Sale</h2></header>${body}</div></body>`), long("bees"));
});

test("an alert is a notice of the text inside the content and furniture outside it", () => {
  const notice = '<div class="alert alert-warning" role="alert">Version 1 is no longer supported.</div>';
  assert.equal(textOf(`<main><h1>Docs</h1>${notice}<p>${long("docs")}</p></main>`), `Docs\n\nVersion 1 is no longer supported.\n\n${long("docs")}`);
  assert.equal(textOf(`<article>${notice}<p>${long("docs")}</p></article>`), `Version 1 is no longer supported.\n\n${long("docs")}`);
  assert.equal(textOf(`<body><div>${notice}<p>${long("docs")}</p></div></body>`), long("docs"));
  assert.equal(textOf(`<main><div role="alertdialog">Leave the page?</div><p>${long("docs")}</p></main>`), long("docs"));
  assert.equal(textOf("<body><header>Site name</header><main><header>Kept</header></main></body>"), "Kept");
});

test("a block that is mostly links is dropped from the main text, and a few links are kept", () => {
  const body = `<p>${long("links")}</p>`;
  const related = '<ul><li><a href="/1">More, one</a></li><li><a href="/2">More, two</a></li><li><a href="/3">More, three</a></li></ul>';
  assert.equal(textOf(`<article>${body}${related}</article>`), long("links"));
  assert.equal(textOf(`<article>${body}<ul><li><a href="/1">One</a> is first</li><li><a href="/2">Two</a></li></ul></article>`), `${long("links")}\n\n- One is first\n- Two`);
  assert.equal(textOf(`<article>${body}<p>See <a href="/a">this</a>, <a href="/b">that</a> and <a href="/c">those</a> for more detail on it.</p></article>`), `${long("links")}\n\nSee this, that and those for more detail on it.`);
  // The block that won the score is mostly links, but it is not dropped. Its list of links is.
  const downloads = '<ul><li><a href="/w">Download for Windows 64-bit installer</a></li><li><a href="/m">Download for macOS universal installer</a></li><li><a href="/l">Download for Linux tarball archive</a></li></ul>';
  assert.equal(textOf(`<article><h1>Release notes</h1><div><p>Version 2 ships today, see below.</p>${downloads}</div></article>`), "Release notes\n\nVersion 2 ships today, see below.");
  assert.equal(textOf(`<article><h1>Release notes</h1><section><div><p>Version 2 ships today, see below.</p>${downloads}</div></section></article>`), "Release notes\n\nVersion 2 ships today, see below.");
});

test("text is spaced by its blocks", () => {
  assert.equal(textOf("<div>one<div>two</div>three</div>"), "one\n\ntwo\n\nthree");
  assert.equal(textOf("<p>a <b>b</b><i>c</i> <span> d </span>e</p>"), "a bc d e");
  assert.equal(textOf("<p>  lots \n\t of   space  </p>"), "lots of space");
  assert.equal(textOf("<p>one<br>two<br/><br>three</p>"), "one\ntwo\n\nthree");
  assert.equal(textOf("<h1>Head</h1><p>Body</p>"), "Head\n\nBody");
  assert.equal(textOf("<ul><li>a</li><li></li><li>b<ul><li>c</li></ul></li></ul><p>after</p>"), "- a\n- b\n- c\n\nafter");
  assert.equal(textOf("<ol><li><p>para one</p><p>para two</p></li></ol>"), "- para one\n\npara two");
  assert.equal(textOf("<table><tr><td>a</td><td></td><td>c</td></tr><tr><td><p>x</p></td><td>y</td></tr></table>"), "a | | c\nx | y");
  assert.equal(textOf("<table><tr><td><p>Alice</p></td><td>Pass</td></tr><tr><td><div>Bob</div><div>Jr</div></td><td>Fail<br>twice</td></tr></table>"), "Alice | Pass\nBob Jr | Fail twice");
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
  assert.equal(textOf("<pre>visible<span hidden>hidden text</span></pre>"), "visible");
  assert.equal(textOf('<pre>a<span aria-hidden="true">1</span>b<i role="navigation">2</i>c<b class="ad">3</b>d</pre>'), "abc3d");
  // A highlighter marks code comments with a class that also names page furniture.
  assert.equal(textOf('<pre><span class="token comment">// retry twice</span>\nfetch()</pre>'), "// retry twice\nfetch()");
  assert.equal(textOf('<pre><code><span class="hljs-comment"># note</span>\nrun()</code></pre>'), "# note\nrun()");
  assert.equal(textOf('<p>Call <code><span class="comment">/* x */</span> go()</code> twice, please, and wait.</p>'), "Call /* x */ go() twice, please, and wait.");
  assert.equal(textOf("<pre>a<span hidden>x<br>y</span><br hidden>b<nav>menu</nav><button>go</button></pre>"), "ab");
  assert.equal(textOf("<pre>keep <b>bold</b>\n  and <span class=\"token keyword\">const</span> x</pre>"), "keep bold\n  and const x");
  assert.equal(textOf("<table><tr><td>Command</td><td><pre>ls -la</pre></td><td>List</td></tr></table>"), "Command | ls -la | List");
  assert.equal(textOf("<table><tr><td><pre>a\n  b</pre></td><td>two</td></tr><tr><td>next</td></tr></table>"), "a b | two\nnext");
  assert.equal(textOf("<ul><li><pre>npm ci</pre></li><li><pre>npm test</pre></li></ul>"), "- npm ci\n- npm test");
  assert.equal(textOf("<ul><li>Run:<pre>npm ci</pre></li><li><pre>  </pre>after</li></ul>"), "- Run:\n\nnpm ci\n\n- after");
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
  assert.equal(textOf("<p> </p>"), "");
  assert.equal(textOf("<script>never closed"), "");
  // The end tag of the head is optional, and the parser then puts the body inside the head.
  assert.deepEqual(readableText("<html><head><title>T</title><body><p>Body text</p></body></html>"), { title: "T", text: "Body text", characterCount: 9 });
  assert.equal(textOf('<html><head><title>T</title><meta charset="utf-8"><style>p{}</style><script>x()</script><h1>Hi</h1><p>Body text'), "Hi\n\nBody text");
});

test("names that look like object properties are plain tags and attributes", () => {
  assert.equal(textOf("<constructor>a</constructor><valueOf>b</valueOf><toString class='__proto__' id='constructor'>c</toString>"), "abc");
});

test("a tag that is not a known block stays in its sentence", () => {
  assert.equal(textOf("<p>Thanks <g-emoji>🎉</g-emoji> great work</p>"), "Thanks 🎉 great work");
  assert.equal(textOf("<p>Updated <relative-time>two days ago</relative-time> by <x-user>ana</x-user>.</p>"), "Updated two days ago by ana.");
  assert.equal(textOf("<my-card><h2>Title</h2><p>Body</p></my-card><my-card><p>Next</p></my-card>"), "Title\n\nBody\n\nNext");
  assert.equal(readableText("<h1>Release <x-badge>beta</x-badge> notes</h1>").title, "Release beta notes");
});

test("the title from a heading reads the same as the heading in the text", () => {
  for (const heading of [
    '<h1>Call <code><span class="token comment">/* required */</span> run()</code></h1>',
    '<h1>Use <pre><b class="ad">x</b></pre> here</h1>',
    '<h1>Shown <i aria-hidden="true">x</i><b class="ad">y</b><button>z</button> part</h1>',
    '<h1>Note <span role="alert">careful</span> well</h1>',
    '<h1><button aria-expanded="false">Open <span class="share">me</span></button></h1>',
  ]) {
    const page = readableText(`<body>${heading}</body>`);
    assert.equal(page.title, page.text.replace(/\s+/g, " "), heading);
    assert.notEqual(page.title, "", heading);
  }
  assert.equal(readableText('<h1>Call <code><span class="token comment">/* required */</span> run()</code></h1>').title, "Call /* required */ run()");
  assert.equal(readableText('<main><h1>Note <span role="alert">careful</span> well</h1></main>').title, "Note careful well");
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
    "many empty headings": "<h1></h1>".repeat(110_000),
    "nested furniture names": `${'<i id="ad">'.repeat(80_000)}<p>${long("depth")}</p>`,
    "nested aria-hidden": `${'<div aria-hidden="true">'.repeat(40_000)}<p>${long("depth")}</p>`,
    "many set-aside blocks": `<div class="ad"><p>${long("ad")}</p></div>`.repeat(7_000),
    "nested layout cells": `${"<table><tr><td><p>a</p><p>b</p>".repeat(30_000)}`,
    "many custom tags": "<x-a>y".repeat(160_000),
    "many cells in one row": `<table><tr>${"<td>a<br>".repeat(110_000)}`,
    "many buttons in one heading": `<h2>${"<button>b</button>".repeat(55_000)}</h2>`,
    "many topic classes": `<p class="${"tag-a ".repeat(160_000)}">x</p>`,
    "nested headers": `${"<header>".repeat(110_000)}<h1>x</h1>`,
    "many no-break spaces": "<td>&nbsp;".repeat(100_000),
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
