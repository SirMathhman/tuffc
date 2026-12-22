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
    },
    rules: {
      "functional/type-declaration-immutability": "error",
      "functional/no-throw-statements": "error",
      "functional/no-classes": "error",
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
      ],
    },
  },
  {
    files: ["**/*.test.ts"],
    rules: {
      "functional/no-throw-statements": "off",
    },
  },
);
