import { execFileSync } from 'child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const SCRIPT = join(__dirname, '../../../scripts/generate-sune-needs.py');

const SOURCE = `
T1 = [("N-AAA", "Area", "An Area", "What the area covers.", False)]

def row(name, display, public_boundary):
    return dict(tier1="N-AAA", name=name, display=display, spoken="Spoken.", state="State.",
                public_boundary=public_boundary,
                private_boundary="A private Characteristic sentence.")

N = [
    row("First Need", "First", 'Urgency of a category is "Second Need".'),
    row("Second Need", "Second", ""),
]
`;

describe('generate-sune-needs.py', () => {
  let dir: string;
  let generated: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'sune-source-'));
    const source = join(dir, 'proposed-changes/sune/v1');
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, 'sune_v1.py'), SOURCE);
    writeFileSync(join(source, 'draft-1-extract.json'), '{}');
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
    git('init');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'source');
    const out = join(dir, 'needs.ts');
    execFileSync(
      'python3',
      [
        SCRIPT,
        '--arch-docs',
        dir,
        '--ref',
        'HEAD',
        '--out',
        out,
        '--fixture',
        join(dir, 'definitions.json'),
      ],
      { stdio: 'pipe' },
    );
    generated = readFileSync(out, 'utf8');
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('copies a public sentence whole, whatever words it holds', () => {
    expect(generated).toContain(
      `tellApart: 'Urgency of a category is "Second" (N-AAA-02).',`,
    );
  });

  it('publishes nothing that the source marks private', () => {
    expect(generated).not.toContain('private');
  });
});
