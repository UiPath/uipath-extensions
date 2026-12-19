import type { JsonSchema } from "@uipath/coded-functions-js-sdk";
import { CASE_TYPES } from "./_case.ts";
import { FORMATS } from "./_codec.ts";
import { FILTER_CLASSES, NORMALIZATION_FORMS, OPERATIONS, SIDES, UNITS, WHITESPACE_MODES } from "./_ops.ts";
import { MAX_TEXT_LENGTH } from "./_text.ts";

const schema = <const S extends JsonSchema>(value: S): S => value;

const orEmpty = <const T extends readonly string[]>(values: T): ["", ...T] => ["", ...values];

export const textInput = schema({
  type: "object",
  properties: {
    operation: {
      type: "string",
      enum: [...OPERATIONS],
      description:
        "What to do. Text edits: replace, regexReplace, changeCase, trim, pad, substring, truncate, repeat, concat, reverse, normalizeUnicode, normalizeWhitespace, stripTags, filterCharacters, encode, decode. Line edits: sortLines, uniqueLines, removeEmptyLines, reverseLines. Lists: split (text to list), join (list to text). Analysis: regexExtract, count. Each operation reads only the fields that its name or description below mentions.",
    },
    text: {
      type: "string",
      maxLength: MAX_TEXT_LENGTH,
      description: `The text to work on. Required for every operation except join. At most ${MAX_TEXT_LENGTH} characters.`,
    },
    interpretEscapes: {
      type: "boolean",
      default: false,
      description:
        "Read \\n, \\r, \\t, \\\\, \\xHH, \\uHHHH and \\u{H...} in search, replacement, separator, trimString, characters, padString, prefix, suffix and ellipsis as the characters they name. Use it to type a line break in a field. It never applies to text, items or a regex pattern.",
    },
    search: {
      type: "string",
      description: "replace and count. The plain text to look for. It is not a regex. It must not be empty.",
    },
    replacement: {
      type: "string",
      description:
        "replace and regexReplace. The text to put in place of each match. In replace it is used as is. In regexReplace, $1 to $99, $<name>, $& (the match), $` (before it), $' (after it) and $$ work like in JavaScript. Default is empty, which deletes the match.",
    },
    replaceAll: {
      type: "boolean",
      default: true,
      description: "replace and regexReplace. true replaces every match, false replaces only the first one.",
    },
    caseSensitive: {
      type: "boolean",
      default: true,
      description:
        "replace, count, uniqueLines and sortLines (locale mode). false ignores upper and lower case when it compares text. To ignore case in a regex, put i in flags.",
    },
    pattern: {
      type: "string",
      description:
        "regexReplace and regexExtract. A JavaScript regular expression without the surrounding slashes. Unicode mode is on, so \\p{L} and \\p{Lu} work and . matches one full character. At most 2000 characters. Patterns run on an engine that matches in linear time (RE2), so backreferences (\\1, \\k<name>), lookaheads ((?=...), (?!...)), captures inside a lookbehind, repeat counts over 1000, the class set syntax of the v flag and some Unicode properties, such as \\p{ASCII}, \\p{ID_Start} and Script_Extensions, are refused. \\p{...} takes general categories (\\p{L}, \\p{Letter}), scripts by their full name (\\p{Script=Greek}) and binary properties such as \\p{Alphabetic}. Lookbehind without captures works. A large pattern runs only on shorter text, and a run stops after 5 seconds.",
    },
    flags: {
      type: "string",
      description:
        "regexReplace, regexExtract and split with useRegex. Regex flags, any of i (ignore case), m (^ and $ match at every line, ending at \\n only), s (. matches line breaks), u (Unicode, on by default), v (Unicode sets) and d. g is set for you. Example: im.",
    },
    extractAll: {
      type: "boolean",
      default: false,
      description: "regexExtract. true returns every match, false returns only the first one.",
    },
    group: {
      type: "integer",
      minimum: 0,
      default: 0,
      description: "regexExtract. Which capture group to return. 0 is the whole match, 1 is the first (...) group. Ignored when groupName is set.",
    },
    groupName: {
      type: "string",
      description: "regexExtract. Name of a (?<name>...) group to return. It takes priority over group.",
    },
    separator: {
      type: "string",
      description:
        "split, join and repeat. split cuts the text at this text, or at this regex when useRegex is true, and it must not be empty. join and repeat put it between items or copies. Default for join and repeat is empty.",
    },
    useRegex: {
      type: "boolean",
      default: false,
      description: "split. true reads separator as a regex, with the flags field. Capture groups are not added to the result.",
    },
    limit: {
      type: "integer",
      minimum: 0,
      maximum: 100000,
      default: 0,
      description: "split. Largest number of parts. The last part keeps the rest of the text. 0, the default, means no limit.",
    },
    trimParts: {
      type: "boolean",
      default: false,
      description: "split. true trims white space from both ends of every part.",
    },
    removeEmpty: {
      type: "boolean",
      default: false,
      description: "split. true drops empty parts. It runs after trimParts and after limit.",
    },
    items: {
      type: "array",
      maxItems: 100000,
      items: { type: "string" },
      description: "join. The list of strings to join into one text.",
    },
    skipEmpty: {
      type: "boolean",
      default: false,
      description: "join. true leaves out empty strings before it joins.",
    },
    blankIsEmpty: {
      type: "boolean",
      default: true,
      description: "removeEmptyLines. true also removes lines that hold only white space. false removes only lines with no characters.",
    },
    caseType: {
      type: "string",
      enum: orEmpty(CASE_TYPES),
      description:
        "changeCase. upper and lower use Unicode rules and are not tied to a language. localeUpper and localeLower follow the language in locale. capitalize makes the first letter upper case and the rest lower case. title capitalizes every word and keeps the punctuation. camel, pascal, kebab, snake, constant and start split the text into words (at spaces, punctuation, digits and case changes) and join them as fooBar, FooBar, foo-bar, foo_bar, FOO_BAR and Foo Bar. Accents are kept, unlike a URL slug.",
    },
    locale: {
      type: "string",
      description:
        "changeCase with localeUpper or localeLower, and sortLines with sortMode locale. A BCP 47 language tag such as tr, de-DE or en-US. Turkish i becomes İ with tr. Default is the language of the runtime.",
    },
    side: {
      type: "string",
      enum: orEmpty(SIDES),
      description: "trim and pad. Which end to work on. Default is both for trim and start for pad. For pad, both puts the smaller half at the start.",
    },
    characters: {
      type: "string",
      description:
        "trim and filterCharacters. A set of characters. trim removes any of them from the chosen end. filterCharacters adds them to the classes it matches. For trim the default is all Unicode white space.",
    },
    trimString: {
      type: "string",
      description: "trim. A text to remove again and again from the chosen end, as one unit, for example ab. Cannot be used together with characters.",
    },
    targetLength: {
      type: "integer",
      minimum: 0,
      maximum: MAX_TEXT_LENGTH,
      description: "pad. The length to reach, counted in the chosen unit. Text that is already this long is returned as it is. pad never cuts.",
    },
    padString: {
      type: "string",
      default: " ",
      description: "pad. The filler. A long filler is repeated and cut at a character boundary. It must not be empty.",
    },
    unit: {
      type: "string",
      enum: orEmpty(UNITS),
      default: "grapheme",
      description:
        "pad, substring and truncate. What one position means. grapheme is what a reader sees as one character, so an emoji with skin tone or an é written as e and a combining accent counts as 1. codePoint counts Unicode code points.",
    },
    start: {
      type: "integer",
      default: 0,
      description: "substring. First position to keep, from 0. A negative number counts from the end of the text.",
    },
    end: {
      type: "integer",
      description: "substring. Position to stop at, not included. A negative number counts from the end. Cannot be used together with length.",
    },
    length: {
      type: "integer",
      minimum: 0,
      description: "substring. How many characters to keep from start. Cannot be used together with end.",
    },
    maxLength: {
      type: "integer",
      minimum: 0,
      maximum: MAX_TEXT_LENGTH,
      description: "truncate. The longest result allowed, ellipsis included, counted in the chosen unit.",
    },
    ellipsis: {
      type: "string",
      default: "…",
      description: "truncate. Text that marks the cut. It counts toward maxLength and is added only when the text was cut. Use an empty string for none.",
    },
    wordBoundary: {
      type: "boolean",
      default: false,
      description: "truncate. true cuts at the last white space before the limit, so no word is split in half.",
    },
    times: {
      type: "integer",
      minimum: 0,
      maximum: 1000000,
      description: "repeat. How many copies of the text to write. The result may not pass 4000000 characters.",
    },
    prefix: {
      type: "string",
      description: "concat. Text to put before the text.",
    },
    suffix: {
      type: "string",
      description: "concat. Text to put after the text. Set at least one of prefix and suffix.",
    },
    form: {
      type: "string",
      enum: orEmpty(NORMALIZATION_FORMS),
      default: "NFC",
      description:
        "normalizeUnicode. NFC joins letters and accents into single characters. NFD splits them. NFKC and NFKD also replace look-alike characters, such as the ligature ﬁ with fi and full-width letters with plain ones.",
    },
    whitespaceMode: {
      type: "string",
      enum: orEmpty(WHITESPACE_MODES),
      description:
        "normalizeWhitespace. collapse turns every run of white space into one space and trims both ends. removeAll deletes all white space. newlines turns every line break (CRLF, CR, LF, NEL, LS, PS) into the one in newline. removeInvisible deletes soft hyphen, zero-width space, word joiner, byte order mark and Mongolian vowel separator, and keeps zero-width joiners that emoji and some scripts need.",
    },
    newline: {
      type: "string",
      enum: orEmpty(["lf", "crlf"]),
      default: "lf",
      description: "normalizeWhitespace with whitespaceMode newlines. lf is \\n and crlf is \\r\\n.",
    },
    preserveNewlines: {
      type: "boolean",
      default: false,
      description: "normalizeWhitespace with whitespaceMode collapse. true collapses spaces and tabs inside each line and keeps the line breaks.",
    },
    descending: {
      type: "boolean",
      default: false,
      description: "sortLines. true sorts from Z to A.",
    },
    sortMode: {
      type: "string",
      enum: orEmpty(["codePoint", "locale"]),
      default: "codePoint",
      description: "sortLines. codePoint orders by Unicode code point, the same on every machine. locale orders like a dictionary for the language in locale.",
    },
    numeric: {
      type: "boolean",
      default: false,
      description: "sortLines with sortMode locale. true puts item 2 before item 10.",
    },
    format: {
      type: "string",
      enum: orEmpty(FORMATS),
      description:
        "encode and decode. base64, base64url and hex turn the text into bytes (see charset) and write them in that notation. url is percent-encoding. html and xml replace & < > \" ' with entities. decode needs valid input of the same format and fails on bad input instead of guessing.",
    },
    charset: {
      type: "string",
      default: "utf-8",
      description:
        "encode and decode with base64, base64url or hex. The text encoding of the bytes. Encoding supports utf-8, utf-16le, utf-16be, iso-8859-1 and us-ascii. Decoding also accepts other WHATWG labels such as windows-1252, shift_jis and gbk when the runtime knows them.",
    },
    addBom: {
      type: "boolean",
      default: false,
      description: "encode with base64, base64url or hex and charset utf-8, utf-16le or utf-16be. true puts a byte order mark first.",
    },
    stripBom: {
      type: "boolean",
      default: true,
      description: "decode with base64, base64url or hex. true removes a byte order mark from the start of the decoded text.",
    },
    urlScope: {
      type: "string",
      enum: orEmpty(["component", "uri"]),
      default: "component",
      description: "encode and decode with format url. component escapes every reserved character, as for one query value. uri keeps characters that a full URL needs, such as / ? # & =.",
    },
    plusAsSpace: {
      type: "boolean",
      default: false,
      description: "encode and decode with format url. true writes a space as + when it encodes, and reads + as a space when it decodes, as HTML forms do.",
    },
    entityScope: {
      type: "string",
      enum: orEmpty(["minimal", "nonAscii"]),
      default: "minimal",
      description: "encode with format html or xml. minimal escapes only & < > \" '. nonAscii also writes every character above U+007E as a numeric entity such as &#xE9;.",
    },
    preserveLineBreaks: {
      type: "boolean",
      default: true,
      description: "stripTags. true puts a line break where a block tag such as p, div, li or br was. false puts a space there. A < followed by a letter, / or ! counts as a tag, as in HTML.",
    },
    decodeEntities: {
      type: "boolean",
      default: true,
      description: "stripTags. true turns entities such as &amp; and &#233; into characters after the tags are gone. This is not a sanitizer. Do not use the result as safe HTML.",
    },
    filterMode: {
      type: "string",
      enum: orEmpty(["remove", "keep"]),
      description: "filterCharacters. remove deletes the characters that match classes or characters. keep deletes everything else.",
    },
    classes: {
      type: "array",
      maxItems: 5,
      items: { type: "string", enum: [...FILTER_CLASSES] },
      description: "filterCharacters. Character classes to match. letters includes combining marks. digits are decimal digits of any script. punctuation and symbols follow the Unicode general categories P and S.",
    },
  },
  required: ["operation"],
  additionalProperties: false,
});

