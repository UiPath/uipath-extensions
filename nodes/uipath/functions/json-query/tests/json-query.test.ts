import assert from "node:assert/strict";
import { test } from "node:test";
import jsonQuery, {
  countCharacters,
  MAX_DEPTH,
  MAX_RESULT_CHARS,
  MAX_JSON_CHARS,
  MAX_QUERY_CHARS,
  parseQuery,
  query,
} from "../functions/json-query.ts";

const store = JSON.stringify({
  store: {
    name: "Corner Books",
    books: [
      { title: "Dune", price: 9.5, tags: ["scifi"], inStock: true },
      { title: "Emma", price: 12, tags: ["classic", "romance"], inStock: false },
      { title: "Ulysses", price: 22.25, tags: [], inStock: true, isbn: "0-19-953567-5" },
      { title: "Free Zine", price: 0, inStock: true, isbn: null },
    ],
    owner: { name: "Ana", "e-mail": "ana@example.com" },
  },
});

const find = (path: string, json = store): unknown[] => query(json, path).matches;

function errorCodeOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return (error as { errorCode?: unknown }).errorCode;
  }
  return undefined;
}

test("$ returns the whole document", () => {
  assert.deepEqual(find("$", '{"a":1}'), [{ a: 1 }]);
  assert.deepEqual(find(" $ ", "7"), [7]);
});

test("a dotted path reads one value", () => {
  assert.deepEqual(find("$.store.name"), ["Corner Books"]);
  assert.deepEqual(find("$.store.books[1].title"), ["Emma"]);
  assert.deepEqual(find("$.store.missing.name"), []);
});

test("a quoted key reads names that the dot form cannot write", () => {
  assert.deepEqual(find("$.store.owner['e-mail']"), ["ana@example.com"]);
  assert.deepEqual(find('$["store"]["owner"]["name"]'), ["Ana"]);
  assert.deepEqual(find("$['a\\'b']", JSON.stringify({ "a'b": 1 })), [1]);
  assert.deepEqual(find("$['\\u00e9']", JSON.stringify({ é: 2 })), [2]);
  assert.deepEqual(find("$.é", JSON.stringify({ é: 2 })), [2]);
});

test("an index counts from the start or from the end", () => {
  assert.deepEqual(find("$.store.books[0].title"), ["Dune"]);
  assert.deepEqual(find("$.store.books[-1].title"), ["Free Zine"]);
  assert.deepEqual(find("$.store.books[4]"), []);
  assert.deepEqual(find("$.store.books[-5]"), []);
  assert.deepEqual(find("$.store[0]"), []);
});

test("a wildcard reads every child", () => {
  assert.deepEqual(find("$.store.books[*].title"), ["Dune", "Emma", "Ulysses", "Free Zine"]);
  assert.deepEqual(find("$.store.owner.*"), ["Ana", "ana@example.com"]);
  assert.deepEqual(find("$.store.name.*"), []);
});

test("a slice reads a range of an array", () => {
  const letters = '["a","b","c","d","e","f","g"]';
  assert.deepEqual(find("$[1:3]", letters), ["b", "c"]);
  assert.deepEqual(find("$[5:]", letters), ["f", "g"]);
  assert.deepEqual(find("$[:2]", letters), ["a", "b"]);
  assert.deepEqual(find("$[1:5:2]", letters), ["b", "d"]);
  assert.deepEqual(find("$[5:1:-2]", letters), ["f", "d"]);
  assert.deepEqual(find("$[::-1]", letters), ["g", "f", "e", "d", "c", "b", "a"]);
  assert.deepEqual(find("$[-2:]", letters), ["f", "g"]);
  assert.deepEqual(find("$[ 1 : 3 ]", letters), ["b", "c"]);
  assert.deepEqual(find("$[::0]", letters), []);
  assert.deepEqual(find("$[10:20]", letters), []);
  assert.deepEqual(find("$[0:2]", '{"0":1}'), []);
});

test("the position in an error counts characters, not UTF-16 units", () => {
  const messageOf = (path: string): string => {
    try {
      query("{}", path);
    } catch (error) {
      return (error as Error).message;
    }
    return "";
  };
  assert.match(messageOf("$.😀!"), /at character 4:/);
  assert.match(messageOf("  $.😀😀 !"), /at character 8:/);
  assert.match(messageOf("$.a!"), /at character 4:/);
});

