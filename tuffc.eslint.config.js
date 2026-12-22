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
      "functional/type-declaration-immutability": "error",
      "functional/no-throw-statements": "error",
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
);