const counts = schema({
  type: "object",
  description: "count. Sizes of the text.",
  properties: {
    characters: { type: "integer", description: "Characters as a reader sees them (grapheme clusters)." },
    codePoints: { type: "integer", description: "Unicode code points." },
    utf16Units: { type: "integer", description: "UTF-16 code units, the length JavaScript reports." },
    bytes: { type: "integer", description: "Bytes of the text in UTF-8." },
    words: { type: "integer", description: "Words, counted with Unicode word boundaries." },
    sentences: { type: "integer", description: "Sentences, counted with Unicode sentence boundaries." },
    lines: { type: "integer", description: "Lines. A final line break does not start a new line. Empty text has 0 lines." },
    paragraphs: { type: "integer", description: "Blocks of text separated by blank lines." },
    occurrences: { type: "integer", description: "How often search was found without overlap. Present only when search was set." },
  },
  required: ["characters", "codePoints", "utf16Units", "bytes", "words", "sentences", "lines", "paragraphs"],
  additionalProperties: false,
});

export const textOutput = schema({
  type: "object",
  properties: {
    operation: {
      type: "string",
      enum: [...OPERATIONS],
      description: "The operation that ran.",
    },
    text: {
      type: "string",
      description:
        "The result text. Set by every operation except split and count. For regexExtract it is the first extracted value, or an empty string when nothing matched.",
    },
    changed: {
      type: "boolean",
      description: "true when text differs from the input text. Set together with text, except for join, regexExtract, split and count.",
    },
    count: {
      type: "integer",
      description:
        "replace and regexReplace: replacements made. regexExtract: values returned. split: parts. join: items joined. uniqueLines and removeEmptyLines: lines removed.",
    },
    matched: {
      type: "boolean",
      description: "regexExtract. true when the pattern matched at least once, even if the chosen group was empty or did not take part.",
    },
    truncated: {
      type: "boolean",
      description: "truncate. true when the text was cut.",
    },
    items: {
      type: "array",
      items: { type: "string" },
      description: "split: the parts in order. regexExtract: the extracted values in order.",
    },
    counts,
  },
  required: ["operation"],
  additionalProperties: false,
});
