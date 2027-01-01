// Run: node --test .pi/extensions/no-unchecked-rewrite/rules.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { verdict } from "./rules.ts";

const bash = (command: string) => verdict("bash", { command });
const python = (script: string) => bash(`cd x && python3 - <<'EOF'\n${script}\nEOF\ngit diff`);

const blocks = (scripts: string[]) => {
  for (const script of scripts) assert.equal(python(script).kind, "block", script);
};
const allows = (scripts: string[]) => {
  for (const script of scripts) assert.equal(python(script).kind, "allow", script);
};

test("a file written back after an unchecked replacement is blocked, with what to do instead", () => {
  const result = python(
    "p='a.ts'\ns=open(p).read()\ns=s.replace('''one''','''two''')\nopen(p,'w').write(s)",
  );
  assert.equal(result.kind, "block");
  assert.match(
    result.kind === "block" ? result.reason : "",
    /Use the edit tool, or assert that each old text matched before writing the file\./,
  );
});

test("every way to read and write the same file counts", () => {
  blocks([
    "s=open('a.ts').read()\nopen('a.ts','w').write(s.replace('a','b',1))",
    "s=open('a.ts').read()\nopen('a.ts', mode='w', encoding='utf8').write(s.replace('a','b'))",
    "with open(p) as f:\n    s = f.read()\ns = s.replace('a', 'b')\nwith open(p, 'w') as f:\n    f.write(s)",
    "p = Path('a.ts')\np.write_text(p.read_text().replace('a', 'b'))",
    "from pathlib import Path\nPath('a.ts').write_text(Path('a.ts').read_text().replace('a', 'b'))",
    "with open(p, 'r+') as f:\n    s = f.read().replace('a', 'b')\n    f.seek(0)\n    f.write(s)",
    "with p.open() as f:\n    s = f.read()\nwith p.open('w') as f:\n    f.write(s.replace('a', 'b'))",
    "import re\ns=open(p).read()\ns=re.sub(r'a+','b',s)\nopen(p,'w').write(s)",
    "import re\nold=re.compile('a+')\nopen(p,'w').write(old.sub('b', open(p).read()))",
    "for p in files:\n    s=open(p).read()\n    s=s.replace('a','b')\n    open(p,'w').write(s)",
    "def change(p, old, new):\n    s=open(p).read()\n    open(p,'w').write(s.replace(old,new))",
  ]);
});

test("Python is found in a heredoc, in -c and in a script file the call writes", () => {
  const script = "s=open(p).read()\nopen(p,'w').write(s.replace('a','b'))";
  for (const command of [
    `python - <<EOF\n${script}\nEOF`,
    `python3 <<'E' && pnpm check\n${script}\nE`,
    `/usr/bin/python3.13 - <<-"EOF"\n${script}\n\tEOF`,
    `cat > .scratch/change.py <<'EOF'\n${script}\nEOF\npython3 .scratch/change.py`,
    `cat > change.py <<'EOF'\n${script}\nEOF\nchmod +x change.py && ./change.py`,
    `python3 -c "${script}"`,
    `python3 -c "s=open(\\"a\\").read(); open(\\"a\\",\\"w\\").write(s.replace(\\"a\\",\\"b\\"))"`,
  ])
    assert.equal(bash(command).kind, "block", command);
});

test("a check mentioned in a text, a comment or a loop is no check", () => {
  blocks([
    "s=open(p).read()\ns=s.replace('expect(a)','assert a == b in c')\nopen(p,'w').write(s)",
    "s=open(p).read()  # assert it is there\ns=s.replace('a','b')\nopen(p,'w').write(s)",
    "for p, old in pairs:\n    s=open(p).read()\n    open(p,'w').write(s.replace(old,'b'))",
    "if __name__ == '__main__':\n    s=open(p).read()\n    open(p,'w').write(s.replace('a','b'))",
    "s=open(p).read()\nstart=s.index('one')\ns=s[start:].replace('two','three')\nopen(p,'w').write(s)",
    "s=open(p).read()\ns.find('one')\nopen(p,'w').write(s.replace('one','two'))",
  ]);
});

test("a rewrite that looks whether its old text was there passes", () => {
  allows([
    "s=open(p).read()\nassert 'a' in s\nopen(p,'w').write(s.replace('a','b'))",
    "s=open(p).read()\nassert s.count(old) == 1, old\nopen(p,'w').write(s.replace(old,new))",
    "s=open(p).read()\nif s.count(old) != 1: raise SystemExit(old)\nopen(p,'w').write(s.replace(old,new))",
    "s=open(p).read()\nif old not in s:\n    raise SystemExit('gone')\nopen(p,'w').write(s.replace(old,new))",
    "s=open(p).read()\nn=s.replace('a','b')\nif n == s: raise SystemExit('nothing changed')\nopen(p,'w').write(n)",
    "s=open(p).read()\nn=s.replace('a','b')\nif n!=s: open(p,'w').write(n); print(p)",
    "import re\ns,n=re.subn('a','b',open(p).read())\nprint(n)\nopen(p,'w').write(s.replace('c','d'))",
    "s=open(p).read()\ns.index('one')\nopen(p,'w').write(s.replace('one','two'))",
    "s=open(p).read()\nif s.find('one') < 0: raise SystemExit('gone')\nopen(p,'w').write(s.replace('one','two'))",
    "s=open(p).read()\nold=s[s.index('one'):s.index('two')]\nopen(p,'w').write(s.replace(old,'three'))",
  ]);
});

test("Python that replaces nothing in a file it writes back passes", () => {
  allows([
    "print(open(p).read().replace('a','b'))",
    "import sys\nsys.stdout.write(open(p).read().replace('a','b'))",
    "s=open('a.ts').read()\nopen('b.ts','w').write(s.replace('a','b'))",
    "rows=[r.replace('-',' ') for r in names]\nopen('report.md','w').write('\\n'.join(rows))",
    "s=open(p).read()\nopen(p,'w').write(s + 'one more line')",
    "import os\ns=open(p).read()\nopen(p,'w').write(s)\nos.replace(p, q)",
    "s=p.read_text()\np.write_text(s)\np.replace(q)",
    "import json\nd=json.load(open(p))\nd['at']=now.replace(tzinfo=None, microsecond=0)\njson.dump(d,open(p,'w'))",
    "open('a.ts','w').write('''s=open(p).read()\nopen(p,'w').write(s.replace(old,new))''')",
  ]);
});

test("a call that runs no Python, and other tools, are not looked at", () => {
  const script = "s=open(p).read()\nopen(p,'w').write(s.replace('a','b'))";
  for (const command of [
    `cat > notes.md <<'EOF'\n${script}\nEOF`,
    `cat > fixture.py <<'EOF'\n${script}\nEOF\ngit add fixture.py`,
    "python3 scripts/check-records.py",
    "rg -n 's.replace(' scripts",
    `git commit -m "Block python that does open(p,'w').write(s.replace(a,b))"`,
  ])
    assert.equal(bash(command).kind, "allow", command);
  assert.equal(verdict("write", { command: `python3 - <<E\n${script}\nE` }).kind, "allow");
  assert.equal(verdict("bash", {}).kind, "allow");
});