test("only the white space of the grammar is trimmed from a query", () => {
  const data = JSON.stringify({ a: 1, "a\u00a0": 2, "\u3000b": 3 });
  assert.deepEqual(find("$.a", data), [1]);
  assert.deepEqual(find(" \t\n$.a\r\n ", data), [1]);
  assert.deepEqual(find("$.a\u00a0", data), [2]);
  assert.deepEqual(find("$['a\u00a0']", data), [2]);
  assert.deepEqual(find("$.a\u00a0 ", data), [2]);
  assert.deepEqual(find("$.\u3000b", data), [3]);
  assert.equal(errorCodeOf(() => find("\u00a0$.a", data)), "QUERY_INVALID");
});

test("a list of selectors reads each one in order", () => {
  assert.deepEqual(find("$.store.books[0,2].title"), ["Dune", "Ulysses"]);
  assert.deepEqual(find("$.store.books[0]['title','price']"), ["Dune", 9.5]);
  assert.deepEqual(find("$.store.books[0, 0].title"), ["Dune", "Dune"]);
  assert.deepEqual(find("$[2,0]", '["a","b","c"]'), ["c", "a"]);
});

test(".. gives the matches of a value before the matches deeper inside it", () => {
  assert.deepEqual(find("$..name"), ["Corner Books", "Ana"]);
  assert.deepEqual(find("$..x", '{"a":{"x":1},"x":2}'), [2, 1]);
  assert.deepEqual(find("$..books[0].price"), [9.5]);
  assert.deepEqual(find("$..tags[0]"), ["scifi", "classic"]);
  assert.deepEqual(find("$..*", '{"a":[1,{"b":2}]}'), [[1, { b: 2 }], 1, { b: 2 }, 2]);
  assert.deepEqual(find("$..[0]", "[[1,2],[3]]"), [[1, 2], 1, 3]);
});

test("a filter keeps the children that pass a comparison", () => {
  assert.deepEqual(find("$.store.books[?@.price > 10].title"), ["Emma", "Ulysses"]);
  assert.deepEqual(find("$.store.books[?@.price<=9.5].title"), ["Dune", "Free Zine"]);
  assert.deepEqual(find("$.store.books[?@.title == 'Emma'].price"), [12]);
  assert.deepEqual(find('$.store.books[?@.title != "Emma"].price'), [9.5, 22.25, 0]);
  assert.deepEqual(find("$.store.books[?@.inStock == false].title"), ["Emma"]);
  assert.deepEqual(find("$.store.books[?@.price >= 1.2e1].title"), ["Emma", "Ulysses"]);
  assert.deepEqual(find("$.store.books[?(@.price > 10)].title"), ["Emma", "Ulysses"]);
  assert.deepEqual(find("$.store.owner[?@ == 'Ana']"), ["Ana"]);
});

test("a filter joins tests with &&, || and !", () => {
  assert.deepEqual(find("$.store.books[?@.price > 10 && @.inStock == true].title"), ["Ulysses"]);
  assert.deepEqual(find("$.store.books[?@.price > 20 || @.price < 1].title"), ["Ulysses", "Free Zine"]);
  assert.deepEqual(find("$.store.books[?!(@.price > 10)].title"), ["Dune", "Free Zine"]);
  assert.deepEqual(
    find("$.store.books[?@.inStock == true && (@.price > 20 || @.price == 0)].title"),
    ["Ulysses", "Free Zine"],
  );
  assert.deepEqual(
    find("$.store.books[?@.price < 1 || @.price > 10 && @.inStock == false].title"),
    ["Emma", "Free Zine"],
  );
});

test("a filter tests that a key exists, also when its value is null", () => {
  assert.deepEqual(find("$.store.books[?@.isbn].title"), ["Ulysses", "Free Zine"]);
  assert.deepEqual(find("$.store.books[?!@.isbn].title"), ["Dune", "Emma"]);
  assert.deepEqual(find("$.store.books[?@.isbn == null].title"), ["Free Zine"]);
  assert.deepEqual(find("$.store.books[?@.tags[*]].title"), ["Dune", "Emma"]);
  assert.deepEqual(find("$.store.books[?@..tags[?@ == 'romance']].title"), ["Emma"]);
});

