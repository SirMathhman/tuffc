import functional from "eslint-plugin-functional";
import tseslint from "typescript-eslint";

export default tseslint.config({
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
  },
});
