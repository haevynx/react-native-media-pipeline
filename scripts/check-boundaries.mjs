import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ALWAYS_FORBIDDEN_PATTERNS = [
  {
    name: 'react-native',
    test: (specifier) =>
      specifier === 'react-native' ||
      specifier.startsWith('react-native/') ||
      specifier.startsWith('react-native-'),
    reason: '@rn-media-pipeline/core must not import React Native or RN packages',
  },
  {
    name: 'react',
    test: (specifier) => specifier === 'react' || specifier.startsWith('react/'),
    reason: '@rn-media-pipeline/core must not import React UI frameworks',
  },
  {
    name: 'expo',
    test: (specifier) =>
      specifier === 'expo' || specifier.startsWith('expo/') || specifier.startsWith('expo-'),
    reason: '@rn-media-pipeline/core must not import Expo packages',
  },
  {
    name: 'sqlite',
    test: (specifier) => specifier.toLowerCase().includes('sqlite'),
    reason: '@rn-media-pipeline/core must not import SQLite drivers directly',
  },
  {
    name: 'aws-sdk',
    test: (specifier) => specifier === 'aws-sdk' || specifier.startsWith('@aws-sdk/'),
    reason: '@rn-media-pipeline/core must not import AWS/S3 SDKs',
  },
  {
    name: 'concrete-adapter',
    test: (specifier) =>
      specifier === '@rn-media-pipeline/react-native' ||
      specifier.startsWith('@rn-media-pipeline/react-native/') ||
      specifier.startsWith('@rn-media-pipeline/processor-') ||
      specifier.startsWith('@rn-media-pipeline/transport-') ||
      specifier === '@rn-media-pipeline/devtools' ||
      specifier.startsWith('@rn-media-pipeline/devtools/'),
    reason: '@rn-media-pipeline/core must not depend on concrete adapters or runtime packages',
  },
  {
    name: 'workspace-escape',
    test: (specifier) =>
      specifier.startsWith('..') &&
      /(\.\.\/)+((packages|apps)\/|react-native|testing|processor-|transport-)/.test(specifier),
    reason: '@rn-media-pipeline/core must not import across package boundaries via relative paths',
  },
];

const TEST_ONLY_PACKAGES = [
  {
    name: 'testing-package',
    test: (specifier) =>
      specifier === '@rn-media-pipeline/testing' ||
      specifier.startsWith('@rn-media-pipeline/testing/'),
    reason: 'Production core source files must not import @rn-media-pipeline/testing',
  },
];

/**
 * Strip JS/TS comments while preserving string literals and newline counts.
 */
function stripCommentsPreservingLines(source) {
  let out = '';
  let i = 0;
  const len = source.length;
  let state = 'code'; // 'code' | 'single' | 'double' | 'template' | 'line_comment' | 'block_comment'

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (state === 'code') {
      if (ch === '/' && next === '/') {
        state = 'line_comment';
        i += 2;
        continue;
      }
      if (ch === '/' && next === '*') {
        state = 'block_comment';
        i += 2;
        continue;
      }
      if (ch === "'") {
        state = 'single';
      } else if (ch === '"') {
        state = 'double';
      } else if (ch === '`') {
        state = 'template';
      }
      out += ch;
      i += 1;
    } else if (state === 'line_comment') {
      if (ch === '\n') {
        state = 'code';
        out += '\n';
      }
      i += 1;
    } else if (state === 'block_comment') {
      if (ch === '*' && next === '/') {
        state = 'code';
        i += 2;
      } else {
        if (ch === '\n') {
          out += '\n';
        }
        i += 1;
      }
    } else {
      // inside string/template literal
      if (ch === '\\' && i + 1 < len) {
        out += ch + next;
        i += 2;
        continue;
      }
      if (
        (state === 'single' && ch === "'") ||
        (state === 'double' && ch === '"') ||
        (state === 'template' && ch === '`')
      ) {
        state = 'code';
      }
      out += ch;
      i += 1;
    }
  }

  return out;
}

function extractImportSpecifiers(source) {
  const cleaned = stripCommentsPreservingLines(source);
  const specifiers = [];
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[^'"`;]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];

  for (const regex of patterns) {
    for (const match of cleaned.matchAll(regex)) {
      const specifier = match[1];
      if (!specifier) {
        continue;
      }
      const line = cleaned.slice(0, match.index ?? 0).split('\n').length;
      specifiers.push({ specifier, line });
    }
  }

  return specifiers;
}

function isTestFile(normalizedPath) {
  return (
    normalizedPath.includes('/__tests__/') ||
    normalizedPath.endsWith('.test.ts') ||
    normalizedPath.endsWith('.test.tsx') ||
    normalizedPath.endsWith('.spec.ts') ||
    normalizedPath.endsWith('.spec.tsx')
  );
}

/**
 * Validate boundary rules for files under `packages/core/src/`.
 * @param {Array<{ path: string, content: string }>} sourceFiles
 * @returns {{ ok: boolean, violations: Array<{ file: string, specifier: string, line: number, reason: string }> }}
 */
export function checkCoreImports(sourceFiles) {
  const violations = [];

  for (const file of sourceFiles) {
    const normalizedPath = file.path.replaceAll('\\', '/');
    if (!normalizedPath.includes('packages/core/src/')) {
      continue;
    }

    const rules = isTestFile(normalizedPath)
      ? ALWAYS_FORBIDDEN_PATTERNS
      : [...ALWAYS_FORBIDDEN_PATTERNS, ...TEST_ONLY_PACKAGES];

    const imports = extractImportSpecifiers(file.content);
    for (const { specifier, line } of imports) {
      for (const rule of rules) {
        if (rule.test(specifier)) {
          violations.push({
            file: normalizedPath,
            specifier,
            line,
            reason: rule.reason,
          });
          break;
        }
      }
    }
  }

  return {
    ok: violations.length === 0,
    violations,
  };
}

function walkTypeScriptFiles(dirPath, rootDir) {
  if (!fs.existsSync(dirPath)) {
    return [];
  }

  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkTypeScriptFiles(fullPath, rootDir));
    } else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) {
      files.push({
        path: path.relative(rootDir, fullPath).replaceAll('\\', '/'),
        content: fs.readFileSync(fullPath, 'utf8'),
      });
    }
  }

  return files;
}

export function main(rootDir = process.cwd()) {
  const coreSrcDir = path.join(rootDir, 'packages', 'core', 'src');
  if (!fs.existsSync(coreSrcDir)) {
    console.log('[check:boundaries] packages/core/src not found yet — skipping (0 violations).');
    return 0;
  }

  const sourceFiles = walkTypeScriptFiles(coreSrcDir, rootDir);
  const result = checkCoreImports(sourceFiles);

  if (!result.ok) {
    console.error(`[check:boundaries] Found ${result.violations.length} boundary violation(s):`);
    for (const v of result.violations) {
      console.error(`  - ${v.file}:${v.line} imports "${v.specifier}" (${v.reason})`);
    }
    return 1;
  }

  console.log(`[check:boundaries] Verified ${sourceFiles.length} core file(s) — 0 violations.`);
  return 0;
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  process.exitCode = main();
}
