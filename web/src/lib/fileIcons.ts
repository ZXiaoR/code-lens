export type FileIconKind = 'code' | 'config' | 'doc' | 'style' | 'data' | 'shell' | 'docker'

export interface FileVisual {
  kind: FileIconKind
  color: string
  isConfig?: boolean
}

const CONFIG_EXACT = new Set([
  'package.json',
  'tsconfig.json',
  'biome.json',
  'makefile',
  'justfile',
  'cargo.toml',
  'go.mod',
  'go.sum',
  'pyproject.toml',
  'requirements.txt',
  'pnpm-workspace.yaml',
])

const CONFIG_EXTS = new Set(['json', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'env', 'lock'])

export function getFileVisual(fileName: string): FileVisual {
  const lower = fileName.toLowerCase()

  if (lower === 'dockerfile' || lower.startsWith('dockerfile.') || lower.startsWith('docker-compose')) {
    return { kind: 'docker', color: '#0284c7', isConfig: true }
  }

  if (
    CONFIG_EXACT.has(lower) ||
    lower.startsWith('.') ||
    /\.config\.[a-z]+$/.test(lower) ||
    /^tsconfig\..+\.json$/.test(lower)
  ) {
    return { kind: 'config', color: '#8b5cf6', isConfig: true }
  }

  const dot = lower.lastIndexOf('.')
  const ext = dot >= 0 ? lower.slice(dot + 1) : ''

  if (CONFIG_EXTS.has(ext)) {
    return { kind: 'config', color: '#8b5cf6', isConfig: true }
  }

  switch (ext) {
    case 'ts':
    case 'tsx':
      return { kind: 'code', color: '#2563eb' }
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return { kind: 'code', color: '#d97706' }
    case 'go':
      return { kind: 'code', color: '#0891b2' }
    case 'py':
      return { kind: 'code', color: '#3b82f6' }
    case 'rs':
      return { kind: 'code', color: '#ea580c' }
    case 'java':
    case 'kt':
    case 'c':
    case 'cpp':
    case 'h':
      return { kind: 'code', color: '#6366f1' }
    case 'css':
    case 'scss':
    case 'less':
      return { kind: 'style', color: '#db2777' }
    case 'html':
    case 'vue':
    case 'svelte':
      return { kind: 'style', color: '#e11d48' }
    case 'sql':
    case 'graphql':
    case 'prisma':
      return { kind: 'data', color: '#059669' }
    case 'sh':
    case 'bash':
    case 'zsh':
      return { kind: 'shell', color: '#16a34a' }
    case 'md':
    case 'mdx':
    case 'txt':
      return { kind: 'doc', color: '#0ea5e9' }
    default:
      return { kind: 'code', color: '#64748b' }
  }
}
