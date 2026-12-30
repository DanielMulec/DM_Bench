// Run: node --test .pi/extensions/no-skipped-hooks/rules.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { verdict } from "./rules.ts";

const bash = (command: string) => verdict("bash", { command });

test("a Git command with --no-verify is blocked", () => {
  for (const command of [
    'git commit -q --no-verify -m "fixup! Say what a Turn did (#93)"',
    'git commit -m "a message; with & and | in it" --no-verify',
    "git add -A && git commit --amend --no-edit --no-verify",
    "git -C ../DM_Bench -c user.name=x commit --no-verify -F -",
    "timeout 600 /usr/bin/git push --no-verify origin main",
    "git merge --no-verify --ff-only x",
    "git commit \\\n  --no-verify \\\n  -m x",
    "git commit --no-verify -F - <<'EOF'\nA message (#1)\nEOF",
    "git commit -F - <<'EOF' --no-verify\nA message (#1)\nEOF",
    "git commit -m \"$(cat <<'EOF'\nIt's a message (#1)\nEOF\n)\" --no-verify",
    "# it's one commit\ngit commit --no-verify -m 'x'",
    "out=$(git commit --no-verify -m x)",
    "git commit -m $(git commit --no-verify -m x)",
    'git commit -m "--no-verify" --no-verify',
    'git commit -m "" --no-verify',
    "git commit -m -m --no-verify",
    "git commit --message=x --no-verify",
    "git commit -mx --no-verify",
    "git commit -S --no-verify -m x",
    "git commit -m x; git commit --no-verify",
    "git merge -m x --no-verify topic",
    "git rebase -m --no-verify main",
  ])
    assert.equal(bash(command).kind, "block", command);
});

test("git commit -n is blocked, alone and in one word with other options", () => {
  for (const command of [
    "git commit -n -m x",
    "git commit -m x -n",
    "git commit -nm x",
    "git commit -qanm 'x y'",
    "git commit -nm -n",
    "git commit -m -n -n",
    "cd x; git commit -m 'x y' -n",
  ])
    assert.equal(bash(command).kind, "block", command);
});

test("switching the hooks off through the environment is blocked", () => {
  for (const command of [
    "VP_GIT_HOOKS=0 git commit -m x",
    'VP_GIT_HOOKS="0" git commit -m x',
    "export VP_GIT_HOOKS=0",
    "cd x && env A=1 VP_GIT_HOOKS=0 git commit -m x",
    "GIT_EDITOR=true VP_GIT_HOOKS=0 git rebase --continue",
    "HUSKY=0 git commit -m x",
    "VITE_GIT_HOOKS=0 git push",
  ])
    assert.equal(bash(command).kind, "block", command);
});

test("text that only mentions a skipped hook is not blocked", () => {
  for (const command of [
    'git commit -m "Block git commit --no-verify, git commit -n and VP_GIT_HOOKS=0 (#88)"',
    "git commit -q -F - <<'EOF'\nBlock git commit --no-verify (#88)\n\nVP_GIT_HOOKS=0 git commit -n\nEOF\ngit log -n 1",
    "git commit -m \"$(cat <<'EOF'\nNever run\ngit commit --no-verify\nEOF\n)\"",
    'git commit -m "--no-verify"',
    "git commit -m '--no-verify' -m 'Refs #88'",
    "git commit -qam --no-verify",
    "git commit --message '--no-verify'",
    "git commit -m '-n'",
    "git merge -m '--no-verify' topic",
    "rg -n -- --no-verify AGENTS.md",
    "rg VP_GIT_HOOKS=0 .",
    "git log --grep=no-verify -n 5 # git commit -n",
  ])
    assert.equal(bash(command).kind, "allow", command);
});

test("commits with the hooks on, and other uses of -n, pass", () => {
  for (const command of [
    "git commit -m x",
    "git commit --amend --no-edit",
    "git commit -mnew",
    "git commit -am 'no new names'",
    "git commit -Fnotes.md",
    "git commit -unormal -m x",
    "git commit -q -m x && git log --oneline -n 3",
    "git commit -m x 2>&1 | tail -n 5",
    "git log -n 5 --grep commit",
    "git log --grep commit -n 5",
    "git push -n origin main",
    "git show HEAD -n 1",
    "VP_GIT_HOOKS=1 git commit -m x",
    "VP_GIT_HOOKS=2 git commit -m x",
  ])
    assert.equal(bash(command).kind, "allow", command);
});

test("other tools are not looked at", () => {
  assert.equal(verdict("write", { command: "git commit --no-verify" }).kind, "allow");
  assert.equal(verdict("bash", {}).kind, "allow");
});