test("a comparison is false between different types and with a missing value", () => {
  const rows = '[{"v":"10"},{"v":10},{"v":true},{"v":null},{"v":[1]},{}]';
  assert.deepEqual(find("$[?@.v == 10]", rows), [{ v: 10 }]);
  assert.deepEqual(find("$[?@.v == '10']", rows), [{ v: "10" }]);
  assert.deepEqual(find("$[?@.v > 5]", rows), [{ v: 10 }]);
  assert.deepEqual(find("$[?@.v < 'a']", rows), [{ v: "10" }]);
  assert.deepEqual(find("$[?@.v >= true]", rows), [{ v: true }]);
  assert.equal(find("$[?@.v != 10]", rows).length, 5);
  assert.deepEqual(find("$[?@.v == @.other]", rows), [{}]);
});

test("a filter refuses a whole number that would round", () => {
  for (const literal of ["9007199254740992", "9007199254740993", "-9007199254740992", "123456789012345678901234567890", "9007199254740993.0", "1e400"]) {
    assert.equal(errorCodeOf(() => find(`$[?@ == ${literal}]`, "[1]")), "QUERY_INVALID", literal);
    assert.equal(errorCodeOf(() => find(`$[?${literal} == @]`, "[1]")), "QUERY_INVALID", literal);
  }
  assert.equal(errorCodeOf(() => find("$[?9007199254740992 == 9007199254740993]", "[1]")), "QUERY_INVALID");
  assert.deepEqual(find("$[?@ == 9007199254740991]", "[9007199254740991, 1]"), [9007199254740991]);
  assert.deepEqual(find("$[?@ > -9007199254740991]", "[1]"), [1]);
  assert.deepEqual(find("$[?@ < 1.5e15]", "[1]"), [1]);
  assert.deepEqual(find("$[?@ == 1e16]", "[1e16, 1]"), [1e16]);
  assert.deepEqual(find("$[?@ > 6.022e23]", "[1e24, 1]"), [1e24]);
  const messageOf = (path: string): string => {
    try {
      find(path, "[1]");
    } catch (error) {
      return (error as Error).message;
    }
    return "no error";
  };
  assert.match(messageOf("$[?@ == 1e400]"), /the number is too large to read/);
  assert.match(messageOf("$[?@ == 9007199254740993]"), /Compare large whole numbers as text/);
  assert.match(messageOf("$[?@ == 9007199254740993.0]"), /Compare large whole numbers as text/);
  assert.deepEqual(find("$[?@ == 0.1]", "[0.1]"), [0.1]);
  assert.deepEqual(find("$[?@ == '9007199254740993']", '["9007199254740993"]'), ["9007199254740993"]);
});

test("texts are compared by Unicode code point", () => {
  const astral = "\u{10000}";
  assert.deepEqual(find("$[?@ < '']", JSON.stringify([astral, ""])), []);
  assert.deepEqual(find("$[?@ > '']", JSON.stringify([astral, ""])), [astral]);
  // U+FFFF comes before U+10000, though its UTF-16 unit is larger than the first unit of U+10000.
  assert.deepEqual(find("$[?@ < $[0]]", JSON.stringify([astral, "\uffff", "\ue000", "z", `${astral}a`])), ["\uffff", "\ue000", "z"]);
  assert.deepEqual(find("$[?@ > $[0]]", JSON.stringify(["\uffff", astral, "\u{1F600}", "a"])), [astral, "\u{1F600}"]);
  assert.deepEqual(find("$[?@ < 'b']", '["a","ab","b","c",""]'), ["a", "ab", ""]);
  assert.deepEqual(find("$[?@ >= 'ab']", '["a","ab","abc"]'), ["ab", "abc"]);
});

test("the JSON depth limit counts real nesting, not brackets inside text", () => {
  const brackets = "[".repeat(MAX_DEPTH + 1);
  assert.equal(query(JSON.stringify(brackets), "$").count, 1);
  assert.equal(query(JSON.stringify({ a: `x${brackets}`, b: [brackets, `\\"${brackets}`] }), "$.b[*]").count, 2);
  assert.equal(query(JSON.stringify(`quote \" then ${brackets} and a backslash \\`), "$").count, 1);
  const deepAfterText = `["${brackets}",${"[".repeat(MAX_DEPTH)}${"]".repeat(MAX_DEPTH)}]`;
  assert.equal(errorCodeOf(() => query(deepAfterText, "$")), "JSON_TOO_DEEP");
  const atLimitAfterText = `["${brackets}",${"[".repeat(MAX_DEPTH - 1)}${"]".repeat(MAX_DEPTH - 1)}]`;
  assert.equal(query(atLimitAfterText, "$[0]").count, 1);
  const siblings = `[${Array.from({ length: 5000 }, () => "[[]]").join(",")}]`;
  assert.equal(query(siblings, "$[*]").count, 5000);
  assert.equal(errorCodeOf(() => query(`{"a":${"{\"a\":".repeat(MAX_DEPTH)}1${"}".repeat(MAX_DEPTH)}}`, "$")), "JSON_TOO_DEEP");
});

