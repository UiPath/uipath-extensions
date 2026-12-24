import assert from "node:assert/strict";
import { test } from "node:test";
import jsonQuery, {
  MAX_DEPTH,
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

test("a list of selectors reads each one in order", () => {
  assert.deepEqual(find("$.store.books[0,2].title"), ["Dune", "Ulysses"]);
  assert.deepEqual(find("$.store.books[0]['title','price']"), ["Dune", 9.5]);
  assert.deepEqual(find("$.store.books[0, 0].title"), ["Dune", "Dune"]);
});

test(".. finds a key at any depth in document order", () => {
  assert.deepEqual(find("$..name"), ["Corner Books", "Ana"]);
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
  assert.deepEqual(find("$.id", '{"id":"9007199254740993"}'), ["9007199254740993"]);

  const nested = (levels: number): string => `${"[".repeat(levels)}${"]".repeat(levels)}`;
  assert.equal(query(nested(MAX_DEPTH), "$").count, 1);
  assert.equal(errorCodeOf(() => query(nested(MAX_DEPTH + 1), "$")), "JSON_TOO_DEEP");
  assert.equal(query(JSON.stringify("[".repeat(MAX_DEPTH + 1)), "$").count, 1);
  assert.equal(query(JSON.stringify(`\\"${"[".repeat(MAX_DEPTH + 1)}`), "$").count, 1);
});

test("a query that fans out stops at the step limit", () => {
  const wide = JSON.stringify(Array.from({ length: 2000 }, (_, i) => i));
  assert.equal(errorCodeOf(() => query(wide, "$[?$[?$[*]]]")), "QUERY_TOO_EXPENSIVE");
  assert.equal(errorCodeOf(() => query(wide, "$[?$..x]")), "QUERY_TOO_EXPENSIVE");
  const shape = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`k${i}`, i]));
  const keys = JSON.stringify({ rows: JSON.parse(wide), shape, copy: shape });
  assert.equal(errorCodeOf(() => query(keys, "$.rows[?$.shape == $.copy]")), "QUERY_TOO_EXPENSIVE");
  const long = "x".repeat(40_000);
  const texts = JSON.stringify({ rows: JSON.parse(wide), a: `${long}a`, b: `${long}b` });
  assert.equal(errorCodeOf(() => query(texts, "$.rows[?$.a == $.b]")), "QUERY_TOO_EXPENSIVE");
  assert.equal(errorCodeOf(() => query(texts, "$.rows[?$.a < $.b]")), "QUERY_TOO_EXPENSIVE");
  assert.equal(query(texts, "$.rows[?$.a != $.rows]").count, 2000);
  const deep = `${'{"a":'.repeat(150)}1${"}".repeat(150)}`;
  assert.equal(errorCodeOf(() => query(deep, "$..*..*..*..*")), "QUERY_TOO_EXPENSIVE");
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
