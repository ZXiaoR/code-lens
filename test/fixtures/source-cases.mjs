const longClass = [
  'export class Agent {',
  '  private value = 0',
  ...Array.from({ length: 8 }, (_, i) => [
    `  /** Method ${i} */`,
    `  work${i}(input: string): number;`,
    `  work${i}(input: number): number;`,
    `  work${i}(input: string | number): number {`,
    '    if (!input) return this.value',
    '    return this.value + Number(input)',
    '  }', '',
  ]).flat(),
  '}',
].join('\n')
const longFunction = ['export function process(input: number) {', '  let result = input',
  ...Array.from({ length: 6 }, (_, i) => [
    '', `  // Phase ${i}`,
    `  if (result > ${i}) {`,
    ...Array.from({ length: 28 }, (_, j) => `    result += ${j}`),
    '  }',
  ]).flat(), '  return result', '}'].join('\n')
export const sourceCases = [
  { path: 'imports.ts', content: "import base, { scale as adjust } from './dep'\nimport * as ops from './ops'\nexport function run(scale: number) {\n if (scale > 0) return adjust(scale)\n return ops.fallback(scale)\n}\n" },
  { path: 'templates.ts', content: ['/* comment with } and ( */', 'export function first(x: number) {', '  const text = `hello ${x > 0 ? `${x}` : "}"}`', '  return /[}(/]/.test(text) ? x / 2 : 0', '}', '', 'export const second = (value: number) => value + 1'].join('\n') },
  { path: 'Card.tsx', content: 'export function Card({ x }: { x: number }) {\n  return (<div><span>{x / 2}</span></div>)\n}\n' },
  { path: 'worker.py', content: 'from helper import scale\n\n@decorator\nclass Worker:\n    def run(self, x):\n        if x > 0:\n            return scale(x)\n        return 0\n' },
  { path: 'service.go', content: 'package service\n\nimport "fmt"\n\ntype Worker struct { Value int }\n\nfunc (w *Worker) Run(x int) int {\n if x > 0 {\n  fmt.Println(x)\n  return x * 2\n }\n return 0\n}\n' },
  { path: 'lib.rs', content: "use crate::helper;\n\nstruct Worker<'a> { value: &'a str }\nimpl<'a> Worker<'a> {\n pub fn run(&self) -> usize {\n  self.value.len()\n }\n}\n" },
  { path: 'class.ts', content: longClass },
  { path: 'large.ts', content: longFunction },
  { path: 'class.unknown', content: longClass },
  { path: 'large.unknown', content: longFunction },
  { path: 'indent.unknown', content: 'root\n  "strange quote\n  block\n    child\nnext\n  value\n' },
  { path: 'empty.ts', content: '' },
  { path: 'trailing.ts', content: 'export const count = 1\n\n\n' },
  { path: 'invalid.ts', content: 'export function incomplete(x: number) {\n if (x > 0) {\n  return x\n' },
  { path: 'Example.java', content: 'class Example {\n  public int run(int x) {\n    return x * 2;\n  }\n}\n' },
]