test("input that is not text is refused with its own error code", () => {
  for (const [json, path] of [[42, "$"], [true, "$"], [null, "$"], [[1], "$"], [{ a: 1 }, "$.a"], ["{}", undefined], ["{}", 5], ["{}", ["$"]]]) {
    assert.equal(errorCodeOf(() => query(json as string, path as string)), "INVALID_INPUT", JSON.stringify([json, path]));
    assert.equal(errorCodeOf(() => jsonQuery.handler({ json, query: path } as never, {} as never)), "INVALID_INPUT");
  }
});

test("a comparison can read the root and compares arrays and objects by content", () => {
  const data = '{"limit":10,"want":{"a":[1,2]},"rows":[{"n":5,"shape":{"a":[1,2]}},{"n":15,"shape":{"a":[2,1]}}]}';
  assert.deepEqual(find("$.rows[?@.n > $.limit].n", data), [15]);
  assert.deepEqual(find("$.rows[?@.shape == $.want].n", data), [5]);
  assert.deepEqual(find("$.rows[?@.shape != $.want].n", data), [15]);
});

test("a key that looks like an object property is read only when the JSON has it", () => {
  assert.deepEqual(find("$.constructor", "{}"), []);
  assert.deepEqual(find("$.__proto__", "{}"), []);
  assert.deepEqual(find("$.toString", "{}"), []);
  assert.deepEqual(find("$.length", "[1,2]"), []);
  assert.deepEqual(find("$.__proto__.a", '{"__proto__":{"a":1}}'), [1]);
  assert.deepEqual(find("$[?@.constructor]", "[{}]"), []);
});

test("the result text is the JSON of the matches", () => {
  assert.deepEqual(query(store, "$.store.books[0,1].price"), { result: "[9.5,12]", count: 2, matches: [9.5, 12] });
  assert.deepEqual(query(store, "$.nothing"), { result: "[]", count: 0, matches: [] });
  assert.equal(query('{"a":"x\\"y"}', "$.a").result, '["x\\"y"]');
});

test("a query that is not valid names the character", () => {
  const messageOf = (path: string): string => {
    try {
      parseQuery(path);
    } catch (error) {
      assert.equal((error as { errorCode?: unknown }).errorCode, "QUERY_INVALID");
      return (error as Error).message;
    }
    return "no error";
  };
  assert.match(messageOf("store.name"), /character 1: the query must start with \$/);
  assert.match(messageOf("$.store."), /character 9: expected a key name/);
  assert.match(messageOf("$.store name"), /character 9: unexpected text/);
  assert.match(messageOf("$[0"), /expected , or \]/);
  assert.match(messageOf("$[]"), /expected a key, an index, a slice, \* or a filter/);
  assert.match(messageOf("$['a]"), /no closing quote/);
  assert.match(messageOf("$['\\x']"), /unknown escape/);
  assert.match(messageOf("$[?@.a == ]"), /expected a value, @ or \$/);
  assert.match(messageOf("$[?5]"), /a value needs a comparison/);
  assert.match(messageOf("$[?@.a = 1]"), /expected , or \]/);
  assert.match(messageOf("$[?(@.a == 1]"), /expected \)/);
  assert.match(messageOf("$[?length(@.a) > 1]"), /functions are not supported/);
  assert.match(messageOf("$[?@.a[*] == 1]"), /a compared path must name one value/);
  assert.match(messageOf("$[?@..a == 1]"), /a compared path must name one value/);
  assert.match(messageOf("$[?@.a == 1e999]"), /the number is too large/);
  assert.match(messageOf("$[99999999999999999999]"), /the number is too large/);
  assert.match(messageOf("$[01]"), /expected , or \]/);
  assert.match(messageOf("$['a\nb']"), /a control character must be escaped/);
  assert.match(messageOf("$['a\tb']"), /a control character must be escaped/);
  assert.match(messageOf("$['\\uZZZZ']"), /expected four hex digits after \\u/);
  assert.match(messageOf("$['\\u12']"), /expected four hex digits after \\u/);
  assert.match(messageOf("$[?@[0,1] == 1]"), /a compared path must name one value/);
  assert.match(messageOf("$[?@[0:1] == 1]"), /a compared path must name one value/);
  assert.match(messageOf("$[?@[?@.a] == 1]"), /a compared path must name one value/);
  // The position counts from the start of the query as given, leading spaces included.
  assert.match(messageOf("$.store."), /character 9: expected a key name/);
  assert.match(messageOf("  $.store."), /character 11: expected a key name/);
  assert.match(messageOf("\t\n $[0"), /character 7: expected , or \]/);
  assert.match(messageOf("   store"), /character 4: the query must start with \$/);
  assert.match(messageOf(`$[?${"(".repeat(40)}@.a${")".repeat(40)}]`), /nested more than 32 levels/);
  assert.match(messageOf(`$${"[?@".repeat(40)}${"]".repeat(40)}`), /nested more than 32 levels/);
});

