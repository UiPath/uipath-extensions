const LATIN1 =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml".split(
    " ",
  );

const GREEK_UPPER =
  "Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho".split(" ");
const GREEK_UPPER_AFTER_SIGMA = "Sigma Tau Upsilon Phi Chi Psi Omega".split(" ");
const GREEK_LOWER =
  "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf sigma tau upsilon phi chi psi omega".split(
    " ",
  );

const OTHERS: Record<string, number> = {
  quot: 34,
  amp: 38,
  apos: 39,
  lt: 60,
  gt: 62,
  OElig: 338,
  oelig: 339,
  Scaron: 352,
  scaron: 353,
  Yuml: 376,
  fnof: 402,
  circ: 710,
  tilde: 732,
  thetasym: 977,
  upsih: 978,
  piv: 982,
  ensp: 8194,
  emsp: 8195,
  thinsp: 8201,
  zwnj: 8204,
  zwj: 8205,
  lrm: 8206,
  rlm: 8207,
  ndash: 8211,
  mdash: 8212,
  lsquo: 8216,
  rsquo: 8217,
  sbquo: 8218,
  ldquo: 8220,
  rdquo: 8221,
  bdquo: 8222,
  dagger: 8224,
  Dagger: 8225,
  bull: 8226,
  hellip: 8230,
  permil: 8240,
  prime: 8242,
  Prime: 8243,
  lsaquo: 8249,
  rsaquo: 8250,
  oline: 8254,
  frasl: 8260,
  euro: 8364,
  image: 8465,
  weierp: 8472,
  real: 8476,
  trade: 8482,
  alefsym: 8501,
  larr: 8592,
  uarr: 8593,
  rarr: 8594,
  darr: 8595,
  harr: 8596,
  crarr: 8629,
  lArr: 8656,
  uArr: 8657,
  rArr: 8658,
  dArr: 8659,
  hArr: 8660,
  forall: 8704,
  part: 8706,
  exist: 8707,
  empty: 8709,
  nabla: 8711,
  isin: 8712,
  notin: 8713,
  ni: 8715,
  prod: 8719,
  sum: 8721,
  minus: 8722,
  lowast: 8727,
  radic: 8730,
  prop: 8733,
  infin: 8734,
  ang: 8736,
  and: 8743,
  or: 8744,
  cap: 8745,
  cup: 8746,
  int: 8747,
  there4: 8756,
  sim: 8764,
  cong: 8773,
  asymp: 8776,
  ne: 8800,
  equiv: 8801,
  le: 8804,
  ge: 8805,
  sub: 8834,
  sup: 8835,
  nsub: 8836,
  sube: 8838,
  supe: 8839,
  oplus: 8853,
  otimes: 8855,
  perp: 8869,
  sdot: 8901,
  lceil: 8968,
  rceil: 8969,
  lfloor: 8970,
  rfloor: 8971,
  lang: 9001,
  rang: 9002,
  loz: 9674,
  spades: 9824,
  clubs: 9827,
  hearts: 9829,
  diams: 9830,
};

const NAMED = new Map<string, number>();
LATIN1.forEach((name, index) => NAMED.set(name, 160 + index));
GREEK_UPPER.forEach((name, index) => NAMED.set(name, 913 + index));
GREEK_UPPER_AFTER_SIGMA.forEach((name, index) => NAMED.set(name, 931 + index));
GREEK_LOWER.forEach((name, index) => NAMED.set(name, 945 + index));
for (const [name, code] of Object.entries(OTHERS)) NAMED.set(name, code);

const XML_NAMED = new Map<string, number>([
  ["quot", 34],
  ["amp", 38],
  ["apos", 39],
  ["lt", 60],
  ["gt", 62],
]);

const WINDOWS_1252 = [
  0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8d, 0x017d,
  0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x9d,
  0x017e, 0x0178,
];

export function codePointForReference(code: number, html: boolean): number | null {
  if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return html ? 0xfffd : null;
  if (html) {
    if (code === 0 || (code >= 0xd800 && code <= 0xdfff)) return 0xfffd;
    if (code >= 0x80 && code <= 0x9f) return WINDOWS_1252[code - 0x80] as number;
    return code;
  }
  if (code >= 0xd800 && code <= 0xdfff) return null;
  return code;
}

const INVALID_XML_CHAR = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF￾￿]/u;

const REFERENCE =/&(?:#([0-9]{1,8})|#[xX]([0-9a-fA-F]{1,8})|([A-Za-z][A-Za-z0-9]{1,31}));/g;

export function decodeEntities(text: string, mode: "html" | "xml"): string {
  const html = mode === "html";
  return text.replace(REFERENCE, (whole, decimal?: string, hexadecimal?: string, name?: string) => {
    let code: number | undefined;
    if (decimal !== undefined) code = Number.parseInt(decimal, 10);
    else if (hexadecimal !== undefined) code = Number.parseInt(hexadecimal, 16);
    else if (name !== undefined) code = (html ? NAMED : XML_NAMED).get(name);
    if (code === undefined) return whole;
    const point = codePointForReference(code, html);
    if (point === null) return whole;
    const char = String.fromCodePoint(point);
    return !html && INVALID_XML_CHAR.test(char) ? whole : char;
  });
}

export function firstInvalidXmlCharacter(text: string): string | null {
  const found = INVALID_XML_CHAR.exec(text);
  return found === null ? null : found[0];
}

export function encodeEntities(text: string, mode: "html" | "xml", scope: "minimal" | "nonAscii"): string {
  const apostrophe = mode === "html" ? "&#39;" : "&apos;";
  let out = "";
  for (const char of text) {
    switch (char) {
      case "&":
        out += "&amp;";
        break;
      case "<":
        out += "&lt;";
        break;
      case ">":
        out += "&gt;";
        break;
      case '"':
        out += "&quot;";
        break;
      case "'":
        out += apostrophe;
        break;
      default: {
        const code = char.codePointAt(0) as number;
        out += scope === "nonAscii" && code > 0x7e ? `&#x${code.toString(16).toUpperCase()};` : char;
      }
    }
  }
  return out;
}
