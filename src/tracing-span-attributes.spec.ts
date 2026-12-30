import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import ts from 'typescript';

import { SanitizingSpanExporter } from './tracing-sanitizing-exporter';

const DROPPED_ON_PURPOSE = ['url.query'];
const NAME_SETTERS = ['setAttribute', 'setAttributes'];
const SPAN_STARTERS = ['withSpan', 'withSpanSync'];

function literalKeys(node: ts.Node, keys: string[]): void {
  if (
    (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
    (ts.isStringLiteral(node.name) || ts.isIdentifier(node.name))
  ) {
    keys.push(node.name.text);
    return;
  }
  ts.forEachChild(node, (child) => literalKeys(child, keys));
}

function attributeNamesIn(source: ts.SourceFile): string[] {
  const names: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (
        ts.isPropertyAccessExpression(callee) &&
        NAME_SETTERS.includes(callee.name.text)
      ) {
        const [first] = node.arguments;
        if (ts.isStringLiteral(first)) names.push(first.text);
        else literalKeys(first, names);
      }
      if (
        ts.isIdentifier(callee) &&
        SPAN_STARTERS.includes(callee.text) &&
        node.arguments[2]
      ) {
        literalKeys(node.arguments[2], names);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

function attributeNamesSetInSource(): string[] {
  const files = readdirSync(__dirname, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
    .map((file) => join(__dirname, file));
  const names = files.flatMap((file) =>
    attributeNamesIn(
      ts.createSourceFile(
        file,
        readFileSync(file, 'utf8'),
        ts.ScriptTarget.Latest,
      ),
    ),
  );
  return [...new Set(names)].sort();
}

function exportedNames(names: string[]): string[] {
  const memory = new InMemorySpanExporter();
  const provider = new TracerProvider({
    spanProcessors: [
      new SimpleSpanProcessor({
        exporter: new SanitizingSpanExporter(memory),
      }),
    ],
  });
  const span = provider.getTracer('test').startSpan('v2.search');
  for (const name of names) span.setAttribute(name, 'x');
  span.end();
  return Object.keys(memory.getFinishedSpans()[0].attributes).sort();
}

describe('span attributes Norse-API sets', () => {
  it('keeps the eligibility status of a v2 search', () => {
    expect(exportedNames(['v2.eligibility.status'])).toEqual([
      'v2.eligibility.status',
    ]);
  });

  it('exports every attribute name the source sets', () => {
    const set = attributeNamesSetInSource().filter(
      (name) => !DROPPED_ON_PURPOSE.includes(name),
    );

    expect(set).toContain('v2.eligibility.status');
    expect(exportedNames(set)).toEqual(set);
  });
});