test("the limits stop large inputs with their own error codes", () => {
  assert.equal(errorCodeOf(() => query("{}", `$.${"a".repeat(MAX_QUERY_CHARS)}`)), "QUERY_TOO_LONG");
  assert.equal(errorCodeOf(() => query(`"${"a".repeat(MAX_JSON_CHARS)}"`, "$")), "INPUT_TOO_LARGE");
  assert.equal(errorCodeOf(() => query("{", "$")), "JSON_INVALID");
  assert.equal(errorCodeOf(() => query("", "$")), "JSON_INVALID");
  assert.equal(errorCodeOf(() => query('{"id":9007199254740993}', "$")), "UNSAFE_NUMBER");
  assert.equal(errorCodeOf(() => query("[1e999]", "$")), "UNSAFE_NUMBER");
  assert.equal(errorCodeOf(() => query('{"id":-9007199254740992}', "$.other")), "UNSAFE_NUMBER");
  assert.equal(errorCodeOf(() => query("[123456789012345678901234567890]", "$")), "UNSAFE_NUMBER");
  // A whole number written with a fraction loses digits in the same way.
  assert.equal(errorCodeOf(() => query('{"id":9007199254740993.0}', "$.id")), "UNSAFE_NUMBER");
  assert.equal(errorCodeOf(() => query("[-9007199254740993.00]", "$")), "UNSAFE_NUMBER");
  assert.deepEqual(find("$[*]", "[9007199254740991.0, 0.1, 1.5, 123456789.123456789]"), [9007199254740991, 0.1, 1.5, 123456789.12345679]);
  // A number written as a float is kept, however large, and a safe whole number at the edge too.
  assert.deepEqual(find("$.y", '{"x":1e16,"y":1}'), [1]);
  assert.deepEqual(
    find("$[*]", "[6.022e23, 1.5e300, 1E16, -2.5e20, 9.007199254740992e15, 9007199254740991, -9007199254740991]"),
    [6.022e23, 1.5e300, 1e16, -2.5e20, 9007199254740992, 9007199254740991, -9007199254740991],
  );
  assert.deepEqual(find("$.id", '{"id":"9007199254740993"}'), ["9007199254740993"]);

  const nested = (levels: number): string => `${"[".repeat(levels)}${"]".repeat(levels)}`;
  assert.equal(query(nested(MAX_DEPTH), "$").count, 1);
  assert.equal(errorCodeOf(() => query(nested(MAX_DEPTH + 1), "$")), "JSON_TOO_DEEP");
  assert.equal(query(JSON.stringify("[".repeat(MAX_DEPTH + 1)), "$").count, 1);
  assert.equal(query(JSON.stringify(`\\"${"[".repeat(MAX_DEPTH + 1)}`), "$").count, 1);
});

