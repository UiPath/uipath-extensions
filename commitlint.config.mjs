const node = "[a-z0-9-]+/[a-z0-9-]+";
const semver = String.raw`\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?`;
const register = new RegExp(`^Register ${node}( ${semver})?$`);
const listed = new RegExp(String.raw`^feat\(index\): list ${node} ${semver}$`);

export default {
  ignores: [
    (message) =>
      /^chore\(deps(-dev)?\): Bump /.test(message) ||
      register.test(message) ||
      listed.test(message),
  ],
  rules: {
    "type-enum": [
      2,
      "always",
      [
        "build",
        "chore",
        "ci",
        "docs",
        "feat",
        "fix",
        "perf",
        "refactor",
        "revert",
        "style",
        "test",
      ],
    ],
    "type-case": [2, "always", "lower-case"],
    "type-empty": [2, "never"],
    "scope-case": [2, "always", "kebab-case"],
    "subject-empty": [2, "never"],
    "subject-full-stop": [2, "never", "."],
    "header-max-length": [2, "always", 120],
    "body-leading-blank": [2, "always"],
    "footer-leading-blank": [2, "always"],
  },
};
