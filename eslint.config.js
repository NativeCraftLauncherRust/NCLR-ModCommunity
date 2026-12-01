import eslint from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {ignores: ['node_modules/**','**/dist/**','**/.cloudflare/**','.wrangler/**','playwright-report/**','test-results/**']},
  {files: ['**/*.ts','**/*.tsx','**/*.js','**/*.mjs'], ...eslint.configs.recommended,
    languageOptions: {globals: {...globals.browser,...globals.node,...globals.worker,HTMLRewriter:'readonly'}}},
  ...tseslint.configs.recommended,
  {files:['**/*.ts','**/*.tsx'],rules:{'no-undef':'off','@typescript-eslint/no-unused-vars':['error',{argsIgnorePattern:'^_',varsIgnorePattern:'^_'}]}},
)