test("a query that fans out stops at the step limit", () => {
  const wide = JSON.stringify(Array.from({ length: 3000 }, (_, i) => i));
  assert.equal(errorCodeOf(() => query(wide, "$[?$[?$[*]]]")), "QUERY_TOO_EXPENSIVE");
  assert.equal(errorCodeOf(() => query(wide, "$[?$..x]")), "QUERY_TOO_EXPENSIVE");
  const shape = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`k${i}`, i]));
  const keys = JSON.stringify({ rows: JSON.parse(wide), shape, copy: shape });
  assert.equal(errorCodeOf(() => query(keys, "$.rows[?$.shape == $.copy]")), "QUERY_TOO_EXPENSIVE");
  const long = "x".repeat(200_000);
  const texts = JSON.stringify({ rows: JSON.parse(wide), a: `${long}a`, b: `${long}b` });
  assert.equal(errorCodeOf(() => query(texts, "$.rows[?$.a == $.b]")), "QUERY_TOO_EXPENSIVE");
  assert.equal(errorCodeOf(() => query(texts, "$.rows[?$.a < $.b]")), "QUERY_TOO_EXPENSIVE");
  assert.equal(query(texts, "$.rows[?$.a != $.rows]").count, 3000);
  const deep = `${'{"a":'.repeat(150)}1${"}".repeat(150)}`;
  assert.equal(errorCodeOf(() => query(deep, "$..*..*..*..*")), "QUERY_TOO_EXPENSIVE");
});

test("lists as long as the input limit allows can be read and filtered", () => {
  const million = `[${"1,".repeat(999_999)}3]`;
  assert.equal(query(million, "$[*]").count, 1_000_000);
  assert.deepEqual(query(million, "$[?@ == 3]").matches, [3]);
  const grid = JSON.stringify(Array.from({ length: 1000 }, () => Array.from({ length: 1000 }, () => 7)));
  assert.equal(query(grid, "$..nope").count, 0);
  assert.equal(query(grid, "$[*][0]").count, 1000);
});

test("a path that stops matching ends the walk, so a long path on a long list stays cheap", () => {
  const zeros = `[${"0,".repeat(329_999)}0]`;
  const path = `$[?@${".x".repeat(495)}]`;
  // Each pass over a path segment costs a step. Without the early return this query would make
  // 163 million passes and stop at the step limit, so a count of 0 proves the walk ended early.
  assert.equal(query(zeros, path).count, 0);
  assert.equal(errorCodeOf(() => query(zeros, `$[?@${"[0,0]".repeat(3)}${".x".repeat(40)}]`)), undefined);
  assert.deepEqual(find(`$${".a".repeat(100)}`, "{}"), []);
  assert.deepEqual(find("$.a.b.c", '{"a":{"b":{"c":1}}}'), [1]);
});

test("the result limit counts exactly what is written", () => {
  const at = JSON.stringify("x".repeat(MAX_RESULT_CHARS - 4));
  assert.equal(query(at, "$").result.length, MAX_RESULT_CHARS);
  assert.equal(errorCodeOf(() => query(JSON.stringify("x".repeat(MAX_RESULT_CHARS - 3)), "$")), "OUTPUT_TOO_LARGE");
  // Two matches cost their own length and one comma between them.
  const two = JSON.stringify(["x".repeat(2_499_997), "y".repeat(2_499_996)]);
  assert.equal(query(two, "$[*]").result.length, MAX_RESULT_CHARS);
  assert.equal(query(JSON.stringify(["x".repeat(2_499_996)]), "$[0,0]").result.length, MAX_RESULT_CHARS - 1);
  // The limit counts characters, so an emoji in the result is one and not two.
  const emoji = query(JSON.stringify("😀".repeat(2_500_000)), "$").result;
  assert.equal(countCharacters(emoji), 2_500_004);
  assert.equal(countCharacters(query(JSON.stringify("😀".repeat(MAX_RESULT_CHARS - 4)), "$").result), MAX_RESULT_CHARS);
  assert.equal(errorCodeOf(() => query(JSON.stringify("😀".repeat(MAX_RESULT_CHARS - 3)), "$")), "OUTPUT_TOO_LARGE");
  assert.equal(errorCodeOf(() => query(JSON.stringify(["x".repeat(2_499_997)]), "$[0,0]")), "OUTPUT_TOO_LARGE");
});

test("a result that repeats a large value stops at the result limit", () => {
  const big = JSON.stringify({ text: "x".repeat(600_000) });
  const path = `$[${Array.from({ length: 9 }, () => "'text'").join(",")}]`;
  assert.equal(errorCodeOf(() => query(big, path)), "OUTPUT_TOO_LARGE");
  assert.equal(query(big, "$['text','text']").count, 2);
});

test("the handler returns the result, the count and the matches", async () => {
  const output = await jsonQuery.handler({ json: store, query: "$.store.owner.name" }, {} as never);
  assert.deepEqual(output, { result: '["Ana"]', count: 1, matches: ["Ana"] });
});
