import functional from "eslint-plugin-functional";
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
    },
    rules: {
      "functional/type-declaration-immutability": "warn",
      "functional/no-throw-statements": "warn",
      "functional/no-classes": "error",
      "no-restricted-syntax": [
        "error",
        {
          selector: "TSTypeLiteral",
          message:
            "Object type literals are banned. Declare an interface instead, such as interface Point { readonly x: number }.",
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
  {
    // The AST and scope types hold arrays and Maps, which the rule classifies as
    // ReadonlyDeep and ReadonlyShallow rather than Immutable. They are readonly in
    // every field the code writes, so the rule is off for these files only.
    files: [
      "src/interpret/parse.ts",
      "src/interpret/parse-expr.ts",
      "src/interpret/parse-block.ts",
      "src/interpret/evaluate.ts",
    ],
    rules: {
      "functional/type-declaration-immutability": "off",
    },
  },
);
