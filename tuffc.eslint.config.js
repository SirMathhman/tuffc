import functional from "eslint-plugin-functional";
import stylistic from "@stylistic/eslint-plugin";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    files: ["**/*.ts"],
    ignores: ["node_modules/**"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        projectService: true,
      },
    },
    plugins: {
      functional,
      "@stylistic": stylistic,
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      "functional/no-throw-statements": "error",
      "functional/no-classes": "error",
      "max-lines": ["error", { max: 500 }],
      "max-lines-per-function": ["error", { max: 100 }],
      "@stylistic/padding-line-between-statements": [
        "error",
        { blankLine: "always", prev: ["if", "while", "for"], next: "*" },
        {
          blankLine: "any",
          prev: ["if", "while", "for"],
          next: ["if", "while", "for"],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "TSTypeLiteral",
          message:
            "Object type literals are banned. Declare an interface instead, such as interface Point { readonly x: number }.",
        },
        {
          selector: "TSAsExpression",
          message:
            "Type assertions with 'as' are banned, because they bypass the type checker. Declare the type with an annotation, or narrow it with a type guard.",
        },
        {
          selector: "TSTypeAssertion",
          message:
            "Angle-bracket type assertions (<T>x) are banned, because they bypass the type checker. Declare the type with an annotation, or narrow it with a type guard.",
        },
        {
          selector: "TSNonNullExpression",
          message:
            "Non-null assertions (x!) are banned, because they bypass the type checker. Narrow the value with a check or a type guard.",
        },
        {
          selector: "TSLiteralType > Literal[raw=/^[\"']/]",
          message:
            "String literal types are banned, such as let foo: \"test\". Declare an enum instead, such as enum Greeting { Test = \"test\" }, and use its member as the type.",
        },
        {
          selector: "TSLiteralType > TemplateLiteral",
          message:
            "Template literal types are banned, such as type A = `x`. Declare an enum instead, and use its member as the type.",
        },
        {
          selector: "TSAnyKeyword",
          message:
            "The any type is banned, because it bypasses the type checker. Use unknown, or declare a specific type.",
        },
      ],
      "@typescript-eslint/ban-ts-comment": [
        "error",
        { "ts-ignore": true, "ts-expect-error": true },
      ],
    },
  },
  {
    files: ["**/*.test.ts"],
    rules: {
      "functional/no-throw-statements": "off",
    },
  },
  {
    // A compiled program stops at a failed check by throwing, from this one file.
    files: ["src/main/ts/runtime/trap.ts"],
    rules: {
      "functional/no-throw-statements": "off",
    },
  },
);
