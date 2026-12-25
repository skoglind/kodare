// @vitest-environment node
import { expect, it } from "vitest";
import { read } from "./helpers/repo";

it("the dnf repository file checks both signatures", () => {
  const repo = /kodare\.repo" <<'EOF'\n([^]*?)\nEOF\n/.exec(read("build/rpm-repo.sh"))?.[1] ?? "";
  expect(repo).toMatch(
    /^gpgcheck=1\nrepo_gpgcheck=1\ngpgkey=https:\/\/kodare\.app\/rpm\/kodare\.gpg$/m,
  );
});
